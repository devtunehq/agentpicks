/**
 * ABOUTME: `agentpicks push [<setup>] [--link] [--json]`: saves a setup file to DevTune, or every file when none is
 * named, with the digest of the setup the file last saw, and records in the file the setup's id and
 * the digest DevTune answers with, the one its save committed. DevTune refuses a setup changed since as setup_changed, so push never overwrites it:
 * pull first. A file already in sync sends nothing.
 *
 * A file not linked to a setup whose job or category the project already has a setup for isn't saved as a new one:
 * when saving the file would send what that setup holds (an earlier push whose answer was lost), push links the file
 * to it; else it overwrites the setup only with --link, printing the fields the save changes, then links them. A new
 * file's save that another save beat to its job or category, which DevTune refuses as setup_changed for the null
 * digest a new file sends, reads the setups again and does the same.
 *
 * `--json` prints one object listing each file with what push did and the link it records, a refusal's reason in place
 * of the lines plain push prints on standard error.
 */

import { relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { shellArg } from '../assets/script';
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
import { parseArgsError, UploadError, UsageError } from './errors';
import type { HostIo } from './host';
import { detectStacks } from './init-detect';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { OMITTED_REQUEST, pushRequest, type PushRequest } from './push-payload';
import {
  orphanedMessage,
  heldTools,
  pushLinkLine,
  readSetups,
  sameSubject,
  writeLink,
  type DevtuneSetups,
} from './setup-links';
import { jsonText } from './terminal-text';

export async function pushCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  const { values, positionals } = parse(argv, ctx.io.env);
  if (positionals.length > 1)
    throw new UsageError(
      `Name one setup to push, or none for every one, not ${positionals.join(', ')}.`,
    );
  const read = (held?: HeldTools) =>
    positionals.length === 1
      ? [readSetupFile(findSetup(positionals[0]!, ctx.cwd), held)]
      : readSetupFiles(setupsRoot(ctx.cwd), held);
  if (read().length === 0)
    throw new UsageError(
      `There are no setup files to push. Run ${agentpicksInvocation(ctx.io.env)} init to write one, or ${agentpicksInvocation(ctx.io.env)} pull to pull a DevTune setup.`,
    );
  const devtune = await readSetups(ctx);
  // Read again against what each linked file's setup holds, which the checks need.
  const files = read(heldTools(devtune));
  let failed = 0;
  const pushed: PushedSetup[] = [];
  try {
    for (const file of files) {
      // With --json, a file's lines become its entry: refusals its problem, the rest its fields.
      const problems: string[] = [];
      const shown = values.json
        ? { ...ctx, out: () => {}, err: (line: string) => problems.push(line) }
        : ctx;
      const outcome = await pushOne(
        file,
        devtune,
        values.link,
        shown,
        positionals[0],
      );
      if (outcome.result === 'refused') failed++;
      if (values.json)
        pushed.push(pushedSetup(file, outcome, problems, ctx.cwd));
    }
  } finally {
    // Also when a later file's push throws, so the object still says what the files before it did; nothing when push
    // stopped before its first file.
    if (values.json && pushed.length > 0)
      ctx.out(jsonText({ setups: pushed }, ctx.io.env));
  }
  return failed === 0 ? 0 : 1;
}

/** What push did with one file: `pushed` saved it, `linked` linked it to the setup DevTune held as it says, `in_sync` sent nothing. */
interface PushOutcome {
  result: 'pushed' | 'linked' | 'in_sync' | 'refused';
  /** The file's agents DevTune's hosted tests don't offer, which it saved with no model; empty when it saved nothing. */
  localOnly: string[];
  /** Whether DevTune stored the file's success check; null when the file has none or push saved nothing. */
  checkSaved: boolean | null;
  /** The fields `--link`'s save onto the project's setup changed, as the file names them. */
  changed: string[];
}

const REFUSED: PushOutcome = {
  result: 'refused',
  localOnly: [],
  checkSaved: null,
  changed: [],
};

/** One setup file as `push --json` prints it. */
interface PushedSetup extends PushOutcome {
  name: string;
  path: string;
  /** The DevTune setup the file is linked to after the push, and the setup's snapshot digest it records; null unlinked. */
  id: string | null;
  snapshotDigest: string | null;
  /** Why push refused the file, as plain push says it; null unless refused. */
  problem: string | null;
}

function pushedSetup(
  file: SetupOnDisk,
  outcome: PushOutcome,
  problems: string[],
  cwd: string,
): PushedSetup {
  // The link as the file records it now, which a push or link just wrote.
  const content = file.content ? readSetupFile(file.path).content : null;
  return {
    name: file.name,
    path: relative(cwd, file.path) || file.path,
    id: content?.id ?? null,
    snapshotDigest: content?.synced?.setup ?? null,
    ...outcome,
    problem: outcome.result === 'refused' ? problems.join('\n') : null,
  };
}

function parse(argv: string[], env: HostIo['env']) {
  try {
    return parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        link: { type: 'boolean', default: false },
        json: { type: 'boolean', default: false },
      },
    });
  } catch (error) {
    throw parseArgsError(error, 'push', undefined, env);
  }
}

/**
 * Pushes one file, printing what it did; resolves to what it did. With `link`, a file not linked to a
 * setup links to the project's setup of its job or category and saves onto it (`linkExisting`).
 */
async function pushOne(
  file: SetupOnDisk,
  devtune: DevtuneSetups,
  link: boolean,
  ctx: CliContext,
  given?: string,
): Promise<PushOutcome> {
  const shown = relative(ctx.cwd, file.path) || file.path;
  const content = file.content;
  // The setup as push was given it, a path included, so a hint's command finds the same file.
  const named = given === undefined ? file.name : shellArg(given);
  if (!file.setup || !content) {
    for (const problem of file.problems)
      ctx.err(formatProblem(file.path, problem, ctx.cwd));
    ctx.err(`Fix ${shown}, then push it again.`);
    return REFUSED;
  }
  const current = content.id
    ? devtune.list.setups.find((setup) => setup.id === content.id)
    : null;
  if (content.id) {
    const state = syncState(content, current ?? undefined);
    if (state === 'orphaned') {
      ctx.err(orphanedMessage(shown, content.id));
      return REFUSED;
    }
    if (state === 'in_sync') {
      ctx.out(`${shown} is in sync with DevTune; nothing to push.`);
      return { ...REFUSED, result: 'in_sync' };
    }
    if (state !== 'local_changed') {
      ctx.err(
        changedMessage(shown, file.name, state === 'both_changed', ctx.io.env),
      );
      return REFUSED;
    }
  }
  const repositoryStacks =
    !current && file.setup.repo
      ? detectStacks(resolve(file.root, file.setup.repo.path)).stacks
      : undefined;
  // A file not linked to the setup the project has of its job or category links to it, or says how, before a save as
  // a new setup that DevTune refuses, and that needs what a linked save keeps from DevTune, such as agents.
  if (
    !current &&
    devtune.list.setups.some((setup) => sameSubject(setup, content))
  )
    return linkExisting(
      file,
      content,
      { link, named },
      devtune,
      ctx,
      repositoryStacks,
    );
  const pushed = await saveFile(
    file,
    { current: current ?? null, setups: devtune },
    ctx,
    repositoryStacks,
  );
  if (pushed !== 'setup_changed') return pushed;
  if (current) {
    ctx.err(changedMessage(shown, file.name, false, ctx.io.env));
    return REFUSED;
  }
  // Another save made the setup since the read.
  return linkExisting(
    file,
    content,
    { link, named },
    await readSetups(ctx),
    ctx,
    repositoryStacks,
  );
}

/**
 * Saves the file as `onto.current` (null for a new setup), records the link in the file and says so; resolves to what
 * it did, or setup_changed when DevTune refused the save as that. `onto.seen`, given, is the setup digest the save
 * sends in place of the one the file last saw, for a file `push --link` links.
 */
async function saveFile(
  file: SetupOnDisk,
  onto: {
    current: DevtuneSetup | null;
    setups: DevtuneSetups;
    seen?: string;
  },
  ctx: CliContext,
  repositoryStacks: string[] | undefined,
): Promise<PushOutcome | 'setup_changed'> {
  const shown = relative(ctx.cwd, file.path) || file.path;
  const content = file.content!;
  const { current, setups } = onto;
  let saved: Awaited<ReturnType<typeof saveSetup>>;
  let localOnly: string[] = [];
  try {
    const request = pushRequest(
      content,
      current,
      setups.list,
      shown,
      repositoryStacks,
    );
    if (onto.seen !== undefined) request.body.snapshot_digest = onto.seen;
    localOnly = request.localOnly;
    saved = await saveSetup(setups.target, request, ctx, shown);
  } catch (error) {
    if (error instanceof UsageError) {
      ctx.err(error.message);
      return REFUSED;
    }
    if (error instanceof UploadError && error.reason === 'setup_changed')
      return 'setup_changed';
    throw error;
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
  const name = current && setups.names.get(current.id);
  ctx.out(
    !current
      ? `Pushed ${shown} to DevTune and linked it.`
      : onto.seen !== undefined
        ? `Pushed ${shown} to DevTune setup ${name} and linked it.`
        : `Pushed ${shown} to DevTune setup ${name}.`,
  );
  for (const each of localOnly) ctx.out(localOnlyNote(each));
  return {
    result: 'pushed',
    localOnly,
    checkSaved: content.check ? saved.checkHeld : null,
    changed: [],
  };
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
 * A new file whose job or category already has a setup in `after`, the project's setups: links the file to that setup
 * when it holds what the file says (an earlier push whose answer was lost); else, with `link`, saves the file onto it
 * and links them, and without, says to pass --link. A hint names the setup as `named`, as push was given it.
 */
async function linkExisting(
  file: SetupOnDisk,
  content: SetupFile,
  { link, named }: { link: boolean; named: string },
  after: DevtuneSetups,
  ctx: CliContext,
  repositoryStacks: string[] | undefined,
): Promise<PushOutcome> {
  const shown = relative(ctx.cwd, file.path) || file.path;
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
    return { ...REFUSED, result: 'linked' };
  }
  const name = existing ? after.names.get(existing.id) : undefined;
  if (existing && name && link) {
    const fields =
      mapped && 'file' in mapped
        ? changedFields(content, mapped.file, existing, after.list)
        : [];
    if (fields.length)
      ctx.out(
        `Saving ${shown} onto DevTune setup ${name} changes ${fields.join(', ')}.`,
      );
    // Saved as a linked push saves, from the setup DevTune holds now.
    const pushed = await saveFile(
      file,
      { current: existing, setups: after, seen: existing.snapshot_digest },
      ctx,
      undefined,
    );
    if (pushed !== 'setup_changed')
      return pushed.result === 'refused'
        ? pushed
        : { ...pushed, changed: fields };
    ctx.err(
      `DevTune setup ${name} changed while push ran (setup_changed), so push didn't overwrite it. Run ${agentpicksInvocation(ctx.io.env)} push ${named} --link again.`,
    );
    return REFUSED;
  }
  ctx.err(
    name
      ? `DevTune already has a setup for this ${content.from ? 'category' : 'job'}: ${name}, which this setup file isn't linked to. ${pushLinkLine(named, ctx.io.env)}`
      : `DevTune refused ${shown} as setup_changed: another save added its setup meanwhile. Run ${agentpicksInvocation(ctx.io.env)} list, then ${agentpicksInvocation(ctx.io.env)} pull <setup>.`,
  );
  return REFUSED;
}

/**
 * The fields saving `file` onto `existing` changes, named as the file names them (check.command, stacks): where its
 * save leaves the setup other than saving DevTune's own setup as a file (`held`) would. What the file leaves out and
 * the save keeps as DevTune holds it, such as a check's files beside its command, is no change. Lists are compared as
 * sets.
 */
function changedFields(
  file: SetupFile,
  held: SetupFile,
  existing: DevtuneSetup,
  list: DevtuneSetupList,
): string[] {
  let a: PushRequest;
  let b: PushRequest;
  try {
    a = pushRequest(file, existing, list, '');
    b = pushRequest(held, existing, list, '');
  } catch (error) {
    if (error instanceof UsageError) return [];
    throw error;
  }
  const [mine, theirs] = [savedFields(a, existing), savedFields(b, existing)];
  // A check without files keeps DevTune's beside a command; without a command, the save clears them.
  const mineCheck = savedCheck(file);
  const theirsCheck = savedCheck(held);
  for (const key of ['default', 'command', 'timeout'] as const) {
    mine[`check.${key}`] = mineCheck[key];
    theirs[`check.${key}`] = theirsCheck[key];
  }
  theirs['check.files'] = theirsCheck.files ?? [];
  mine['check.files'] =
    mineCheck.files ??
    (mineCheck.command !== null ? theirs['check.files'] : []);
  return [...new Set([...Object.keys(mine), ...Object.keys(theirs)])].filter(
    (key) => canonical(asSet(mine[key])) !== canonical(asSet(theirs[key])),
  );
}

/**
 * What a save leaves the setup holding, by the file's field names, whichever route it takes: the setup route sends
 * only the requests it changes, so the rest are what `current` holds; "omitted" is a request left out.
 */
function savedFields(
  request: PushRequest,
  current: DevtuneSetup,
): Record<string, unknown> {
  const { body } = request;
  const requests = {
    ...current.requests,
    ...(body.requests as Record<string, string | null> | undefined),
  };
  return {
    'tools.own': request.route === 'setup' ? body.tool_key : body.own_tool_key,
    'tools.competitors': body.competitor_tool_keys,
    // Only the job route lists every tool; a file adding a tool outside its category takes it.
    tools: request.route === 'job' ? body.tools : undefined,
    stacks: body.environment_ids,
    agents: body.agent_models,
    ...Object.fromEntries(
      Object.entries(requests).map(([intent, text]) => [
        `requests.${intent}`,
        text === OMITTED_REQUEST ? null : (text ?? null),
      ]),
    ),
  };
}

const asSet = (value: unknown) =>
  Array.isArray(value) ? value.map(canonical).toSorted() : value;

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
