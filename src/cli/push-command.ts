/**
 * ABOUTME: `agentpicks push [<setup>]`: saves a setup file to DevTune, or every file when none is
 * named, with the digest of the setup the file last saw, and records in the file the setup's id and
 * the digest DevTune answers with, the one its save committed. DevTune refuses a setup changed since as setup_changed, so push never overwrites it:
 * pull first. A file already in sync sends nothing.
 *
 * A retried push of a new file whose first answer was lost doesn't make a second setup: the job save
 * matches the job line, and the setup save the category, and the null digest a new file sends
 * makes DevTune refuse that existing setup as setup_changed. Push then reads it, and when saving the
 * file would send what it already holds (the first push landed), links the file to it.
 */

import { relative, resolve } from 'node:path';

import {
  findSetup,
  formatProblem,
  readSetupFile,
  readSetupFiles,
  type HeldTools,
  setupsRoot,
  type SetupOnDisk,
} from '../setup/files';
import {
  canonical,
  devtuneSetupFile,
  localOnlyAgents,
  localOnlyNote,
  syncState,
} from '../setup/link';
import { savedCheck } from '../setup/rules';
import type { SetupFile } from '../setup/schema';
import type { DevtuneTarget } from './devtune-login';
import {
  saveDevtuneSetup,
  type DevtuneSetup,
  type DevtuneSetupList,
} from './devtune-setups';
import { UploadError, UsageError } from './errors';
import type { HostIo } from './host';
import { detectStacks } from './init-detect';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { pushRequest, type PushRequest } from './push-payload';
import {
  orphanedMessage,
  heldTools,
  readSetups,
  writeLink,
  type DevtuneSetups,
} from './setup-links';

export async function pushCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  const flag = argv.find((arg) => arg.startsWith('-'));
  if (flag)
    throw new UsageError(`agentpicks push takes no flags, not ${flag}.`);
  if (argv.length > 1)
    throw new UsageError(
      `Name one setup to push, or none for every one, not ${argv.join(', ')}.`,
    );
  const read = (held?: HeldTools) =>
    argv.length === 1
      ? [readSetupFile(findSetup(argv[0]!, ctx.cwd), held)]
      : readSetupFiles(setupsRoot(ctx.cwd), held);
  if (read().length === 0)
    throw new UsageError(
      `There are no setup files to push. Run ${agentpicksInvocation(ctx.io.env)} init to write one, or ${agentpicksInvocation(ctx.io.env)} pull to pull a DevTune setup.`,
    );
  const devtune = await readSetups(ctx);
  // Read again against what each linked file's setup holds, which the checks need.
  const files = read(heldTools(devtune));
  let failed = 0;
  for (const file of files) if (!(await pushOne(file, devtune, ctx))) failed++;
  return failed === 0 ? 0 : 1;
}

/** Pushes one file, printing what it did; resolves whether it did not refuse. */
async function pushOne(
  file: SetupOnDisk,
  devtune: DevtuneSetups,
  ctx: CliContext,
): Promise<boolean> {
  const shown = relative(ctx.cwd, file.path) || file.path;
  const content = file.content;
  if (!file.setup || !content) {
    for (const problem of file.problems)
      ctx.err(formatProblem(file.path, problem, ctx.cwd));
    ctx.err(`Fix ${shown}, then push it again.`);
    return false;
  }
  const current = content.id
    ? devtune.list.setups.find((setup) => setup.id === content.id)
    : null;
  if (content.id) {
    const state = syncState(content, current ?? undefined);
    if (state === 'orphaned') {
      ctx.err(orphanedMessage(shown, content.id));
      return false;
    }
    if (state === 'in_sync') {
      ctx.out(`${shown} is in sync with DevTune; nothing to push.`);
      return true;
    }
    if (state !== 'local_changed') {
      ctx.err(
        changedMessage(shown, file.name, state === 'both_changed', ctx.io.env),
      );
      return false;
    }
  }
  const repositoryStacks =
    !current && file.setup.repo
      ? detectStacks(resolve(file.root, file.setup.repo.path)).stacks
      : undefined;
  let saved: Awaited<ReturnType<typeof saveSetup>>;
  let localOnly: string[] = [];
  try {
    const request = pushRequest(
      content,
      current ?? null,
      devtune.list,
      shown,
      repositoryStacks,
    );
    localOnly = request.localOnly;
    saved = await saveSetup(devtune.target, request, ctx, shown);
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.err(error.message);
      return false;
    }
    if (!(error instanceof UploadError) || error.reason !== 'setup_changed')
      throw error;
    if (current) {
      ctx.err(changedMessage(shown, file.name, false, ctx.io.env));
      return false;
    }
    return linkExisting(file, content, ctx, shown, repositoryStacks);
  }
  if (!saved.setup)
    throw new UploadError(
      `DevTune saved ${shown} but didn't say which setup it saved. Run ${agentpicksInvocation(ctx.io.env)} list, then pull it.`,
    );
  // The digest the save committed: a read after it could already hold someone else's edit.
  writeLink(
    file.path,
    content,
    {
      id: saved.setup.id,
      setupDigest: saved.snapshotDigest,
      checkHeld: saved.checkHeld,
    },
    (path) => relative(ctx.cwd, path) || path,
  );
  ctx.out(
    current
      ? `Pushed ${shown} to DevTune setup ${devtune.names.get(current.id)}.`
      : `Pushed ${shown} to DevTune and linked it.`,
  );
  for (const name of localOnly) ctx.out(localOnlyNote(name));
  return true;
}

/**
 * Saves the setup, resolving to what DevTune saved and whether it holds the file's check. A DevTune from before setups
 * held a success check refuses a body with one as a bad request, so a refused save that carried the file's check is
 * sent again without it, and the file keeps the check its runs use, unsynced. The second save's refusal, if any, is
 * the one reported.
 */
async function saveSetup(
  target: DevtuneTarget,
  request: PushRequest,
  ctx: CliContext,
  shown: string,
) {
  try {
    return {
      ...(await saveDevtuneSetup(target, request.route, request.body)),
      checkHeld: true,
    };
  } catch (error) {
    if (
      !(error instanceof UploadError) ||
      error.status !== 400 ||
      error.reason !== null ||
      !('check' in request.body)
    )
      throw error;
    const body = { ...request.body };
    delete body.check;
    const saved = await saveDevtuneSetup(target, request.route, body);
    ctx.out(
      `DevTune didn't store ${shown}'s check, so the file keeps it, and its runs use it.`,
    );
    return { ...saved, checkHeld: false };
  }
}

function changedMessage(
  shown: string,
  name: string,
  both: boolean,
  env: HostIo['env'],
) {
  return both
    ? `${shown} and its DevTune setup both changed since the file last saw it (setup_changed). Copy your changes somewhere, run ${agentpicksInvocation(env)} pull ${name} --force, apply them again, then push.`
    : `The DevTune setup changed since ${shown} last saw it (setup_changed), so push didn't overwrite it. Run ${agentpicksInvocation(env)} pull ${name} to take DevTune's version, then push again.`;
}

/**
 * A new file DevTune refused because a setup for its job or category already exists: links the
 * file to that setup when it holds what the file says (an earlier push whose answer was lost),
 * else says how to bring the two together.
 */
async function linkExisting(
  file: SetupOnDisk,
  content: SetupFile,
  ctx: CliContext,
  shown: string,
  repositoryStacks: string[] | undefined,
): Promise<boolean> {
  const after = await readSetups(ctx);
  const existing = after.list.setups.find((setup) =>
    sameSubject(setup, content),
  );
  const mapped = existing
    ? devtuneSetupFile(existing, {
        repo: content.repo,
        runs: content.runs,
        check: content.check,
        localAgents: localOnlyAgents(content.agents, after.list.catalogue),
      })
    : null;
  if (
    existing &&
    mapped &&
    'file' in mapped &&
    sameSave(content, mapped.file, existing, after.list, repositoryStacks)
  ) {
    writeLink(
      file.path,
      content,
      {
        id: existing.id,
        setupDigest: existing.snapshot_digest,
        // DevTune sends no check when it holds none; the mapped file kept the file's own.
        checkHeld: existing.check !== undefined,
      },
      (path) => relative(ctx.cwd, path) || path,
    );
    ctx.out(
      `Linked ${shown} to setup ${after.names.get(existing.id)}, which DevTune already holds.`,
    );
    return true;
  }
  const name = existing ? after.names.get(existing.id) : undefined;
  ctx.err(
    name
      ? `DevTune already has a setup for this ${content.from ? 'category' : 'job'}: ${name}, which this setup file isn't linked to. Run ${agentpicksInvocation(ctx.io.env)} pull ${name} to write a setup file, copy your changes into it, then run ${agentpicksInvocation(ctx.io.env)} push.`
      : `DevTune refused ${shown} as setup_changed: another save added its setup meanwhile. Run ${agentpicksInvocation(ctx.io.env)} list, then ${agentpicksInvocation(ctx.io.env)} pull <setup>.`,
  );
  return false;
}

/**
 * Whether saving `file` onto `existing` sends what saving DevTune's own setup as a file would: the
 * same content once the save's defaults are filled in, such as signal lists a file leaves empty or
 * out. A file push can't save is not the same.
 */
function sameSave(
  file: SetupFile,
  held: SetupFile,
  existing: DevtuneSetup,
  list: DevtuneSetupList,
  repositoryStacks: string[] | undefined,
) {
  try {
    const a = pushRequest(file, existing, list, '', repositoryStacks);
    const b = pushRequest(held, existing, list, '');
    // A setup's stacks are a set: DevTune lists them in its own order, which a file or detection needn't match. The
    // check is compared whole against its default, since a save treats false as unset and check.default is false.
    const content = ({
      environment_ids: ids,
      ...body
    }: PushRequest['body']) => {
      delete body.check;
      return canonical(
        saveContent({
          ...body,
          environment_ids: Array.isArray(ids) ? ids.toSorted() : ids,
        }),
      );
    };
    return (
      a.route === b.route &&
      content(a.body) === content(b.body) &&
      canonical(savedCheck(file)) === canonical(savedCheck(held))
    );
  } catch (error) {
    if (error instanceof UsageError) return false;
    throw error;
  }
}

/** A save body without what a save treats as unset: null, false, and empty lists and objects. */
function saveContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(saveContent);
  if (!value || typeof value !== 'object') return value;
  const kept: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    const each = saveContent(field);
    const unset =
      each === null ||
      each === false ||
      (Array.isArray(each) && each.length === 0) ||
      (typeof each === 'object' &&
        each !== null &&
        Object.keys(each).length === 0);
    if (!unset) kept[key] = each;
  }
  return kept;
}

/** Whether a DevTune setup is the one a new file's save would land on: the same job line, or category. */
function sameSubject(setup: DevtuneSetup, content: SetupFile) {
  if (content.from) return setup.source_category_slug === content.from;
  return (
    setup.kind === 'job' &&
    setup.name.trim().toLowerCase() === content.job?.trim().toLowerCase()
  );
}
