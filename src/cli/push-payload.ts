/**
 * ABOUTME: What `agentpicks push` sends for a setup file, every save to `PUT agent-picks/setup`. A template file saves
 * its copy in the job shape, with its job line, requests and its full tool list (own, competitors and tools.others),
 * so DevTune holds exactly what the file holds; a new copy names its template by `template`, a linked one by its
 * `source_category_id`, and its template is the one its DevTune setup started from. The setup shape is kept for a file
 * linked to a setup on a public template, which can't change its tools or job line, and for a linked copy whose file
 * changes only requests the job save can't hold. A job saves in the job shape. Each carries the digest the file last
 * saw (null for a new setup), so DevTune refuses concurrent changes as setup_changed. Models stay as DevTune holds
 * them. A job file without tools.others keeps a tool it can't name and drops one it stops selecting. Copies omit
 * building blocks to keep their inherited or saved recognition, and the job save keeps their improve request; blank
 * jobs send the blocks DevTune lists. Catalogue tools go by key and the job save fills in their signals;
 * customer-authored tools carry their full entries. Both shapes carry the use request and the success check when the
 * file or DevTune's setup has one, and nothing for either otherwise.
 */

import { findCategoryRequests } from '../catalogue/categories';
import { PROMPT_INTENTS } from '../catalogue/prompt-intents';
import {
  canonical,
  devtuneAgent,
  fileCheck,
  fileTool,
  localOnlyAgents,
  nameableStack,
} from '../setup/link';
import {
  CATALOGUE_TOOL_KEYS,
  SETUP_MAX_COMPETITORS,
  savedCheck,
} from '../setup/rules';
import type { SetupFile, SetupToolEntry, SetupToolRef } from '../setup/schema';
import type {
  DevtuneCheck,
  DevtuneSetup,
  DevtuneSetupList,
} from './devtune-setups';
import { UsageError } from './errors';
import { agentpicksInvocation } from './invocation';
import { SELF_RUN_AGENTS } from './self-run-agents';

/** A save: the body `PUT agent-picks/setup` takes, in the setup shape or, with a job line, the job shape. */
export interface PushRequest {
  body: Record<string, unknown>;
  /** The file's agents DevTune's hosted tests don't offer, saved with no pair (`localOnlyAgents`). */
  localOnly: string[];
}

/** The job save's empty building blocks, for a new job. */
const NO_BUILDING_BLOCKS = { packages: {}, codePatterns: [] };

/**
 * The request that saves `file` as `current` (null for a new setup), or a UsageError naming what
 * the file must say first. `shown` names the file in messages; `repositoryStacks` supplies detected
 * stacks for a new repository file without changing where its runs test.
 */
export function pushRequest(
  file: SetupFile,
  current: DevtuneSetup | null,
  list: DevtuneSetupList,
  shown: string,
  repositoryStacks?: string[],
): PushRequest {
  // A linked setup saves as the kind DevTune holds, a copy as its template's whatever the file says; only a new one
  // reads its template from the file's from:.
  const template = current
    ? current.kind === 'job'
      ? null
      : current.source_category_slug
    : (file.from ?? null);
  const from = template ? findCategoryRequests(template) : undefined;
  if (template && !from)
    throw new UsageError(
      `${shown}: its DevTune setup started from ${template}, which this version of agentpicks doesn't have. Update agentpicks, then push again.`,
    );
  const linkedCopy =
    current?.kind === 'copy' && current.source_category_slug === from?.slug
      ? current
      : null;
  const runsIn = from?.slug ?? 'job-';
  const tools = [
    ...(file.tools?.own !== undefined ? [file.tools.own] : []),
    ...(file.tools?.competitors ?? []),
    ...(file.tools?.others ?? []),
  ];
  // With tools.others written, the file lists every tool the setup measures, so a save holds exactly those.
  const exact = file.tools?.others !== undefined;
  const key = (ref: SetupToolRef) => (typeof ref === 'string' ? ref : ref.key);
  // A customer's setup tracks at most six competitors; only one DevTune already holds with more, a public board, keeps
  // them.
  const competitors = file.tools?.competitors?.length ?? 0;
  if (
    competitors > SETUP_MAX_COMPETITORS &&
    (current?.competitor_tool_keys.length ?? 0) <= SETUP_MAX_COMPETITORS
  )
    throw new UsageError(
      `${shown}: a setup tracks at most ${SETUP_MAX_COMPETITORS} competitors, and tools.competitors lists ${competitors}. Remove ${competitors - SETUP_MAX_COMPETITORS}, then push again.`,
    );
  const localOnly = localOnlyAgents(file.agents, list.catalogue);
  const shared = {
    ...checkBody(file, current),
    environment_ids: environmentIds(
      file,
      current,
      list,
      runsIn,
      shown,
      repositoryStacks,
    ),
    agent_models: agentModels(file, current, list, shown, localOnly),
    snapshot_digest: current ? (file.synced?.setup ?? null) : null,
    ...(current ? { setup: current.id } : {}),
  };
  if (from) {
    const named = [
      ...(file.tools?.own !== undefined
        ? [{ ref: file.tools.own, field: 'tools.own' }]
        : []),
      ...(file.tools?.competitors ?? []).map((ref, index) => ({
        ref,
        field: `tools.competitors[${index}]`,
      })),
      ...(file.tools?.others ?? []).map((ref, index) => ({
        ref,
        field: `tools.others[${index}]`,
      })),
    ];
    for (const { ref, field } of named)
      if (
        typeof ref !== 'string' &&
        CATALOGUE_TOOL_KEYS.has(ref.key) &&
        !heldAsWritten(ref, current)
      )
        throw new UsageError(
          `${shown}: ${field}: ${ref.key} is a catalogue tool. Use the key alone (${ref.key}), so pull and push keep the same tool.`,
        );
  }
  // The job line the save holds: the file's (a linked file's is filled from its DevTune setup's), else the DevTune
  // setup's or the template's. One other than the setup's, a reset to the template's name included, saves in the job
  // shape.
  const job = from ? (file.job ?? current?.name ?? from.name) : file.job;
  const ownJob = from !== undefined && job !== (current?.name ?? from.name);
  if (ownJob && current?.kind === 'category')
    throw new UsageError(
      `${shown}: this file is linked to a setup on a public template, which goes by the template's name, so push can't save job: ${job}. Set job: back to ${current.name}, or remove id and synced to push the file as a new setup.`,
    );
  const listed = new Set(tools.map(key));
  // Whether the file measures what DevTune's setup holds: the same tools, full entries as DevTune holds them.
  const toolsAsHeld =
    current !== null &&
    listed.size === current.tools.length &&
    tools.every((ref) =>
      typeof ref === 'string'
        ? current.tools.some((row) => row.tool_key === ref)
        : heldAsWritten(ref, current),
    );
  if (current?.kind === 'category' && !toolsAsHeld)
    throw new UsageError(
      `${shown}: this file is linked to a setup on a public template, which can't change its tools through push. Create a copy of the template in the DevTune app, pull that copy, then change its tools in its file and push again.`,
    );
  // A setup on a public template saves in the setup shape, which keeps its tools. So does a linked copy whose file
  // changes only requests the job save can't hold (a changed improve request, or add or recommend left out); every
  // other save of a template file saves the copy in the job shape, holding exactly the file's job line, requests and
  // tools.
  if (
    from &&
    (current?.kind === 'category' ||
      (linkedCopy &&
        toolsAsHeld &&
        !ownJob &&
        !jobRequestsHold(file, current, from)))
  ) {
    return {
      localOnly,
      body: {
        category_id:
          linkedCopy?.category_id ?? categoryId(list, from.slug, shown),
        tool_key: file.tools?.own === undefined ? null : key(file.tools.own),
        competitor_tool_keys: (file.tools?.competitors ?? []).map(key),
        ...setupRequests(file, current, from),
        ...shared,
      },
    };
  }
  if (!from && file.requests?.improve != null)
    throw new UsageError(
      `${shown}: requests.improve can't be saved on a job. Remove it, and change it in DevTune instead.`,
    );
  const copyRequests = from
    ? categoryJobRequests(file, current, from, shown)
    : null;
  const recommend = copyRequests?.recommend ?? file.requests?.recommend;
  if (!recommend)
    throw new UsageError(
      `${shown}: give requests.recommend. DevTune saves a job with its add and recommend requests.`,
    );
  const held = new Set([
    ...(current?.own_tool_key ? [current.own_tool_key] : []),
    ...(current?.competitor_tool_keys ?? []),
  ]);
  return {
    localOnly,
    body: {
      job,
      ...(!from
        ? { source_category_id: null }
        : current
          ? {
              source_category_id:
                linkedCopy?.source_category_id ??
                categoryId(list, from.slug, shown),
            }
          : templateField(list, from.slug, shown)),
      requests: {
        ...(copyRequests ?? {
          add: file.requests?.add,
          recommend,
          hosted: file.requests?.hosted ?? null,
        }),
        ...heldUseRequest(file, current),
      },
      ...(!from
        ? { building_blocks: current?.building_blocks ?? NO_BUILDING_BLOCKS }
        : {}),
      tools: [
        ...tools.map((ref) => jobTool(ref, current)),
        // A job file without tools.others keeps a tool DevTune measures that is neither yours nor a competitor, and
        // drops one its file stops selecting. A template file, filled before its save, lists every tool it measures.
        ...(from || exact ? [] : (current?.tools ?? []))
          .filter((row) => !listed.has(row.tool_key) && !held.has(row.tool_key))
          .map(heldJobTool),
      ],
      own_tool_key: file.tools?.own === undefined ? null : key(file.tools.own),
      competitor_tool_keys: (file.tools?.competitors ?? []).map(key),
      ...shared,
    },
  };
}

/**
 * Whether the job save can hold the file's requests on its linked copy `current`: add and recommend given, and the
 * improve request as the copy holds it, since the job save keeps improve and takes no other.
 */
function jobRequestsHold(
  file: SetupFile,
  current: DevtuneSetup,
  from: NonNullable<ReturnType<typeof findCategoryRequests>>,
) {
  const published = (intent: 'improve') =>
    from.prompts.find((prompt) => prompt.intent === intent)?.text ?? null;
  const improve =
    file.requests?.improve === undefined
      ? published('improve')
      : file.requests.improve;
  return (
    file.requests?.add !== null &&
    file.requests?.recommend !== null &&
    improve === (current.requests.improve ?? null)
  );
}

/**
 * The job API requires add and recommend, allows a null hosted request, and keeps improve and the
 * ending unchanged. A copy's inherited improve request can therefore only be kept as held.
 */
function categoryJobRequests(
  file: SetupFile,
  current: DevtuneSetup | null,
  from: NonNullable<ReturnType<typeof findCategoryRequests>>,
  shown: string,
) {
  const published = (intent: (typeof PROMPT_INTENTS)[number]) =>
    from.prompts.find((prompt) => prompt.intent === intent)?.text ?? null;
  const effective = (intent: (typeof PROMPT_INTENTS)[number]) =>
    file.requests?.[intent] === undefined
      ? published(intent)
      : file.requests[intent];
  const improve = effective('improve');
  const heldImprove = current
    ? (current.requests.improve ?? null)
    : published('improve');
  if (improve !== heldImprove)
    throw new UsageError(
      `${shown}: requests.improve can't be changed while push saves the copy's tools or job line, or saves a new setup. Keep the inherited or pulled requests.improve value, then push again.`,
    );
  const add = effective('add');
  const recommend = effective('recommend');
  for (const [intent, text] of [
    ['add', add],
    ['recommend', recommend],
  ])
    if (!text)
      throw new UsageError(
        `${shown}: requests.${intent} can't be left out while push saves the copy's tools or job line, or saves a new setup. Give its text, push, then push the omission separately.`,
      );
  return { add, recommend, hosted: effective('hosted') };
}

/** How the setup and job saves take a request a copy leaves out, or a use request removed. */
export const OMITTED_REQUEST = 'omitted';

/**
 * The use request to save: the file's, or "omitted" to remove the one DevTune holds when the file has none, so deleting
 * requests.use from the file removes it; nothing when neither has one, which a DevTune that holds no use requests
 * also takes.
 */
function heldUseRequest(
  file: SetupFile,
  current: DevtuneSetup | null,
): { use?: string } {
  if (file.requests?.use !== undefined) return { use: file.requests.use };
  return current?.requests.use ? { use: OMITTED_REQUEST } : {};
}

/**
 * The success check to save, in the shape both save shapes take: the file's, with what it leaves out as the default (the test app's
 * own check on, no command, the default time limit), and its `files` only when it has them, so a file without them
 * keeps the files DevTune lists; or the default to clear the one DevTune holds when the file has none. Nothing when
 * neither has one, so a DevTune that holds no checks is sent none.
 */
function checkBody(
  file: SetupFile,
  current: DevtuneSetup | null,
): { check?: DevtuneCheck } {
  if (file.check) return { check: savedCheck(file) };
  return fileCheck(current?.check ?? null, undefined)
    ? { check: { default: true, command: null, timeout: null } }
    : {};
}

/**
 * A template setup's requests: the file's, null as left out, and for a request it no longer
 * overrides or leaves out, the template's own text again, so deleting a request from the file goes
 * back to the template's. It leaves out a request the linked setup already holds, so a file that writes its copy's
 * requests out saves what one that inherits them saves.
 */
function setupRequests(
  file: SetupFile,
  current: DevtuneSetup,
  from: NonNullable<ReturnType<typeof findCategoryRequests>>,
) {
  const requests: Record<string, string> = {};
  for (const intent of PROMPT_INTENTS) {
    const text = file.requests?.[intent];
    const published = from.prompts.find((p) => p.intent === intent)?.text;
    const held = current.requests[intent] ?? null;
    if (text === null) requests[intent] = OMITTED_REQUEST;
    else if (text !== undefined) {
      if (text !== held) requests[intent] = text;
    } else if (published && held !== published) requests[intent] = published;
  }
  Object.assign(requests, heldUseRequest(file, current));
  return Object.keys(requests).length ? { requests } : {};
}

/** Whether DevTune's setup holds a file's full entry as the file writes it, as pull wrote it. */
function heldAsWritten(entry: SetupToolEntry, current: DevtuneSetup | null) {
  const row = current?.tools.find((each) => each.tool_key === entry.key);
  return (
    row?.signals != null &&
    canonical(fileTool({ ...row, signals: row.signals })) === canonical(entry)
  );
}

/**
 * A tool DevTune's setup holds as the job save takes it: in full with the signals DevTune sent, or a
 * catalogue tool, whose signals DevTune doesn't send, by key alone.
 */
function heldJobTool(row: DevtuneSetup['tools'][number]) {
  return row.signals === null
    ? { tool_key: row.tool_key }
    : {
        tool_key: row.tool_key,
        display_name: row.display_name,
        brand_domain: row.brand_domain,
        signals: row.signals,
      };
}

/**
 * A file's tool as the job save takes it: a full entry's own signals, DevTune's for a key its setup
 * holds, or a catalogue tool by key alone, which the save fills in.
 */
function jobTool(ref: SetupToolRef, current: DevtuneSetup | null) {
  const row = current?.tools.find(
    (each) => each.tool_key === (typeof ref === 'string' ? ref : ref.key),
  );
  if (typeof ref === 'string')
    return row ? heldJobTool(row) : { tool_key: ref };
  return {
    tool_key: ref.key,
    display_name: ref.name,
    brand_domain: ref.domain ?? null,
    signals: jobSignals(ref, row?.signals ?? null),
  };
}

/** A full entry's signals in the job save's shape, keeping DevTune's dismissed suggestions. */
function jobSignals(
  entry: SetupToolEntry,
  held: Record<string, unknown> | null,
) {
  const { packages, configNames, importPatterns, brandDomains, ...rest } =
    entry.signals;
  return {
    packages: packages ?? {},
    configNames: configNames ?? [],
    importPatterns: importPatterns ?? [],
    brandDomains: brandDomains ?? [],
    ...rest,
    ...(Array.isArray(held?.dismissedYieldsTo)
      ? { dismissedYieldsTo: held.dismissedYieldsTo }
      : {}),
  };
}

/** How a new setup names the template it starts from: `template`, by its slug, once DevTune lists it as published. */
function templateField(list: DevtuneSetupList, slug: string, shown: string) {
  categoryId(list, slug, shown);
  return { template: slug };
}

function categoryId(list: DevtuneSetupList, slug: string, shown: string) {
  const category = list.catalogue.categories.find((c) => c.slug === slug);
  if (!category)
    throw new UsageError(
      `${shown}: DevTune has no published template ${slug}. Choose another from:, or update agentpicks.`,
    );
  return category.id;
}

/** The file's stacks by id, and the test apps DevTune holds that this version can't name. */
function environmentIds(
  file: SetupFile,
  current: DevtuneSetup | null,
  list: DevtuneSetupList,
  runsIn: string,
  shown: string,
  repositoryStacks: string[] | undefined,
) {
  const stacks =
    file.stacks ??
    repositoryStacks?.filter((slug) => nameableStack(slug, runsIn));
  if (!stacks && current) return current.environments.map((env) => env.id);
  if (!stacks?.length)
    throw new UsageError(
      `${shown}: couldn't detect any supported stacks for this repository. Replace repo: with stacks: (for example, stacks: [nextjs]), then push again. To test the repository, pass --repo to ${agentpicksInvocation()} run.`,
    );
  const ids = stacks.map((slug) => {
    const env = list.catalogue.environments.find((each) => each.slug === slug);
    if (!env)
      throw new UsageError(
        `${shown}: DevTune has no stack ${slug}. Remove it from stacks:, or update agentpicks.`,
      );
    return env.id;
  });
  const kept = (current?.environments ?? [])
    .filter((env) => !nameableStack(env.slug, runsIn))
    .map((env) => env.id);
  return [...new Set([...ids, ...kept])];
}

/**
 * The agents and models to save: each agent the file names with the models DevTune holds for it,
 * or its first offered model for one DevTune doesn't test yet, none for one that runs only on this
 * machine (`localOnly`), and every agent the file can't name.
 */
function agentModels(
  file: SetupFile,
  current: DevtuneSetup | null,
  list: DevtuneSetupList,
  shown: string,
  localOnly: string[],
) {
  const held = current?.agent_models ?? [];
  if (!file.agents) {
    if (current) return held;
    throw new UsageError(
      `${shown}: give agents:, the agents DevTune tests the setup with.`,
    );
  }
  const named = file.agents.map(devtuneAgent);
  const local = localOnly.map(devtuneAgent);
  return [
    ...named.flatMap((agent) => {
      if (local.includes(agent)) return [];
      const models = held.filter((entry) => entry.agent === agent);
      if (models.length) return models;
      const model = list.catalogue.agents.find((each) => each.agent === agent)
        ?.models[0];
      if (!model)
        throw new UsageError(
          `${shown}: DevTune offers no model for ${agent}. Remove it from agents:.`,
        );
      return [{ agent, model }];
    }),
    ...held.filter(
      (entry) =>
        !named.includes(entry.agent) &&
        !SETUP_AGENT_KINDS.includes(entry.agent),
    ),
  ];
}

/** The agents a setup file can name, as DevTune ids. */
const SETUP_AGENT_KINDS: string[] = SELF_RUN_AGENTS.map((agent) => agent.kind);

/**
 * What a save leaves a setup's success check holding, by the file's field names, from `file` (`mine`) and from the
 * file DevTune's setup writes as (`theirs`), for the fields push names as changed. A check without files keeps
 * DevTune's beside a command; without a command, the save clears them. Keys and the finish line are DevTune's as it
 * holds them (`held`), which a file can't always write; a check without them keeps DevTune's.
 */
export function savedCheckFields(
  file: SetupFile,
  heldFile: SetupFile,
  held: DevtuneCheck | null | undefined,
) {
  const [mineCheck, theirsCheck] = [savedCheck(file), savedCheck(heldFile)];
  const theirs: Record<string, unknown> = {
    'check.default': theirsCheck.default,
    'check.command': theirsCheck.command,
    'check.timeout': theirsCheck.timeout,
    'check.files': theirsCheck.files ?? [],
    'check.keys': held?.keys ?? [],
    'check.finish_line': held?.finish_line ?? null,
  };
  const mine: Record<string, unknown> = {
    'check.default': mineCheck.default,
    'check.command': mineCheck.command,
    'check.timeout': mineCheck.timeout,
    'check.files':
      mineCheck.files ??
      (mineCheck.command !== null ? theirs['check.files'] : []),
    'check.keys': mineCheck.keys ?? theirs['check.keys'],
    'check.finish_line':
      mineCheck.finish_line === undefined
        ? theirs['check.finish_line']
        : mineCheck.finish_line,
  };
  return { mine, theirs };
}

/**
 * Whether saving `file` leaves the success check DevTune holds (`held`): every field savedCheckFields compares, lists
 * as sets, so a key DevTune attaches that the file leaves out reads as a change, as push names it.
 */
export function sameSavedCheck(
  file: SetupFile,
  heldFile: SetupFile,
  held: DevtuneCheck | null | undefined,
) {
  const { mine, theirs } = savedCheckFields(file, heldFile, held);
  const comparable = (value: unknown) =>
    canonical(Array.isArray(value) ? [...value].sort() : value);
  return Object.keys(mine).every(
    (key) => comparable(mine[key]) === comparable(theirs[key]),
  );
}
