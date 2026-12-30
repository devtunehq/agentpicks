/**
 * ABOUTME: `agentpicks pull [<job>] [--force]`: writes a DevTune setup into its setup file, or
 * into agentpicks/<name>.yaml when no file is linked to it, with the setup's id and what the file
 * saw; a copy of a template holds its job line and every request, as `init --from` writes one. A setup file's path, as push takes one, pulls the setup it is linked to into that file, wherever it is. With no
 * setup named, pulls every DevTune setup in the project. A file with changes not yet
 * pushed is replaced only with --force; a file already in sync is left alone. A file it writes with a use request or a
 * check names the agentpicks version that reads it.
 */

import { existsSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { parseArgs } from 'node:util';

import {
  findSetup,
  formatProblem,
  isSetupPath,
  readSetupFile,
  readSetupFiles,
  SETUPS_DIR,
  setupsRoot,
} from '../setup/files';
import {
  devtuneSetupFile,
  devtuneSetupProblems,
  linkedSetupYaml,
  localOnlyAgents,
  syncState,
  unknownStackProblem,
} from '../setup/link';
import { newerFieldsNote } from '../setup/schema';
import type { DevtuneSetup } from './devtune-setups';
import { parseArgsError, UsageError } from './errors';
import { RUNNER } from './help';
import type { HostIo } from './host';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import {
  findDevtuneSetup,
  orphanedMessage,
  heldTools,
  linkFlags,
  pushArg,
  pushLinkLine,
  readSetups,
  sameSubject,
  type DevtuneSetups,
} from './setup-links';
import { SCHEMA_LINE, writeSetupText } from './setup-write';

export async function pullCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  const { values, positionals } = parse(argv, ctx.io.env);
  if (positionals.length > 1)
    throw new UsageError(
      `Name one job to pull, or none for every one, not ${positionals.join(', ')}.`,
    );
  const [arg] = positionals;
  const root = setupsRoot(ctx.cwd);
  const devtune = await readSetups(ctx);
  const files = readSetupFiles(root, heldTools(devtune));
  let setups = devtune.list.jobs;
  if (arg !== undefined) {
    // A local file's name, or its path, pulls the setup it is linked to; a file outside agentpicks/ joins the files.
    const path = isSetupPath(arg) ? findSetup(arg, ctx.cwd) : null;
    const atPath =
      path === null
        ? undefined
        : (files.find((each) => each.path === path) ??
          readSetupFile(path, heldTools(devtune)));
    if (atPath && !files.includes(atPath)) files.push(atPath);
    if (atPath && !atPath.content) {
      for (const problem of atPath.problems)
        ctx.err(formatProblem(atPath.path, problem, ctx.cwd));
      return 1;
    }
    if (atPath && !atPath.content!.id) {
      const content = atPath.content!;
      // A setup the project already has for the file's job or category: a plain push refuses to overwrite it. With
      // several, push lists them to choose from.
      const matching = devtune.list.jobs.filter((each) =>
        sameSubject(each, content),
      );
      const [held] = matching;
      const push = pushArg(atPath.path, ctx.cwd);
      throw new UsageError(
        `${shown(atPath.path, ctx)} isn't linked to a DevTune job, so there is nothing to pull into it. ${held && matching.length === 1 ? `DevTune job ${devtune.names.get(held.id)} is the project's job of its ${content.from ? 'common job' : 'job line'}. ${pushLinkLine(push, linkFlags(held), ctx.io.env)}` : held ? `The project has several jobs of its ${content.from ? 'common job' : 'job line'}. Run ${agentpicksInvocation(ctx.io.env)} push ${push}, which lists them, to choose one.` : `Run ${agentpicksInvocation(ctx.io.env)} push ${push} to save it to DevTune.`}`,
      );
    }
    const file =
      atPath ?? files.find((each) => each.name === arg && each.content?.id);
    const id = file?.content?.id;
    const setup = id
      ? devtune.list.jobs.find((each) => each.id === id)
      : findDevtuneSetup(devtune, arg);
    if (file && !setup) {
      ctx.err(
        orphanedMessage(
          shown(file.path, ctx),
          id!,
          pushArg(file.path, ctx.cwd),
          ctx.io.env,
        ),
      );
      return 1;
    }
    if (!setup)
      throw new UsageError(
        devtune.list.jobs.length
          ? `DevTune has no job ${arg}. Choose one of: ${[...devtune.names.values()].join(', ')}.`
          : `DevTune has no job ${arg}: the DevTune project has none yet. Run ${agentpicksInvocation(ctx.io.env)} init to write a job file, then ${agentpicksInvocation(ctx.io.env)} push.`,
      );
    setups = [setup];
  }
  if (setups.length === 0) {
    ctx.out(
      `The DevTune project has no jobs yet. Run ${agentpicksInvocation(ctx.io.env)} init to write a job file, then ${agentpicksInvocation(ctx.io.env)} push.`,
    );
    return 0;
  }
  let failed = 0;
  for (const setup of setups)
    if (!pullOne(setup, root, files, devtune, values.force, ctx)) failed++;
  return failed === 0 ? 0 : 1;
}

function parse(argv: string[], env: HostIo['env']) {
  try {
    return parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: { force: { type: 'boolean', default: false } },
    });
  } catch (error) {
    throw parseArgsError(error, 'pull', undefined, env);
  }
}

const shown = (path: string, ctx: CliContext) =>
  relative(ctx.cwd, path) || path;

/** Pulls one setup into its file, printing what it did; resolves whether it did not refuse. */
function pullOne(
  setup: DevtuneSetup,
  root: string,
  files: ReturnType<typeof readSetupFiles>,
  devtune: DevtuneSetups,
  force: boolean,
  ctx: CliContext,
): boolean {
  const name = devtune.names.get(setup.id)!;
  const linked = files.filter((file) => file.content?.id === setup.id);
  if (linked.length > 1) {
    ctx.err(
      `${linked.map((file) => shown(file.path, ctx)).join(' and ')} are both linked to the DevTune job ${name}. Remove id and synced from all but one.`,
    );
    return false;
  }
  const [local] = linked;
  // Before the sync state, which a file an earlier version pulled without the stack can hold.
  const unknown = unknownStackProblem(setup, local?.content?.repo);
  if (unknown) {
    ctx.err(`DevTune job ${name}: ${unknown}`);
    return false;
  }
  const path = local?.path ?? join(root, SETUPS_DIR, `${name}.yaml`);
  if (local) {
    const state = syncState(local.content!, setup);
    if (state === 'in_sync') {
      ctx.out(`${shown(path, ctx)} is in sync with DevTune.`);
      return true;
    }
    if ((state === 'local_changed' || state === 'both_changed') && !force) {
      ctx.err(
        `${shown(path, ctx)} has unpushed changes${state === 'both_changed' ? ', and the DevTune job changed too' : ''}. ${state === 'local_changed' ? `Run ${agentpicksInvocation(ctx.io.env)} push ${pushArg(path, ctx.cwd)} to push them, or pass` : 'Copy your changes elsewhere, then pass'} --force to replace the job file with DevTune's job.`,
      );
      return false;
    }
  } else if (existsSync(path) && !force) {
    // The file in the way, when it is of this setup's job or category, keeps its changes through a push --link that
    // names this setup.
    const unlinked = files.find(
      (file) => file.path === path && !file.content?.id,
    )?.content;
    const flags =
      unlinked && sameSubject(setup, unlinked) ? linkFlags(setup) : undefined;
    ctx.err(
      `${shown(path, ctx)} isn't linked to DevTune job ${name}. ${flags ? `To keep the file's changes, run ${agentpicksInvocation(ctx.io.env)} push ${pushArg(path, ctx.cwd)} ${flags}, which replaces that job with the file. Else rename` : 'Rename'} the job file and run ${agentpicksInvocation(ctx.io.env)} pull again, or pass --force to replace it.`,
    );
    return false;
  }
  const mapped = devtuneSetupFile(setup, {
    repo: local?.content?.repo,
    runs: local?.content?.runs,
    check: local?.content?.check,
    mcp_server: local?.content?.mcp_server,
    localAgents: localOnlyAgents(
      local?.content?.agents,
      devtune.list.catalogue,
    ),
    // The file pull writes holds a copy's job line and every request, so it needs nothing filled from from:.
    full: true,
  });
  if ('problem' in mapped) {
    ctx.err(`DevTune job ${name}: ${mapped.problem}`);
    return false;
  }
  try {
    writeSetupText(
      dirname(path),
      path,
      `${SCHEMA_LINE}\n${linkedSetupYaml(mapped.file, {
        id: setup.id,
        setupDigest: setup.snapshot_digest,
        // DevTune sends no check when it holds none; the file written keeps the local file's own.
        checkHeld: setup.check !== undefined,
        mcpServerHeld: setup.mcp_server !== undefined,
      })}`,
      {
        replace: force || local !== undefined,
        shown: (at) => shown(at, ctx),
        root,
      },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    ctx.err(
      `${shown(path, ctx)} appeared while pull ran. Rename the job file and run ${agentpicksInvocation(ctx.io.env)} pull again, or pass --force to replace it.`,
    );
    return false;
  }
  const note = newerFieldsNote(mapped.file, RUNNER.version);
  ctx.out(
    `Pulled DevTune job ${name} to ${shown(path, ctx)}${note ? `, ${note}` : ''}.`,
  );
  for (const problem of devtuneSetupProblems(
    setup,
    local?.name ?? name,
    mapped.file,
  ))
    ctx.err(
      `${shown(path, ctx)}: ${problem.field}: ${problem.message} Fix it before running the job.`,
    );
  return true;
}
