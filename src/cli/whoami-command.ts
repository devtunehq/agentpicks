/**
 * ABOUTME: `agentpicks whoami [--json]`, which says which DevTune project and API address the CLI uses and the
 * credential it came from (never the key or token), as lines or one JSON object, and `agentpicks logout`, which removes the saved
 * login under the login lock, so no renewal saves it again afterwards.
 */
import { rm } from 'node:fs/promises';

import {
  devtuneConfigured,
  devtuneLogin,
  loginPath,
  loginProject,
  NO_PROJECT_HINT,
  withLoginLock,
} from './devtune-login';
import { DEVTUNE_LOGIN_REFUSALS, UploadError, UsageError } from './errors';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { jsonText } from './terminal-text';

/** What `whoami --json` prints, never the key or token. */
interface Whoami {
  /** Whether the credential is one DevTune takes: false signed out, and when it is refused, by DevTune or as configured. */
  signedIn: boolean;
  /** The DevTune address the CLI uses; null signed out. */
  devtune: string | null;
  /** The project, with its name when DevTune said it; null when no project is known. */
  project: { id: string; name: string | null } | null;
  /** Where the credential came from: DEVTUNE_API_KEY, a saved sign-in or a saved API key; null signed out. */
  from: string | null;
  /** The file holding a saved sign-in or API key; null for DEVTUNE_API_KEY, or signed out. */
  path: string | null;
  /** Why whoami can't say all of it, as the lines say it; null when it can. */
  problem: string | null;
}

export async function whoamiCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  // Arguments are never echoed: a key pasted after the command would be printed.
  const json = argv.length === 1 && argv[0] === '--json';
  if (argv.length > 0 && !json)
    throw new UsageError(
      `${agentpicksInvocation(ctx.io.env)} whoami takes no arguments except --json.`,
    );
  const found = await whoami(ctx);
  if (!json) return whoamiLines(found, ctx);
  ctx.out(jsonText(found.whoami, ctx.io.env));
  return found.code;
}

/**
 * What `whoami` found: the object --json prints, the exit code, and whether the lines name the address, project and
 * source, which they don't for a credential refused before DevTune is asked.
 */
interface Found {
  code: number;
  whoami: Whoami;
  lines: boolean;
}

/** The lines `whoami` prints: the address, project and source, then any problem on standard error. */
function whoamiLines({ code, whoami: found, lines }: Found, ctx: CliContext) {
  if (lines) {
    const { project } = found;
    ctx.out(`DevTune:  ${found.devtune}`);
    ctx.out(
      `Project:  ${project ? (project.name ? `${project.name} (${project.id})` : project.id) : 'unknown'}`,
    );
    ctx.out(`From:     ${found.from}${found.path ? ` in ${found.path}` : ''}`);
  }
  if (found.problem) ctx.err(found.problem);
  return code;
}

/** Which DevTune project and address the CLI uses, and the exit code `whoami` ends with. */
async function whoami(ctx: CliContext): Promise<Found> {
  const refused = (
    problem: string,
    from: Pick<Whoami, 'devtune' | 'from' | 'path'> = {
      devtune: null,
      from: null,
      path: null,
    },
  ): Found => ({
    code: 1,
    whoami: { signedIn: false, project: null, ...from, problem },
    lines: false,
  });
  if (!devtuneConfigured(ctx.io))
    return refused(
      `Not signed in to DevTune. Run ${agentpicksInvocation(ctx.io.env)} login, or set DEVTUNE_API_KEY to a project API key.`,
    );
  let login: ReturnType<typeof devtuneLogin>;
  try {
    login = devtuneLogin(ctx.io);
  } catch (error) {
    if (!DEVTUNE_LOGIN_REFUSALS.some((refusal) => error instanceof refusal))
      throw error;
    return refused((error as Error).message);
  }
  const source = {
    devtune: login.baseUrl,
    from: login.source,
    path: login.source === 'DEVTUNE_API_KEY' ? null : loginPath(ctx.io),
  };
  let found: Awaited<ReturnType<typeof loginProject>>;
  try {
    found = await loginProject(login);
  } catch (error) {
    // A key for another project than the one named is refused as it stands; a credential DevTune refused is said below
    // what is configured.
    if (DEVTUNE_LOGIN_REFUSALS.some((refusal) => error instanceof refusal))
      return refused((error as Error).message, source);
    if (!(error instanceof UploadError) || error.transient) throw error;
    found = { project: null, unavailable: error };
  }
  const { project, unavailable } = found;
  const id = project?.id ?? login.projectId;
  const whoami = {
    ...source,
    project: project ?? (id ? { id, name: null } : null),
  };
  if (!unavailable)
    return {
      code: 0,
      whoami: { signedIn: true, ...whoami, problem: null },
      lines: true,
    };
  // DevTune refusing the credential (401, 403) fails; any other failure is said as a missing name, as run carries on.
  if (unavailable.status === 401 || unavailable.status === 403)
    return {
      code: 1,
      whoami: { signedIn: false, ...whoami, problem: unavailable.message },
      lines: true,
    };
  return {
    // A known project is what run and upload use; without one they refuse.
    code: id ? 0 : 1,
    whoami: {
      signedIn: true,
      ...whoami,
      problem: `DevTune couldn't say the project's name: ${unavailable.message}${id ? '' : ` ${NO_PROJECT_HINT}`}`,
    },
    lines: true,
  };
}

export async function logoutCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  if (argv.length > 0)
    throw new UsageError(
      `${agentpicksInvocation(ctx.io.env)} logout takes no arguments.`,
    );
  const path = loginPath(ctx.io);
  const text = ctx.io.readFile(path);
  if (text === null) ctx.out(`No sign-in is saved in ${path}.`);
  else {
    // Under the lock, a renewal already started is saved first, then removed with the rest.
    await withLoginLock(path, () => rm(path, { force: true }), {
      unlockedIfUnsupported: true,
    });
    ctx.out(`Removed the saved ${savedKind(text)} from ${path}.`);
  }
  if (ctx.io.env.DEVTUNE_API_KEY)
    ctx.out(
      'DEVTUNE_API_KEY is still set in your environment, so agentpicks keeps using it. Unset DEVTUNE_API_KEY to sign out.',
    );
  return 0;
}

/** What the saved file holds, as logout names it; a file that doesn't read is removed all the same. */
function savedKind(text: string) {
  try {
    const saved = JSON.parse(text) as { type?: unknown; apiKey?: unknown };
    if (saved.type === 'oauth') return 'sign-in';
    if (typeof saved.apiKey === 'string') return 'API key';
  } catch {
    // Named as a sign-in below.
  }
  return 'sign-in';
}
