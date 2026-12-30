/**
 * ABOUTME: What list, pull, push, run and upload share about linked setups: reading the project's
 * DevTune setups with their names, finding the one an argument names, writing a file's link back
 * into it, running a DevTune setup that has no file, and filing a linked setup's runs under its
 * DevTune setup, whose category slug the upload names so DevTune lists them on that setup, as it does for a kept run
 * of a template setup whose file a push has linked since. A run of
 * a linked file with changes not pushed asks what DevTune doesn't hold, so it files under nothing.
 * An unlinked file's runs name the push that links it when the project already has a job of the file's job or
 * category, and name none when it has several.
 */

import { readFileSync } from 'node:fs';
import { basename, dirname, extname, relative } from 'node:path';

import { isMap, isScalar, parseDocument } from 'yaml';

import { shellArg } from '../assets/script';
import { findCategoryRequests } from '../catalogue/categories';
import type { RequestIntent } from '../catalogue/prompt-intents';
import { saysWhatLinkSaw } from '../setup/digest';
import {
  findSetup,
  listSetupFiles,
  readSetupFile,
  recordedSetupPath,
  setupsRoot,
  type HeldTools,
} from '../setup/files';
import {
  devtuneSetupFile,
  devtuneSetupNames,
  runDigest,
  syncedFileDigest,
  unknownStackProblem,
  type SetupLink,
} from '../setup/link';
import { resolveSetup, type ResolvedSetup } from '../setup/resolve';
import type { SetupFile } from '../setup/schema';
import { FULL_RUNS, type RunPlan, type SetupRunFlags } from './args';
import { CUSTOM_SETUP_CATEGORY_PREFIX, type BundleSetup } from './bundle';
import {
  devtuneTarget,
  type DevtunePurpose,
  type DevtuneTarget,
} from './devtune-login';
import {
  readDevtuneSetups,
  type DevtuneSetup,
  type DevtuneSetupList,
} from './devtune-setups';
import {
  DEVTUNE_LOGIN_REFUSALS,
  NotLoggedInError,
  SignInError,
  UploadError,
  UsageError,
} from './errors';
import type { HostIo } from './host';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { writeSetupText } from './setup-write';
import type { BundleOnDisk } from './upload';

export interface DevtuneSetups {
  target: DevtuneTarget;
  list: DevtuneSetupList;
  /** Each setup's name, by id. */
  names: Map<string, string>;
}

/** The project's DevTune setups, read with the saved login or key; refuses without one. */
export async function readSetups(
  ctx: CliContext,
  purpose: DevtunePurpose = 'setups',
): Promise<DevtuneSetups> {
  const target = await devtuneTarget(ctx.io, purpose);
  const list = await readDevtuneSetups(target);
  return { target, list, names: devtuneSetupNames(list.jobs) };
}

/** The tools each DevTune setup holds, by id, for checking the files linked to them. */
export function heldTools(setups: DevtuneSetups): HeldTools {
  return (id) => setups.list.jobs.find((setup) => setup.id === id)?.tools;
}

/** The DevTune setup `arg` names: by its name, its id or its category slug. */
export function findDevtuneSetup(setups: DevtuneSetups, arg: string) {
  return setups.list.jobs.find(
    (setup) =>
      setups.names.get(setup.id) === arg ||
      setup.id === arg ||
      setup.slug === arg,
  );
}

/**
 * Records in the file at `path` the setup it is now linked to and what it saw: DevTune's snapshot
 * digest and the digest of `content`, the content saved, as DevTune holds it (syncedFileDigest).
 * Edits only id and synced, each part `filled` names (job, or requests.<intent>) with `content`'s, and a check's
 * finish_line, agentpicks 0.15.0's name, which becomes working_call (dropped when the check holds that too), keeping
 * the file's comments and layout. `shown` names a path in a refusal; `root` is the repository root the command runs in
 * (writeSetupText).
 */
export function writeLink(
  path: string,
  content: SetupFile,
  link: SetupLink,
  shown: (path: string) => string,
  root: string,
  filled: readonly string[] = [],
) {
  const document = parseDocument(readFileSync(path, 'utf8'));
  for (const part of filled) {
    const keys = part.split('.');
    document.setIn(keys, getPath(content, keys));
  }
  const check = document.get('check', true);
  if (isMap(check)) {
    const old = check.items.find(
      (pair) => isScalar(pair.key) && pair.key.value === 'finish_line',
    );
    if (old && check.has('working_call')) check.delete('finish_line');
    else if (old && isScalar(old.key)) old.key.value = 'working_call';
  }
  document.set('id', link.id);
  document.set('synced', {
    setup: link.setupDigest,
    file: syncedFileDigest(content, link),
  });
  writeSetupText(dirname(path), path, document.toString({ lineWidth: 0 }), {
    replace: true,
    shown,
    root,
  });
}

/** The value at `keys` in a setup file, such as job or requests.add. */
function getPath(file: SetupFile, keys: readonly string[]): unknown {
  return keys.reduce<unknown>(
    (value, key) =>
      value && typeof value === 'object'
        ? (value as Record<string, unknown>)[key]
        : undefined,
    file,
  );
}

/** Whether a DevTune setup is the one a new file's save would land on: the same job line, or category. */
export function sameSubject(setup: DevtuneSetup, content: SetupFile) {
  if (content.from) return setup.common_job === content.from;
  return (
    setup.kind === 'own' &&
    setup.name.trim().toLowerCase() === content.job?.trim().toLowerCase()
  );
}

/**
 * The setup file at `path` as `push` run from `cwd` finds it (findSetup), for a hint's command: its name when that finds
 * this file, else its path from `cwd`; shell-quoted either way.
 */
export function pushArg(path: string, cwd: string) {
  const name = basename(path, extname(path));
  let byName: string | null;
  try {
    byName = findSetup(name, cwd);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    byName = null;
  }
  if (byName === path) return shellArg(name);
  const shown = relative(cwd, path) || path;
  // A bare file name with no .yaml or .yml is a setup name to push, so it gets ./ to stay a path.
  return shellArg(/[/\\]|\.ya?ml$/.test(shown) ? shown : `./${shown}`);
}

/**
 * The push flags that save an unlinked file onto `job`: --link, and --job with its id, so the command saves onto
 * that setup even after the project gains another of the file's job or category, and refuses once it is gone.
 */
export function linkFlags(setup: DevtuneSetup) {
  return `--link --job ${setup.id}`;
}

/**
 * The command that links the unlinked setup file `file`, named as push finds it, to the DevTune setup named just
 * before, with the flags that name that setup (linkFlags).
 */
export function pushLinkLine(file: string, flags: string, env: HostIo['env']) {
  return `Run ${agentpicksInvocation(env)} push ${file} ${flags} to replace that job with this job file and link them.`;
}

/**
 * The DevTune setup id each setup file in the repository's agentpicks folder is linked to, by its path: the top-level
 * id of any file whose YAML parses, as readSetupFile reads it, whatever else in it fails its checks, since its link
 * stands until it is fixed. A file that is there but can't be read has a null id: it may hold any link.
 */
export function localLinks(cwd: string) {
  return listSetupFiles(setupsRoot(cwd)).flatMap(
    (path): { path: string; id: string | null }[] => {
      let text: string;
      try {
        text = readFileSync(path, 'utf8');
      } catch (error) {
        const { code } = error as NodeJS.ErrnoException;
        // A file that isn't there, such as a dangling symlink, holds no link.
        if (code === 'ENOENT') return [];
        if (code !== undefined) return [{ path, id: null }];
        throw error;
      }
      const document = parseDocument(text);
      if (document.errors.length > 0) return [];
      const value: unknown = document.toJS();
      const id =
        value && typeof value === 'object' && 'id' in value
          ? value.id
          : undefined;
      return typeof id === 'string' ? [{ path, id }] : [];
    },
  );
}

/**
 * What a hint tells an unlinked file's push to do about the project's setups of its job or category, which `matches`
 * picks: `name` the one there is, with the flags that link the file to it; with several, push it plainly, which lists
 * them to choose from; when each is linked to another setup file here, save a category's file as a new setup, and
 * for a job, whose save always lands on its job line's setup, name the setup file linked to it as `holder`, by its path
 * and as shown.
 * `matching` names every one of them.
 */
interface LinkHint {
  name?: string;
  flags: string;
  subject: 'common job' | 'job line';
  matching: string[];
  holder?: { path: string; shown: string };
}

/**
 * The hint for an unlinked file's push (LinkHint); undefined when the project has no setup of its job or category, or
 * when the setups can't be read, since only a hint uses it.
 */
async function linkHint(
  matches: (setup: DevtuneSetup) => boolean,
  subject: LinkHint['subject'],
  ctx: CliContext,
  purpose: 'run' | 'upload',
): Promise<LinkHint | undefined> {
  let setups: DevtuneSetups;
  try {
    setups = await readSetups(ctx, purpose);
  } catch (error) {
    if (error instanceof NotLoggedInError || error instanceof UploadError)
      return undefined;
    throw error;
  }
  const matching = setups.list.jobs.filter(matches);
  const links = localLinks(ctx.cwd);
  const free = matching.filter(
    (setup) => !links.some((each) => each.id === setup.id),
  );
  const names = matching.map((setup) => setups.names.get(setup.id)!);
  if (matching.length === 0) return undefined;
  if (free.length === 0) {
    if (subject === 'common job')
      return { flags: '--new', subject, matching: names };
    const holder = links.find((each) => each.id === matching[0]!.id)!.path;
    return {
      flags: '',
      subject,
      matching: names,
      holder: { path: holder, shown: relative(ctx.cwd, holder) || holder },
    };
  }
  if (matching.length > 1) return { flags: '', subject, matching: names };
  const [setup] = free;
  return {
    name: setups.names.get(setup!.id)!,
    flags: linkFlags(setup!),
    subject,
    matching: names,
  };
}

/**
 * Says why a linked file's DevTune setup is gone, and the way out: `push --new`, which saves the file, named as push
 * finds it, as a new setup.
 */
export function orphanedMessage(
  shown: string,
  id: string,
  file: string,
  env: HostIo['env'],
) {
  return `${shown} is linked to DevTune job ${id}, which the project no longer has. Run ${agentpicksInvocation(env)} push ${file} --new to push it as a new job, or delete the file.`;
}

/** A setup a run plans from: a file's, or a DevTune setup's with no file. */
export interface RunSetup {
  path: string;
  name: string;
  root: string;
  setup: ResolvedSetup;
}

/** The run flags that say where to run in place of the setup's own stacks. */
export type RunPlace = Pick<SetupRunFlags, 'stack' | 'repo'>;

const choosesPlace = ({ stack, repo }: RunPlace) =>
  stack !== undefined || repo !== undefined;

/** Why DevTune's setups can't be read: no sign-in, one that is refused or misconfigured, or no answer. */
const UNREADABLE = [
  ...DEVTUNE_LOGIN_REFUSALS,
  SignInError,
  UploadError,
  UsageError,
];

/**
 * The project's DevTune setups, read before a run of a linked file in the stacks it lists; refuses when its DevTune
 * setup runs in a stack this version doesn't know, which the file can't say, so no run tests only the others. Null for
 * any other run, and when DevTune can't be read: a run that uploads reads it again and refuses with why, and one that
 * doesn't goes by the file.
 */
export async function linkedRunSetups(
  content: SetupFile | undefined,
  flags: RunPlace,
  ctx: CliContext,
): Promise<DevtuneSetups | null> {
  if (!content?.id || content.repo || choosesPlace(flags)) return null;
  let setups: DevtuneSetups;
  try {
    setups = await readSetups(ctx, 'run');
  } catch (error) {
    if (UNREADABLE.some((refusal) => error instanceof refusal)) return null;
    throw error;
  }
  const setup = setups.list.jobs.find((each) => each.id === content.id);
  const unknown = setup && unknownStackProblem(setup);
  if (unknown)
    throw new UsageError(
      `DevTune job ${setups.names.get(setup.id)}: ${unknown}`,
    );
  return setups;
}

/**
 * A DevTune setup `name` names, as a setup a run can plan from, when no file has that name: null
 * when there is no sign-in or no such setup, so the caller refuses as it would without DevTune.
 */
export async function devtuneRunSetup(
  name: string,
  root: string,
  ctx: CliContext,
  flags: RunPlace,
): Promise<RunSetup | null> {
  let setups: DevtuneSetups;
  try {
    setups = await readSetups(ctx);
  } catch (error) {
    // Signed out: the run refuses as a missing file would.
    if (error instanceof NotLoggedInError) return null;
    throw error;
  }
  const setup = findDevtuneSetup(setups, name);
  return setup ? runSetupOf(setups, setup, root, ctx.io.env, flags) : null;
}

/**
 * One of the project's DevTune jobs as a job a run can plan from; refuses one that can't run as
 * it stands, and one that asks an add request of its own (a job, or an edited copy): anyone who can
 * edit the setup in DevTune could write that request, and the agent runs it with this machine's keys,
 * so it runs only from a file on this machine.
 */
export function runSetupOf(
  setups: DevtuneSetups,
  setup: DevtuneSetup,
  root: string,
  env: HostIo['env'],
  flags: RunPlace,
): RunSetup {
  const name = setups.names.get(setup.id)!;
  const shown = `DevTune job ${name}`;
  const mapped = devtuneSetupFile(setup, { knownStacks: choosesPlace(flags) });
  if ('problem' in mapped) throw new UsageError(`${shown}: ${mapped.problem}`);
  const resolved = resolveSetup(
    name,
    { ...mapped.file, id: setup.id },
    setup.tools,
  );
  if (!('setup' in resolved))
    throw new UsageError(
      `${shown} can't run as it stands: ${resolved.problems.map((p) => `${p.field}: ${p.message}`).join(' ')} Pull it with ${agentpicksInvocation(env)} pull ${name}, fix the file, and run that.`,
    );
  const published = resolved.setup.from
    ? findCategoryRequests(resolved.setup.from)?.prompts[0].text
    : undefined;
  if (resolved.setup.request.text !== published)
    throw new UsageError(
      `${shown} asks its own add request, which agentpicks runs only from a job file. Run ${agentpicksInvocation(env)} pull ${name} to write a job file, then run that file; commit it for a workflow to run.`,
    );
  return {
    path: shown,
    name: resolved.setup.name,
    root,
    setup: resolved.setup,
  };
}

/** Why a linked file's runs can't upload under its setup until it is pushed; `name` names the file as push finds it, shell-quoted. */
function unpushedMessage(shown: string, name: string, env: HostIo['env']) {
  return `${shown} has unpushed changes to its DevTune job, so its runs would ask what DevTune doesn't hold. Run ${agentpicksInvocation(env)} push ${name}, then run it again, or pass --no-upload to keep bundles on this machine.`;
}

/**
 * Whether a linked file says something DevTune's job didn't hold when pull or push last saw it. For an add run, which
 * doesn't run the check, a check DevTune doesn't hold isn't one.
 */
function hasUnpushedChanges(content: SetupFile, intent: RequestIntent) {
  return !saysWhatLinkSaw(content, intent !== 'use');
}

/**
 * Why a linked file's runs can't upload under its setup until it is pulled: DevTune changed the setup since, and with
 * `both` the file changed too, which pull replaces only with --force. `named` is the file as pull and push find it
 * (pushArg).
 */
function devtuneChangedMessage(
  shown: string,
  named: string,
  both: boolean,
  env: HostIo['env'],
) {
  const pull = `${agentpicksInvocation(env)} pull ${named}`;
  return both
    ? `${shown} and its DevTune job both changed since the job file last saw it, so its runs would ask what DevTune no longer holds. Copy your changes somewhere, run ${pull} --force, apply them again, push, then run it again, or pass --no-upload to keep bundles on this machine.`
    : `${shown}'s DevTune job changed since the job file last saw it, so its runs would ask what DevTune no longer holds. Run ${pull}, then run it again, or pass --no-upload to keep bundles on this machine.`;
}

/** The DevTune setup a linked file's runs upload under, whose category slug files them on its series; refuses with what `gone` says when the project no longer has it. */
async function linkedSetup(
  id: string,
  gone: () => string,
  ctx: CliContext,
  purpose: 'run' | 'upload',
  read: DevtuneSetups | null = null,
): Promise<DevtuneSetup> {
  const setups = read ?? (await readSetups(ctx, purpose));
  const setup = setups.list.jobs.find((each) => each.id === id);
  if (!setup) throw new UsageError(gone());
  return setup;
}

/**
 * The plan with each run uploading as its setup: a linked setup's (one with id) as its DevTune
 * setup's category, so its runs list on that setup. A custom setup with no id has no DevTune setup
 * to upload under, and a linked file with changes not pushed, or whose setup DevTune changed since
 * the file last saw it, asks what its setup doesn't hold, so each is refused before Docker; with
 * --no-upload, a run of changes not pushed records it in its bundles, and `upload` refuses them. A setup that is its category as published uploads as that category, as before.
 * A use run (--only use) uploads only under a linked setup, since only a DevTune setup of the project's own holds a use
 * request.
 * `content` is the file's and `path` where it is, both absent for a DevTune setup run by name. `read` is what
 * linkedRunSetups read, if it did.
 */
export async function linkUploads(
  plan: RunPlan,
  setup: ResolvedSetup,
  content: SetupFile | undefined,
  shown: string,
  ctx: CliContext,
  path?: string,
  read: DevtuneSetups | null = null,
): Promise<RunPlan> {
  const intent = planIntent(plan);
  // The file as push finds it from here, so a hint's push names the file this run read.
  const pushed = () =>
    path === undefined ? setup.name : pushArg(path, ctx.cwd);
  const unpushed =
    setup.id !== null &&
    content !== undefined &&
    hasUnpushedChanges(content, intent);
  // A kept bundle records what the file said, so `upload` can file it once a push has saved exactly that.
  if (!plan.upload)
    return content && plan.setup
      ? {
          ...plan,
          tests: plan.tests.map((test) => ({
            ...test,
            kept: {
              asked: runDigest(content, test.intent),
              ...(setup.id !== null && hasUnpushedChanges(content, test.intent)
                ? { unpushed: true }
                : {}),
            },
          })),
        }
      : plan;
  if (setup.id === null) {
    // A setup the project already has for the file's job or category: a plain push refuses to overwrite it.
    const linkable =
      content &&
      (await linkHint(
        (each) => sameSubject(each, content),
        content.from ? 'common job' : 'job line',
        ctx,
        'run',
      ));
    const step = saveStep(pushed(), shown, linkable, ctx.io.env);
    if (intent === 'use')
      throw new UsageError(
        `${shown}'s use runs upload under its DevTune job, which holds its use request, and the job file isn't linked to ${linkable && linkable.name ? `DevTune job ${linkable.name}` : 'one'}. ${step} first, or pass --no-upload to keep bundles on this machine.`,
      );
    if (setup.customReason)
      throw new UsageError(
        `${shown} is a job of your own (${setup.customReason}), so its runs have no DevTune job to upload under. ${step} first, or pass --no-upload to keep bundles on this machine.`,
      );
    if (linkable) ctx.out(unlinkedRunsLine(shown, pushed(), linkable, ctx));
    return plan;
  }
  const { id } = setup;
  const linked = await linkedSetup(
    id,
    () => orphanedMessage(shown, id, pushed(), ctx.io.env),
    ctx,
    'run',
    read,
  );
  // The read linking does anyway says whether DevTune moved on since the file's pull or push.
  if (content?.synced && linked.snapshot_digest !== content.synced.setup)
    throw new UsageError(
      devtuneChangedMessage(shown, pushed(), unpushed, ctx.io.env),
    );
  if (unpushed)
    throw new UsageError(unpushedMessage(shown, pushed(), ctx.io.env));
  const slug = linked.slug;
  return {
    ...plan,
    tests: plan.tests.map((test) => ({
      ...test,
      category: { ...test.category, slug },
    })),
  };
}

/**
 * What saves the unlinked setup file `file` (as push finds it; `shown` as shown) as `hint` says, a sentence without its
 * end: its push, or, for a job whose setup another setup file is linked to, making the changes in that file or giving
 * this one a job line of its own.
 */
function saveStep(
  file: string,
  shown: string,
  hint: LinkHint | false | undefined,
  env: HostIo['env'],
) {
  if (hint && hint.holder)
    return `Make the changes in ${hint.holder.shown}, which is linked to DevTune job ${hint.matching[0]}, the project's job of this job line, and push that, or change the job line in ${shown} to push it as a separate job`;
  return `Run ${agentpicksInvocation(env)} push ${file}${hint && hint.flags ? ` ${hint.flags}` : ''}`;
}

/** Says an unlinked file's add runs won't show in the History of the project's setups of its job or category, and the push `hint` gives; `file` as pushLinkLine takes it. */
function unlinkedRunsLine(
  shown: string,
  file: string,
  hint: LinkHint,
  ctx: CliContext,
) {
  const push = `${agentpicksInvocation(ctx.io.env)} push ${file}`;
  if (hint.holder)
    return `${shown} isn't linked to DevTune job ${hint.matching[0]}, so its runs won't show in that job's History. ${saveStep(file, shown, hint, ctx.io.env)}.`;
  if (hint.name)
    return `${shown} isn't linked to DevTune job ${hint.name}, so its runs won't show in that job's History. ${pushLinkLine(file, hint.flags, ctx.io.env)}`;
  return hint.flags
    ? `${shown} isn't linked to a DevTune job, and each of the project's jobs of its ${hint.subject} is linked to another job file, so its runs won't show in their History. Run ${push} ${hint.flags} to save it as a new job and link them.`
    : `${shown} isn't linked to one of the project's DevTune jobs of its ${hint.subject}, so its runs won't show in their History. Run ${push}, which lists them, to choose one.`;
}

/** The request that decides how the plan's runs upload: `use` when any run asks it, else the add request. */
function planIntent(plan: RunPlan): 'add' | 'use' {
  return plan.tests.some((test) => test.intent === 'use') ? 'use' : 'add';
}

/**
 * The bundle with its manifest naming its linked setup's category, for a bundle a linked setup
 * wrote with --no-upload, whatever category it recorded; null when the bundle names no DevTune
 * setup. A bundle that ran a file's changes not pushed, or a custom setup not yet linked, files
 * under the setup its file is linked to now, once a push has saved exactly what the run asked: its request, and a use
 * run's check. A kept run of an unlinked setup `from` a template files the same way under the
 * setup its file is linked to since (linkedSince), which refuses it while that file holds changes not pushed; a run
 * of a file never linked, or of what the file no longer tests, uploads as its template.
 */
export async function linkedBundle(
  bundle: BundleOnDisk,
  ctx: CliContext,
): Promise<BundleOnDisk | null> {
  const record = bundle.setup;
  if (!record) return null;
  // By its run id as run, results and inspect print it; a command that needs the bundle names its directory.
  const shown = `${bundle.manifest.runId.slice(0, 8)} (a run of ${record.name})`;
  // A custom setup's run and a use run recorded setup:<name>; a run of an unlinked setup `from` a template with nothing
  // of its own, the template's category.
  const custom = bundle.manifest.request.category.startsWith(
    CUSTOM_SETUP_CATEGORY_PREFIX,
  );
  const id =
    record.id && !record.unpushed
      ? record.id
      : record.unpushed || custom
        ? await pushedSince(bundle, record, shown, ctx)
        : null;
  const since = id ? null : linkedSince(bundle, record, shown, ctx);
  // A file linked to a setup the project no longer has gives its run no setup, so the run uploads as its template.
  const sinceSetup =
    since &&
    (await readSetups(ctx, 'upload')).list.jobs.find(
      (each) => each.id === since,
    );
  if (sinceSetup) return withCategory(bundle, sinceSetup.slug);
  if (!id) {
    // A run uploading as its category bypasses the History of any setup the project has of it; only a file here still
    // unlinked can be linked with push --link.
    const { category } = bundle.manifest.request;
    const bypassed =
      !custom &&
      (await linkHint(
        (setup) => setup.common_job === category,
        'common job',
        ctx,
        'upload',
      ));
    const file = bypassed ? bundleFile(record, ctx) : undefined;
    if (bypassed)
      ctx.out(
        file && file.content.id === undefined
          ? unlinkedRunsLine(shown, pushArg(file.path, ctx.cwd), bypassed, ctx)
          : `${shown} uploads as its common job, so it won't show in ${bypassed.matching.length === 1 ? `DevTune job ${bypassed.matching[0]}'s History` : `the History of the project's jobs of it, ${bypassed.matching.join(', ')}`}.`,
      );
    return null;
  }
  // A bundle keeps the id it ran under, so only a new run of the file, linked to a setup the project has, uploads.
  const gone = () => {
    const file = bundleFile(record, ctx);
    const named = file ? pushArg(file.path, ctx.cwd) : shellArg(record.name);
    const linked = file?.content.id;
    const run = `${agentpicksInvocation(ctx.io.env)} run ${named}${sameRequests(bundle)}`;
    return `${shown} ran under DevTune job ${id}, which the project no longer has, so it can't upload. ${
      linked !== undefined && linked !== id
        ? `Run ${run}`
        : `Run ${agentpicksInvocation(ctx.io.env)} push ${named} --new to save its job file as a new job, then ${run}`
    } and upload that new run.`;
  };
  const slug = (await linkedSetup(id, gone, ctx, 'upload')).slug;
  return withCategory(bundle, slug);
}

/** The flag that asks a kept run's request again: --full for one of the whole job, --only use for a use run's. */
function sameRequests({ manifest }: BundleOnDisk): string {
  if (manifest.test?.full && manifest.test.runs >= FULL_RUNS) return ' --full';
  return manifest.request.intent === 'use' ? ' --only use' : '';
}

/** The bundle with its manifest naming `slug`, a DevTune setup's category, so DevTune lists the run on that setup. */
function withCategory(bundle: BundleOnDisk, slug: string): BundleOnDisk {
  return {
    ...bundle,
    manifest: {
      ...bundle.manifest,
      request: { ...bundle.manifest.request, category: slug },
    },
  };
}

/**
 * The DevTune setup a kept pick run of an unlinked setup `from` a template files under once its file is pushed: the id
 * of the run's setup file (bundleFile) when that file is linked and tests what the run tested (the run digest it records).
 * Refuses while that file holds changes not pushed, naming the push that files the run. Null otherwise, so the run
 * uploads as its template, as does a run that recorded no digest, such as one uploaded as it ran.
 */
function linkedSince(
  bundle: BundleOnDisk,
  record: BundleSetup,
  shown: string,
  ctx: CliContext,
): string | null {
  if (!record.asked) return null;
  const file = bundleFile(record, ctx);
  const id = file?.content.id;
  if (!file || id === undefined) return null;
  const { intent } = bundle.manifest.request;
  if (runDigest(file.content, intent) !== record.asked) return null;
  if (hasUnpushedChanges(file.content, intent))
    throw new UsageError(
      `${shown} tested what ${record.name} holds now, which isn't saved to DevTune yet. ${saveStep(pushArg(file.path, ctx.cwd), record.name, undefined, ctx.io.env)}, then ${agentpicksInvocation(ctx.io.env)} upload ${shellArg(bundle.dir)} again.`,
    );
  return id;
}

/**
 * The DevTune setup the run's file is linked to now, when the file is pushed and tests what the run
 * tested: the run digest it records. Null for a bundle of a setup never linked that recorded none,
 * which `upload` refuses as custom. A bundle can come from anywhere, so the file is the one bundleFile
 * finds in this repository, and a hint names it as push finds it.
 */
async function pushedSince(
  bundle: BundleOnDisk,
  record: BundleSetup,
  shown: string,
  ctx: CliContext,
): Promise<string | null> {
  const { dir } = bundle;
  const file = bundleFile(record, ctx);
  const named = file ? pushArg(file.path, ctx.cwd) : shellArg(record.name);
  if (!record.asked) {
    if (!record.id) return null;
    throw new UsageError(
      `${shown} ran with unpushed changes to its DevTune job, so it can't upload under it. Run ${agentpicksInvocation(ctx.io.env)} push ${named}, then run the job again.`,
    );
  }
  if (!file)
    throw new UsageError(
      record.path
        ? `${shown} uploads under the DevTune job its job file ${record.path} is linked to, and this repository holds no readable job file at ${record.path}, nor one named ${record.name} in its agentpicks folder. Run ${agentpicksInvocation(ctx.io.env)} upload from the repository that holds it.`
        : `${shown} uploads under the DevTune job its job file ${record.name} is linked to, and there is no readable job file ${record.name} here. Run ${agentpicksInvocation(ctx.io.env)} upload from the repository whose agentpicks folder holds it.`,
    );
  const { content } = file;
  const { intent } = bundle.manifest.request;
  const asked = runDigest(content, intent) === record.asked;
  const again = sameRequests(bundle);
  const run = `${agentpicksInvocation(ctx.io.env)} run ${named}${again}`;
  const runAgain = `Run ${run} again to upload its runs.`;
  if (content.id === undefined || hasUnpushedChanges(content, intent)) {
    // run refuses a linked file with changes not pushed, so those are pushed first.
    if (!asked)
      throw new UsageError(
        `${shown} tested a version of ${record.name} that the file no longer holds, so no push can save what it tested. ${content.id === undefined ? runAgain : `Run ${agentpicksInvocation(ctx.io.env)} push ${named}, then ${run} again to upload its runs.`}`,
      );
    // A setup the project already has for the file's job or category: a plain push refuses to overwrite it.
    const linkable =
      content.id === undefined &&
      (await linkHint(
        (each) => sameSubject(each, content),
        content.from ? 'common job' : 'job line',
        ctx,
        'upload',
      ));
    // This bundle files under its own file's link, which a job's setup linked to another file never becomes, so only a
    // run of that file uploads.
    if (linkable && linkable.holder)
      throw new UsageError(
        `${shown} tested ${record.name}, which isn't linked to a DevTune job, and the project's job of its job line, ${linkable.matching[0]}, is linked to ${linkable.holder.shown}, so this run can't upload under it. Make the changes in ${linkable.holder.shown} and push it, then ${agentpicksInvocation(ctx.io.env)} run ${pushArg(linkable.holder.path, ctx.cwd)}${again} and upload that new run.`,
      );
    throw new UsageError(
      `${shown} tested what ${record.name} holds now, which isn't saved to DevTune yet. ${saveStep(named, record.name, linkable, ctx.io.env)}, then ${agentpicksInvocation(ctx.io.env)} upload ${shellArg(dir)} again.`,
    );
  }
  if (!asked || (record.id && record.id !== content.id))
    throw new UsageError(
      `${shown} tested a version of ${record.name} that DevTune doesn't hold, so it can't upload under its job. ${runAgain}`,
    );
  return content.id;
}

/**
 * The bundle's setup file in this repository, with its content: the file the bundle recorded (`record.path`) when it
 * resolves inside the repository, symbolic links followed, is named as the bundle's setup and reads as a setup file
 * (recordedSetupPath), else the one setup file of that name in the repository's agentpicks folder, as for a bundle
 * that recorded no path. Undefined when neither is readable.
 */
function bundleFile(record: BundleSetup, ctx: CliContext) {
  const recorded =
    record.path && recordedSetupPath(record.path, record.name, ctx.cwd);
  const content = recorded ? readSetupFile(recorded).content : undefined;
  if (recorded && content) return { path: recorded, content };
  const named = listSetupFiles(setupsRoot(ctx.cwd)).filter(
    (path) => basename(path, extname(path)) === record.name,
  );
  const read = named.length === 1 ? readSetupFile(named[0]!) : undefined;
  return read?.content ? { path: read.path, content: read.content } : undefined;
}
