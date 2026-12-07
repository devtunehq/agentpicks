/**
 * ABOUTME: `agentpicks pull [<setup>] [--force]`: writes a DevTune setup into its setup file, or
 * into agentpicks/<name>.yaml when no file is linked to it, with the setup's id and what the file
 * saw. With no setup named, pulls every DevTune setup in the project. A file with changes not yet
 * pushed is replaced only with --force; a file already in sync is left alone. A file it writes with a use request or a
 * check names the agentpicks version that reads it.
 */

import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';

import { readSetupFiles, SETUPS_DIR, setupsRoot } from '../setup/files';
import {
  devtuneSetupFile,
  devtuneSetupProblems,
  linkedSetupYaml,
  localOnlyAgents,
  syncState,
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
  pushArg,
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
      `Name one setup to pull, or none for every one, not ${positionals.join(', ')}.`,
    );
  const [arg] = positionals;
  const root = setupsRoot(ctx.cwd);
  const devtune = await readSetups(ctx);
  const files = readSetupFiles(root, heldTools(devtune));
  let setups = devtune.list.setups;
  if (arg !== undefined) {
    // A local file's name pulls the setup it is linked to.
    const file = files.find((each) => each.name === arg && each.content?.id);
    const id = file?.content?.id;
    const setup = id
      ? devtune.list.setups.find((each) => each.id === id)
      : findDevtuneSetup(devtune, arg);
    if (file && !setup) {
      ctx.err(orphanedMessage(shown(file.path, ctx), id!));
      return 1;
    }
    if (!setup)
      throw new UsageError(
        devtune.list.setups.length
          ? `DevTune has no setup ${arg}. Choose one of: ${[...devtune.names.values()].join(', ')}.`
          : `DevTune has no setup ${arg}: the DevTune project has none yet. Run ${agentpicksInvocation(ctx.io.env)} init to write a setup file, then ${agentpicksInvocation(ctx.io.env)} push.`,
      );
    setups = [setup];
  }
  if (setups.length === 0) {
    ctx.out(
      `The DevTune project has no setups yet. Run ${agentpicksInvocation(ctx.io.env)} init to write a setup file, then ${agentpicksInvocation(ctx.io.env)} push.`,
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
      `${linked.map((file) => shown(file.path, ctx)).join(' and ')} are both linked to the DevTune setup ${name}. Remove id and synced from all but one.`,
    );
    return false;
  }
  const [local] = linked;
  const path = local?.path ?? join(root, SETUPS_DIR, `${name}.yaml`);
  if (local) {
    const state = syncState(local.content!, setup);
    if (state === 'in_sync') {
      ctx.out(`${shown(path, ctx)} is in sync with DevTune.`);
      return true;
    }
    if ((state === 'local_changed' || state === 'both_changed') && !force) {
      ctx.err(
        `${shown(path, ctx)} has unpushed changes${state === 'both_changed' ? ', and the DevTune setup changed too' : ''}. ${state === 'local_changed' ? `Run ${agentpicksInvocation(ctx.io.env)} push ${pushArg(path, ctx.cwd)} to push them, or pass` : 'Copy your changes elsewhere, then pass'} --force to replace the setup file with DevTune's setup.`,
      );
      return false;
    }
  } else if (existsSync(path) && !force) {
    // The file in the way, when its push would land on this setup, keeps its changes through push --link.
    const unlinked = files.find(
      (file) => file.path === path && !file.content?.id,
    )?.content;
    ctx.err(
      `${shown(path, ctx)} isn't linked to DevTune setup ${name}. ${unlinked && sameSubject(setup, unlinked) ? `To keep the file's changes, run ${agentpicksInvocation(ctx.io.env)} push ${pushArg(path, ctx.cwd)} --link, which replaces that setup with the file. Else rename` : 'Rename'} the setup file and run ${agentpicksInvocation(ctx.io.env)} pull again, or pass --force to replace it.`,
    );
    return false;
  }
  const mapped = devtuneSetupFile(setup, {
    repo: local?.content?.repo,
    runs: local?.content?.runs,
    check: local?.content?.check,
    localAgents: localOnlyAgents(
      local?.content?.agents,
      devtune.list.catalogue,
    ),
  });
  if ('problem' in mapped) {
    ctx.err(`DevTune setup ${name}: ${mapped.problem}`);
    return false;
  }
  try {
    writeSetupText(
      join(root, SETUPS_DIR),
      path,
      `${SCHEMA_LINE}\n${linkedSetupYaml(mapped.file, {
        id: setup.id,
        setupDigest: setup.snapshot_digest,
        // DevTune sends no check when it holds none; the file written keeps the local file's own.
        checkHeld: setup.check !== undefined,
      })}`,
      { replace: force || local !== undefined, shown: (at) => shown(at, ctx) },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    ctx.err(
      `${shown(path, ctx)} appeared while pull ran. Rename the setup file and run ${agentpicksInvocation(ctx.io.env)} pull again, or pass --force to replace it.`,
    );
    return false;
  }
  const note = newerFieldsNote(mapped.file, RUNNER.version);
  ctx.out(
    `Pulled DevTune setup ${name} to ${shown(path, ctx)}${note ? `, ${note}` : ''}.`,
  );
  for (const problem of devtuneSetupProblems(
    setup,
    local?.name ?? name,
    mapped.file,
  ))
    ctx.err(
      `${shown(path, ctx)}: ${problem.field}: ${problem.message} Fix it before running the setup.`,
    );
  return true;
}
