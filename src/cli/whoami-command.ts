/**
 * ABOUTME: `agentpicks whoami`, which says which DevTune project and API address the CLI uses and the
 * credential it came from (never the key or token), and `agentpicks logout`, which removes the saved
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
import { UploadError, UsageError } from './errors';
import type { CliContext } from './main';

export async function whoamiCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  // Arguments are never echoed: a key pasted after the command would be printed.
  if (argv.length > 0)
    throw new UsageError('agentpicks whoami takes no arguments.');
  if (!devtuneConfigured(ctx.io)) {
    ctx.err(
      'Not signed in to DevTune. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    );
    return 1;
  }
  const login = devtuneLogin(ctx.io);
  let found: Awaited<ReturnType<typeof loginProject>>;
  try {
    found = await loginProject(login);
  } catch (error) {
    // A refused credential is said below what is configured; a mismatch or anything else refuses as it stands.
    if (!(error instanceof UploadError) || error.transient) throw error;
    found = { project: null, unavailable: error };
  }
  const { project, unavailable } = found;
  const id = project?.id ?? login.projectId;
  ctx.out(`DevTune:  ${login.baseUrl}`);
  ctx.out(
    `Project:  ${project ? `${project.name} (${project.id})` : (id ?? 'unknown')}`,
  );
  ctx.out(
    `From:     ${login.source === 'DEVTUNE_API_KEY' ? 'DEVTUNE_API_KEY' : `${login.source} in ${loginPath(ctx.io)}`}`,
  );
  if (!unavailable) return 0;
  // DevTune refusing the credential (401, 403) fails; any other failure is said as a missing name, as run carries on.
  if (unavailable.status === 401 || unavailable.status === 403) {
    ctx.err(unavailable.message);
    return 1;
  }
  ctx.err(
    `DevTune couldn't say the project's name: ${unavailable.message}${id ? '' : ` ${NO_PROJECT_HINT}`}`,
  );
  // A known project is what run and upload use; without one they refuse.
  return id ? 0 : 1;
}

export async function logoutCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  if (argv.length > 0)
    throw new UsageError('agentpicks logout takes no arguments.');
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
