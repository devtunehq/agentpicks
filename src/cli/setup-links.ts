/**
 * ABOUTME: What list, pull, push, run and upload share about linked setups: reading the project's
 * DevTune setups with their names, finding the one an argument names, writing a file's link back
 * into it, running a DevTune setup that has no file, and filing a linked setup's runs under its
 * DevTune setup, whose category slug the upload names so DevTune lists them on that setup. A run of
 * a linked file with changes not pushed asks what DevTune doesn't hold, so it files under nothing.
 * An unlinked file's runs name `push --link` when the project already has a setup of the file's job or category.
 */

import { readFileSync } from 'node:fs';
import { basename, dirname, extname, relative } from 'node:path';

import { parseDocument } from 'yaml';

import { shellArg } from '../assets/script';
import { findCategoryRequests } from '../catalogue/categories';
import { saysWhatLinkSaw } from '../setup/digest';
import {
  findSetup,
  listSetupFiles,
  readSetupFile,
  setupsRoot,
  type HeldTools,
} from '../setup/files';
import {
  devtuneSetupFile,
  devtuneSetupNames,
  runDigest,
  syncedFileDigest,
  type SetupLink,
} from '../setup/link';
import { resolveSetup, type ResolvedSetup } from '../setup/resolve';
import type { SetupFile } from '../setup/schema';
import type { RunPlan } from './args';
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
import { NotLoggedInError, UploadError, UsageError } from './errors';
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
  return { target, list, names: devtuneSetupNames(list.setups) };
}

/** The tools each DevTune setup holds, by id, for checking the files linked to them. */
export function heldTools(setups: DevtuneSetups): HeldTools {
  return (id) => setups.list.setups.find((setup) => setup.id === id)?.tools;
}

/** The DevTune setup `arg` names: by its name, its id or its category slug. */
export function findDevtuneSetup(setups: DevtuneSetups, arg: string) {
  return setups.list.setups.find(
    (setup) =>
      setups.names.get(setup.id) === arg ||
      setup.id === arg ||
      setup.category_slug === arg,
  );
}

/**
 * Records in the file at `path` the setup it is now linked to and what it saw: DevTune's snapshot
 * digest and the digest of `content`, the content saved, as DevTune holds it (syncedFileDigest).
 * Edits only id and synced, keeping the file's comments and layout. `shown` names a path in a refusal.
 */
export function writeLink(
  path: string,
  content: SetupFile,
  link: SetupLink,
  shown: (path: string) => string,
) {
  const document = parseDocument(readFileSync(path, 'utf8'));
  document.set('id', link.id);
  document.set('synced', {
    setup: link.setupDigest,
    file: syncedFileDigest(content, link),
  });
  writeSetupText(dirname(path), path, document.toString({ lineWidth: 0 }), {
    replace: true,
    shown,
  });
}

/** Whether a DevTune setup is the one a new file's save would land on: the same job line, or category. */
export function sameSubject(setup: DevtuneSetup, content: SetupFile) {
  if (content.from) return setup.source_category_slug === content.from;
  return (
    setup.kind === 'job' &&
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

/** The command that links the unlinked setup file `file`, named as push finds it, to the DevTune setup its push would land on, named just before. */
export function pushLinkLine(file: string, env: HostIo['env']) {
  return `Run ${agentpicksInvocation(env)} push ${file} --link to replace that setup with this setup file and link them.`;
}

/**
 * The name of the project's DevTune setup `matches` picks, such as the one an unlinked file's push would land on,
 * which `push --link` links it to; undefined when there is none, or when the setups can't be read, since only a hint
 * names it.
 */
async function linkableSetup(
  matches: (setup: DevtuneSetup) => boolean,
  ctx: CliContext,
  purpose: 'run' | 'upload',
): Promise<string | undefined> {
  let setups: DevtuneSetups;
  try {
    setups = await readSetups(ctx, purpose);
  } catch (error) {
    if (error instanceof NotLoggedInError || error instanceof UploadError)
      return undefined;
    throw error;
  }
  const setup = setups.list.setups.find(matches);
  return setup && setups.names.get(setup.id);
}

/** Says why a linked file's DevTune setup is gone, and the way out. */
export function orphanedMessage(shown: string, id: string) {
  return `${shown} is linked to DevTune setup ${id}, which the project no longer has. Remove id and synced from it to push it as a new setup, or delete the file.`;
}

/** A setup a run plans from: a file's, or a DevTune setup's with no file. */
export interface RunSetup {
  path: string;
  name: string;
  root: string;
  setup: ResolvedSetup;
}

/**
 * A DevTune setup `name` names, as a setup a run can plan from, when no file has that name: null
 * when there is no sign-in or no such setup, so the caller refuses as it would without DevTune.
 */
export async function devtuneRunSetup(
  name: string,
  root: string,
  ctx: CliContext,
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
  return setup ? runSetupOf(setups, setup, root, ctx.io.env) : null;
}

/**
 * One of the project's DevTune setups as a setup a run can plan from; refuses one that can't run as
 * it stands, and one that asks an add request of its own (a job, or an edited copy): anyone who can
 * edit the setup in DevTune could write that request, and the agent runs it with this machine's keys,
 * so it runs only from a file on this machine.
 */
export function runSetupOf(
  setups: DevtuneSetups,
  setup: DevtuneSetup,
  root: string,
  env: HostIo['env'],
): RunSetup {
  const name = setups.names.get(setup.id)!;
  const shown = `DevTune setup ${name}`;
  const mapped = devtuneSetupFile(setup);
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
      `${shown} asks its own add request, which agentpicks runs only from a setup file. Run ${agentpicksInvocation(env)} pull ${name} to write a setup file, then run that file; commit it for a workflow to run.`,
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
  return `${shown} has unpushed changes to its DevTune setup, so its runs would ask what DevTune doesn't hold. Run ${agentpicksInvocation(env)} push ${name}, then run it again, or pass --no-upload to keep bundles on this machine.`;
}

/**
 * Whether a linked file says something DevTune's setup didn't hold when pull or push last saw it. For an add run, which
 * doesn't run the check, a check DevTune doesn't hold isn't one.
 */
function hasUnpushedChanges(content: SetupFile, intent: 'add' | 'use') {
  return !saysWhatLinkSaw(content, intent === 'add');
}

/** Why a linked file's runs can't upload under its setup until it is pulled: DevTune changed the setup since. */
function devtuneChangedMessage(
  shown: string,
  name: string,
  env: HostIo['env'],
) {
  return `${shown}'s DevTune setup changed since the setup file last saw it, so its runs would ask what DevTune no longer holds. Run ${agentpicksInvocation(env)} pull ${name}, then run it again, or pass --no-upload to keep bundles on this machine.`;
}

/** The DevTune setup a linked file's runs upload under, whose category slug files them on its series. */
async function linkedSetup(
  id: string,
  shown: string,
  ctx: CliContext,
  purpose: 'run' | 'upload',
): Promise<DevtuneSetup> {
  const setups = await readSetups(ctx, purpose);
  const setup = setups.list.setups.find((each) => each.id === id);
  if (!setup) throw new UsageError(orphanedMessage(shown, id));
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
 * `content` is the file's and `path` where it is, both absent for a DevTune setup run by name.
 */
export async function linkUploads(
  plan: RunPlan,
  setup: ResolvedSetup,
  content: SetupFile | undefined,
  shown: string,
  ctx: CliContext,
  path?: string,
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
          setup: {
            ...plan.setup,
            record: {
              ...plan.setup.record,
              asked: runDigest(content, intent),
              ...(unpushed ? { unpushed: true } : {}),
            },
          },
        }
      : plan;
  if (setup.id === null) {
    // A setup the project already has for the file's job or category: a plain push refuses to overwrite it.
    const linkable =
      content &&
      (await linkableSetup((each) => sameSubject(each, content), ctx, 'run'));
    const push = `${agentpicksInvocation(ctx.io.env)} push ${pushed()}${linkable ? ' --link' : ''}`;
    if (intent === 'use')
      throw new UsageError(
        `${shown}'s use runs upload under its DevTune setup, which holds its use request, and the setup file isn't linked to ${linkable ? `DevTune setup ${linkable}` : 'one'}. Run ${push} first, or pass --no-upload to keep bundles on this machine.`,
      );
    if (setup.customReason)
      throw new UsageError(
        `${shown} is a custom setup (${setup.customReason}), so its runs have no DevTune setup to upload under. Run ${push} first, or pass --no-upload to keep bundles on this machine.`,
      );
    if (linkable) ctx.out(unlinkedRunsLine(shown, pushed(), linkable, ctx));
    return plan;
  }
  const linked = await linkedSetup(setup.id, shown, ctx, 'run');
  // The read linking does anyway says whether DevTune moved on since the file's pull or push.
  if (content?.synced && linked.snapshot_digest !== content.synced.setup)
    throw new UsageError(devtuneChangedMessage(shown, setup.name, ctx.io.env));
  if (unpushed)
    throw new UsageError(unpushedMessage(shown, pushed(), ctx.io.env));
  const slug = linked.category_slug;
  return {
    ...plan,
    tests: plan.tests.map((test) => ({
      ...test,
      category: { ...test.category, slug },
    })),
  };
}

/** Says an unlinked file's add runs upload under its category, not the project's setup `linkable` of it, and the way to link them; `file` as pushLinkLine takes it. */
function unlinkedRunsLine(
  shown: string,
  file: string,
  linkable: string,
  ctx: CliContext,
) {
  return `${shown} isn't linked to DevTune setup ${linkable}, so its runs won't show in that setup's History. ${pushLinkLine(file, ctx.io.env)}`;
}

/** What the plan's runs ask: `use` with --only use, else the add request. */
function planIntent(plan: RunPlan): 'add' | 'use' {
  return plan.tests.some((test) => test.intent === 'use') ? 'use' : 'add';
}

/**
 * The bundle with its manifest naming its linked setup's category, for a bundle a linked setup
 * wrote with --no-upload, whatever category it recorded; null when the bundle names no DevTune
 * setup. A bundle that ran a file's changes not pushed, or a custom setup not yet linked, files
 * under the setup its file is linked to now, once a push has saved exactly what the run asked: the add request, or a
 * use run's use request and check.
 */
export async function linkedBundle(
  bundle: BundleOnDisk,
  ctx: CliContext,
): Promise<BundleOnDisk | null> {
  const record = bundle.setup;
  if (!record) return null;
  const shown = `${bundle.dir} (a run of ${record.name})`;
  // A setup `from` a category with nothing of its own uploads as that category, linked or not.
  const custom = bundle.manifest.request.category.startsWith(
    CUSTOM_SETUP_CATEGORY_PREFIX,
  );
  const id =
    record.id && !record.unpushed
      ? record.id
      : record.unpushed || custom
        ? await pushedSince(bundle, record, shown, ctx)
        : null;
  if (!id) {
    // A run uploading as its category bypasses the History of any setup the project has of it, whether or not its
    // file is linked since; only a file here still unlinked can be linked with push --link.
    const { category } = bundle.manifest.request;
    const bypassed =
      !custom &&
      (await linkableSetup(
        (setup) => setup.source_category_slug === category,
        ctx,
        'upload',
      ));
    const file = bypassed ? namedFile(record.name, ctx) : undefined;
    if (bypassed)
      ctx.out(
        file && file.id === undefined
          ? unlinkedRunsLine(shown, shellArg(record.name), bypassed, ctx)
          : `${shown} uploads as its category, so it won't show in DevTune setup ${bypassed}'s History.`,
      );
    return null;
  }
  const slug = (await linkedSetup(id, shown, ctx, 'upload')).category_slug;
  return {
    ...bundle,
    manifest: {
      ...bundle.manifest,
      request: { ...bundle.manifest.request, category: slug },
    },
  };
}

/**
 * The DevTune setup the run's file is linked to now, when the file is pushed and tests what the run
 * tested: the run digest it records. Null for a bundle of a setup never linked that recorded none,
 * which `upload` refuses as custom. The bundle's setup name is only ever a name in the repository's
 * agentpicks folder, never a path, since a bundle can come from anywhere.
 */
async function pushedSince(
  bundle: BundleOnDisk,
  record: BundleSetup,
  shown: string,
  ctx: CliContext,
): Promise<string | null> {
  const { dir } = bundle;
  if (!record.asked) {
    if (!record.id) return null;
    throw new UsageError(
      `${shown} ran with unpushed changes to its DevTune setup, so it can't upload under it. Run ${agentpicksInvocation(ctx.io.env)} push ${shellArg(record.name)}, then run the setup again.`,
    );
  }
  const content = namedFile(record.name, ctx);
  if (!content)
    throw new UsageError(
      `${shown} uploads under the DevTune setup its setup file ${record.name} is linked to, and there is no readable setup file ${record.name} here. Run ${agentpicksInvocation(ctx.io.env)} upload from the repository whose agentpicks folder holds it.`,
    );
  const intent = bundle.manifest.request.intent === 'use' ? 'use' : 'add';
  const asked = runDigest(content, intent) === record.asked;
  const runAgain = `Run ${agentpicksInvocation(ctx.io.env)} run ${record.name} again to upload its runs.`;
  if (content.id === undefined || hasUnpushedChanges(content, intent)) {
    if (!asked)
      throw new UsageError(
        `${shown} tested a version of ${record.name} that the file no longer holds, so no push can save what it tested. ${runAgain}`,
      );
    // A setup the project already has for the file's job or category: a plain push refuses to overwrite it.
    const linkable =
      content.id === undefined &&
      (await linkableSetup(
        (each) => sameSubject(each, content),
        ctx,
        'upload',
      ));
    throw new UsageError(
      `${shown} tested what ${record.name} holds now, which isn't saved to DevTune yet. Run ${agentpicksInvocation(ctx.io.env)} push ${shellArg(record.name)}${linkable ? ' --link' : ''}, then ${agentpicksInvocation(ctx.io.env)} upload ${shellArg(dir)} again.`,
    );
  }
  if (!asked || (record.id && record.id !== content.id))
    throw new UsageError(
      `${shown} tested a version of ${record.name} that DevTune doesn't hold, so it can't upload under its setup. ${runAgain}`,
    );
  return content.id;
}

/** The content of the one setup file named `name` in the repository's agentpicks folder; undefined when none is readable. */
function namedFile(name: string, ctx: CliContext) {
  const named = listSetupFiles(setupsRoot(ctx.cwd)).filter(
    (path) => basename(path, extname(path)) === name,
  );
  return named.length === 1 ? readSetupFile(named[0]!).content : undefined;
}
