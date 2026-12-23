/**
 * ABOUTME: Turns a parsed setup file into what a run tests, checked against the catalogue. `from` is the template the
 * setup started from: a file that leaves out its job line, requests or `tools.others` has them filled from it, which is
 * deprecated (`fillFromTemplate`), and its stacks must run in it. What a run measures and recognises is the
 * file's own tools (`tools.own`, `tools.competitors` and `tools.others`): a tool key must be a tool of DevTune's
 * catalogue (one this version knows, or one the linked DevTune setup holds without signals), whose signals DevTune
 * holds, so a run here recognises it only through the early stop of a template whose every tool the file measures;
 * full tool entries add their package and config names to the early stop, as a job's tools do in a managed run, and an
 * entry with none adds nothing. A setup that is its template as published (the template's job line, requests and
 * tools, no signals of its own) uploads as that template; any other is custom. The rules DevTune's saves share (`rules.ts`) hold too: the tool limit, no
 * `yieldsTo` loop and the request guard, and no request naming a tool it measures, but the `use` request, which names
 * the setup's own tool and no competitor. `use` and `check` change nothing a plain run asks, so neither makes a setup
 * custom. Every problem names the field and the fix.
 */

import {
  CATEGORY_REQUESTS,
  findCategoryRequests,
  type CategoryRequests,
} from '../catalogue/categories';
import {
  CATALOGUE_TOOL_IDENTITIES,
  CATEGORY_TOOLS,
} from '../catalogue/category-tools.generated';
import type { EarlyStopPatterns } from '../catalogue/early-stop';
import {
  environmentRunsIn,
  findEnvironment,
  isRetiredEnvironment,
  setupEnvironments,
  type EnvironmentDefinition,
} from '../catalogue/environments';
import { PROMPT_INTENTS, type PromptIntent } from '../catalogue/prompt-intents';
import { agentpicksInvocation } from '../cli/invocation';
import {
  workingCall,
  testKey,
  type WorkingCall,
  type TestKey,
} from '../run/test-keys';
import { saysWhatLinkSaw } from './digest';
import {
  CATALOGUE_TOOL_KEYS,
  hasYieldsCycle,
  jobLineProblem,
  REQUEST_PROBLEM_MESSAGES,
  requestProblem,
  requestToolNames,
  SETUP_MAX_COMPETITORS,
  savedCheck,
  type SetupCheck,
  TEXT_PROBLEM_MESSAGES,
  setupMaxTools,
} from './rules';
import type { SetupFile, SetupToolEntry, SetupToolRef } from './schema';
import { fillFromTemplate } from './template';

/** The repository a file tests, relative to its repository root, and the commit to test; null for stacks. */
export function fileRepo(file: SetupFile): ResolvedSetup['repo'] {
  if (file.repo === undefined) return null;
  return typeof file.repo === 'string' ? { path: file.repo } : file.repo;
}

/** A problem with one field of a setup file; `field` is its path, such as `tools.competitors[1]`. */
export interface SetupProblem {
  field: string;
  message: string;
  /** A problem only a run has: push saves a file whose only problems are these. */
  runOnly?: true;
}

/** A setup file resolved against the catalogue, ready to plan runs from. */
export interface ResolvedSetup {
  name: string;
  id: string | null;
  /** What pull or push last saw, for a linked file. */
  synced: { setup: string; file: string } | null;
  from: string | null;
  /** The job line: the file's, or its `from` category's name. */
  job: string;
  /**
   * The category the setup's runs record and upload as: `from` for a setup that is its category as
   * published, else null (a custom setup: its own job, or `from` with requests or tools of its own).
   */
  category: CategoryRequests | null;
  /** What the run asks: the file's `add` request, or its category's. */
  request: { intent: 'add'; text: string };
  /** What `run --full` asks beside `use`: every pick request the file holds or inherits, `add` first. */
  requests: { intent: PromptIntent; text: string }[];
  /**
   * What `run --only use` asks instead: the file's `use` request, with the own tool's brand domains, whose refusal of the
   * check reads as needing a key; null when it has none.
   */
  use: { intent: 'use'; text: string; brandDomains: string[] } | null;
  /** The names a request may call the setup's own tool by (`toolNames`); none without one. */
  ownNames: string[];
  /** The success check a `use` run runs, as DevTune's saves take it: the file's, its omissions filled in. */
  check: SetupCheck;
  /** The test keys a `use` run relays (`check.keys` defined in the file), their header and form filled in; none without any. */
  keys: TestKey[];
  /** The keys `check.keys` names as stored in DevTune, which a self-run can't add; none without any. */
  storedKeys: string[];
  hasMcpServer?: boolean;
  /** The live call that proves a `use` run's job done (`check.working_call`), its defaults filled in; null without one. */
  workingCall: WorkingCall | null;
  /** Every tool it measures: the file's, and any other its linked DevTune setup holds. */
  toolKeys: string[];
  /** What the early-stop watcher treats as a pick having landed. */
  earlyStop: EarlyStopPatterns;
  /** Why the setup is custom, for the upload refusal; null when it isn't. */
  customReason: string | null;
  /**
   * The catalogue tools it measures that its early stop doesn't hold (every key in a setup without
   * `from`, and any the linked DevTune setup measures beside your tool and competitors), whose picks
   * only DevTune, which holds their signals, can read.
   */
  unrecognised: string[];
  stacks: EnvironmentDefinition[] | null;
  /** The repository path, relative to the file's repository root, and the commit to test. */
  repo: { path: string; ref?: string } | null;
  agents: string[] | null;
  runs: number | null;
}

/**
 * A tool the file's linked DevTune setup holds, as DevTune sends it: a catalogue tool with null
 * signals, since DevTune keeps those.
 */
export interface HeldTool {
  tool_key: string;
  display_name: string;
  signals: Record<string, unknown> | null;
}

/** A watcher pattern that never matches: its input is normalised to have no underscores. */
export const NEVER_PATTERN = '__no-pick__';

/**
 * `held` is what the file's linked DevTune setup holds, when DevTune was read: a key DevTune sent
 * without signals is a catalogue tool even if this version doesn't know it. A category file may
 * also name any catalogue tool this version knows; push saves it to the category's copy.
 */
export function resolveSetup(
  name: string,
  given: SetupFile,
  held?: readonly HeldTool[],
): { setup: ResolvedSetup; problems: [] } | { problems: SetupProblem[] } {
  const problems: SetupProblem[] = [];
  const { file } = fillFromTemplate(given);
  const category = file.from ? findCategoryRequests(file.from) : undefined;
  if (!file.from && !file.job)
    problems.push({
      field: 'job',
      message:
        'Give the job line, or start from a built-in common job with from: (one of ' +
        `${CATEGORY_REQUESTS.map((c) => c.slug).join(', ')}).`,
    });
  const add =
    file.requests?.add === null
      ? undefined
      : (file.requests?.add ?? category?.prompts[0].text);
  if (!add)
    problems.push({
      field: 'requests.add',
      message:
        file.requests?.add === null
          ? "A run asks the add request, so it can't be left out. Give it, or delete the line to inherit from:'s."
          : 'Give the add request, the one a run asks, or inherit it with from:.',
      // DevTune saves a template's copy with its add request left out; only a run here needs one.
      ...(file.from && file.requests?.add === null
        ? { runOnly: true as const }
        : {}),
    });
  if (file.stacks && file.repo)
    problems.push({
      field: 'repo',
      message:
        'Give stacks or repo, not both: a run tests stacks or your repository.',
    });

  const tools = toolRefs(file);
  if (!file.from && tools.length === 0)
    problems.push({
      field: 'tools',
      message:
        "Give your tool under tools.own, or competitors under tools.competitors, each with its signals or, for a tool in DevTune's catalogue, by its key, so a run can recognise a pick.",
    });
  const templateKeys = file.from ? (CATEGORY_TOOLS[file.from] ?? []) : [];
  for (const { ref, field } of tools) {
    if (typeof ref !== 'string') {
      if (templateKeys.includes(ref.key))
        problems.push({
          field: `${field}.key`,
          message: `${ref.key} is a tool of the common job ${file.from} in DevTune's catalogue. Name it by its key alone (${ref.key}), or give your entry another key.`,
        });
      continue;
    }
    const row = held?.find((each) => each.tool_key === ref);
    if (file.from) {
      if (!row && !CATALOGUE_TOOL_KEYS.has(ref))
        problems.push({
          field,
          message: `${ref} isn't a tool in this version of agentpicks' catalogue. Give the full entry: key, name and signals, and optionally domain; or, for a tool DevTune's catalogue has added since, update agentpicks.`,
        });
    } else if (!CATALOGUE_TOOL_KEYS.has(ref) && row?.signals !== null)
      problems.push({
        field,
        message: row
          ? `${ref} is a tool of your own, which a file gives in full. Run ${agentpicksInvocation()} pull to write its entry, or give the full entry: key, name and signals, and optionally domain.`
          : `${ref} isn't a tool in this version of agentpicks' catalogue. Give the full entry: key, name and signals, and optionally domain; or, for a tool DevTune's catalogue has added since, update agentpicks.`,
      });
  }
  const entries = tools.flatMap(({ ref }) =>
    typeof ref === 'string' ? [] : [ref],
  );
  // A new setup is a customer's, which tracks at most six competitors; a linked one may hold what DevTune holds, as a
  // public board's every tool, and push checks it against that setup.
  const competitors = file.tools?.competitors?.length ?? 0;
  if (!file.id && competitors > SETUP_MAX_COMPETITORS)
    problems.push({
      field: 'tools.competitors',
      message: `A job tracks at most ${SETUP_MAX_COMPETITORS} competitors; it has ${competitors}.`,
    });
  const maxTools = setupMaxTools(file.from ?? null);
  if (tools.length > maxTools)
    problems.push({
      field: 'tools',
      message: `A job ${file.from ? `from ${file.from} ` : ''}holds at most ${maxTools} tools; it has ${tools.length}.`,
    });
  const keys = tools.map(({ ref }) =>
    typeof ref === 'string' ? ref : ref.key,
  );
  const repeated = keys.find((key, i) => keys.indexOf(key) !== i);
  if (repeated)
    problems.push({
      field: 'tools',
      message: `${repeated} is listed more than once. List each tool once, as own or as a competitor.`,
    });
  if (
    hasYieldsCycle(
      entries.map((tool) => ({
        toolKey: tool.key,
        yieldsTo: tool.signals.yieldsTo,
      })),
    )
  )
    problems.push({
      field: 'tools',
      message:
        "Tools' yieldsTo loop back on themselves, so no run could be classified. Remove a yieldsTo from the loop.",
    });
  // A linked file unchanged since pull or push still says the job line DevTune holds, which DevTune's save keeps, as it
  // keeps a setup from a category its name; any other line, an edited one included, is new.
  const unchanged = given.id !== undefined && saysWhatLinkSaw(given, true);
  const jobProblem =
    file.job === undefined
      ? null
      : jobLineProblem(file.job, [unchanged ? file.job : null, category?.name]);
  if (jobProblem)
    problems.push({ field: 'job', message: TEXT_PROBLEM_MESSAGES[jobProblem] });
  for (const intent of PROMPT_INTENTS) {
    const text = file.requests?.[intent];
    const problem = text == null ? null : requestProblem(text);
    if (problem)
      problems.push({
        field: `requests.${intent}`,
        message: REQUEST_PROBLEM_MESSAGES[problem],
      });
  }
  for (const intent of PROMPT_INTENTS) {
    const text = file.requests?.[intent];
    const named =
      text &&
      [
        ...entries.map((tool) => ({
          name: tool.name,
          words: entryWords(tool),
        })),
        // A tool by key: its key, and the name DevTune gives it, where DevTune sent one.
        ...tools.flatMap(({ ref }) => {
          if (typeof ref !== 'string') return [];
          const shown = held?.find(
            (each) => each.tool_key === ref,
          )?.display_name;
          return [
            { name: shown ?? ref, words: [ref, ...(shown ? [shown] : [])] },
          ];
        }),
        ...unlistedTools(file, held).map((key) => toolWords(key, held)),
      ].find((tool) => namesWord(text, tool.words));
    if (named)
      problems.push({
        field: `requests.${intent}`,
        message: `It names ${named.name}, a tool this job measures, so a run would test that name, not the job. Reword it without the tool.`,
      });
  }
  const useProblem = requestsUseProblem(file, held);
  if (useProblem) problems.push({ field: 'requests.use', message: useProblem });
  // Earlier listings ask for the same agent or stack again, which would double the runs and their cost.
  for (const field of ['stacks', 'agents'] as const) {
    const list: readonly string[] = file[field] ?? [];
    list.forEach((value, i) => {
      if (list.indexOf(value) !== i)
        problems.push({
          field: `${field}[${i}]`,
          message: `${value} is listed more than once. List each once.`,
        });
    });
  }

  const runsIn = file.from ?? 'job-';
  const stacks = (file.stacks ?? []).map((slug, i) => {
    const environment = findEnvironment(slug);
    if (
      !environment ||
      isRetiredEnvironment(slug) ||
      !environmentRunsIn(slug, runsIn)
    ) {
      problems.push({
        field: `stacks[${i}]`,
        message: `${slug} doesn't run ${file.from ? `in ${file.from}` : 'a job without from'}. Use one of ${stackChoices(runsIn)}.`,
      });
      return null;
    }
    return environment;
  });

  // Catalogue tools by key, whose signals only DevTune holds: a run here recognises them through the early stop of each
  // template whose every tool the file measures, and no other way.
  const byKey = keys.filter((_key, i) => typeof tools[i]!.ref === 'string');
  const covering = CATEGORY_REQUESTS.filter((template) => {
    const templateKeys = CATEGORY_TOOLS[template.slug] ?? [];
    return (
      templateKeys.length > 0 &&
      templateKeys.every((key) => byKey.includes(key))
    );
  });
  const covered = new Set(
    covering.flatMap((template) => CATEGORY_TOOLS[template.slug] ?? []),
  );
  // A catalogue tool the linked setup measures that the file doesn't list: a run here can't recognise it either.
  const heldUnlisted = (held ?? [])
    .filter((row) => row.signals === null && !keys.includes(row.tool_key))
    .map((row) => row.tool_key);
  const unrecognised = [...byKey, ...heldUnlisted].filter(
    (key) => !covered.has(key),
  );
  const added = [...byKey, ...heldUnlisted].filter(
    (key) => !templateKeys.includes(key),
  );
  const missing = templateKeys.filter((key) => !keys.includes(key));
  const customReason = file.from
    ? editedReason(category!, file, entries, added, missing)
    : 'it has its own job';
  // A setup's name follows what it asks and the tools it adds, not the template tools it leaves out, as a DevTune
  // copy made before its template gained a tool keeps the template's name (`devtuneSetupNames`).
  const nameReason = file.from
    ? editedReason(category!, file, entries, added, [])
    : customReason;
  if (nameReason && findCategoryRequests(name))
    problems.push({
      field: '(file)',
      message: `A job of your own can't share its name with the built-in common job ${name}. Rename the file.`,
    });
  const earlyStop = mergeEarlyStop(
    joinedEarlyStop(covering.map((template) => template.earlyStop)),
    entries,
    keys,
  );

  if (problems.length > 0) return { problems };

  return {
    problems: [],
    setup: {
      name,
      id: file.id ?? null,
      synced: file.synced ?? null,
      from: file.from ?? null,
      job: file.job ?? category!.name,
      category: customReason === null ? category! : null,
      request: { intent: 'add', text: add! },
      requests: PROMPT_INTENTS.flatMap((intent) => {
        const text = file.requests?.[intent];
        return text ? [{ intent, text }] : [];
      }),
      use:
        file.requests?.use === undefined
          ? null
          : {
              intent: 'use',
              text: file.requests.use,
              brandDomains: ownBrandDomains(file.tools?.own),
            },
      ownNames:
        file.tools?.own === undefined ? [] : toolNames(file.tools.own, held),
      check: savedCheck(file),
      ...(file.mcp_server ? { hasMcpServer: true } : {}),
      keys: (file.check?.keys ?? []).flatMap((key) =>
        typeof key === 'string' ? [] : [testKey(key)],
      ),
      storedKeys: (file.check?.keys ?? []).flatMap((key) =>
        typeof key === 'string' ? [key] : [],
      ),
      workingCall: file.check?.working_call
        ? workingCall(file.check.working_call)
        : null,
      toolKeys: [
        ...new Set([...keys, ...(held ?? []).map((row) => row.tool_key)]),
      ],
      earlyStop,
      customReason,
      unrecognised,
      stacks: file.stacks
        ? stacks.filter((env): env is EnvironmentDefinition => env !== null)
        : null,
      repo: fileRepo(file),
      agents: file.agents ?? null,
      runs: file.runs ?? null,
    },
  };
}

/**
 * Why the file's `use` request can't run, or null: it must pass the request guard, and name the setup's own tool
 * (`tools.own`) and no other tool it measures (its competitors and `unlistedTools`), as DevTune's save holds it
 * (spec 49 §7.1). A tool is named by the words
 * DevTune names it by: a full entry's or a catalogue tool's name, aliases and brand domains. A tool key neither the
 * catalogue nor the linked DevTune setup names can't be told apart from a rewording, so the request isn't refused for
 * leaving it unnamed here; push, which DevTune checks against the tool's name, refuses it.
 */
export function requestsUseProblem(
  file: SetupFile,
  held: readonly HeldTool[] | undefined,
): string | null {
  const text = file.requests?.use;
  if (text === undefined) return null;
  const problem = requestProblem(text);
  if (problem) return REQUEST_PROBLEM_MESSAGES[problem];
  const own = file.tools?.own;
  if (own === undefined)
    return 'A use request asks for your tool by name, and the job has no tools.own. Give your tool under tools.own, or remove requests.use.';
  const rival = [
    ...(file.tools?.competitors ?? []),
    ...unlistedTools(file, held),
  ]
    .map((ref) => toolWords(ref, held))
    .find((tool) => namesWord(text, tool.words));
  if (rival)
    return `It names ${rival.name}, another tool this job measures, and a use request names only your tool. Reword it without ${rival.name}.`;
  const mine = toolWords(own, held);
  const names = toolNames(own, held);
  if (mine.named && !namesWord(text, [...names, ...mine.words]))
    return `It doesn't name ${mine.name}, your tool (tools.own). Name it, such as "Add this with ${names[0] ?? mine.name}".`;
  return null;
}

/**
 * The name a tool goes by and the words that name it, as DevTune's use request rail reads them (its name, aliases and
 * brand domains); `named` says whether those include a name beside its key: a full entry's, a catalogue tool's, or one
 * the linked DevTune setup sent.
 */
function toolWords(ref: SetupToolRef, held: readonly HeldTool[] | undefined) {
  if (typeof ref !== 'string')
    return { name: ref.name, words: entryWords(ref), named: true };
  const catalogue = CATALOGUE_TOOL_IDENTITIES[ref];
  if (catalogue)
    return {
      name: catalogue.displayName,
      words: [
        catalogue.displayName,
        ...catalogue.aliases,
        ...catalogue.brandDomains,
      ],
      named: true,
    };
  const shown = held?.find((each) => each.tool_key === ref)?.display_name;
  return {
    name: shown ?? ref,
    words: [ref, ...(shown ? [shown] : [])],
    named: shown !== undefined,
  };
}

/**
 * The names a request may call a tool by (`requestToolNames`), first the one a drafted use request gives it: from a
 * full entry's or a catalogue tool's name, then its aliases; else the name its linked DevTune setup sent, or its key.
 */
export function toolNames(
  ref: SetupToolRef,
  held?: readonly HeldTool[],
): string[] {
  if (typeof ref !== 'string')
    return requestToolNames([ref.name, ...(ref.signals.aliases ?? [])]);
  const catalogue = CATALOGUE_TOOL_IDENTITIES[ref];
  if (catalogue)
    return requestToolNames([catalogue.displayName, ...catalogue.aliases]);
  return requestToolNames([
    held?.find((each) => each.tool_key === ref)?.display_name ?? ref,
  ]);
}

/** The own tool's brand domains: a catalogue tool's, or a full entry's with its domain. */
function ownBrandDomains(own: SetupToolRef | undefined): string[] {
  if (own === undefined) return [];
  if (typeof own === 'string')
    return CATALOGUE_TOOL_IDENTITIES[own]?.brandDomains ?? [];
  return [
    ...new Set([
      ...(own.signals.brandDomains ?? []),
      ...(own.domain ? [own.domain] : []),
    ]),
  ];
}

/**
 * The tools a setup measures beside its own and its competitors, which DevTune's rails check its requests against as
 * they check those: `tools.others`, and any other its linked DevTune setup holds.
 */
function unlistedTools(
  file: SetupFile,
  held: readonly HeldTool[] | undefined,
): SetupToolRef[] {
  const others = file.tools?.others ?? [];
  const listed = toolRefs(file).map(({ ref }) =>
    typeof ref === 'string' ? ref : ref.key,
  );
  return [
    ...others,
    ...new Set(
      (held ?? [])
        .map((row) => row.tool_key)
        .filter((key) => !listed.includes(key)),
    ),
  ];
}

function toolRefs(file: SetupFile): { ref: SetupToolRef; field: string }[] {
  return [
    ...(file.tools?.own === undefined
      ? []
      : [{ ref: file.tools.own, field: 'tools.own' }]),
    ...(file.tools?.competitors ?? []).map((ref, i) => ({
      ref,
      field: `tools.competitors[${i}]`,
    })),
    ...(file.tools?.others ?? []).map((ref, i) => ({
      ref,
      field: `tools.others[${i}]`,
    })),
  ];
}

/**
 * Why a setup `from` a template isn't that template as published, or null when it is: a job line or request worded
 * differently, a request left out, a tool with its own signals, a catalogue tool the template doesn't measure
 * (`added`), or one of the template's tools it doesn't measure (`missing`). Naming which of the template's tools are
 * yours and which compete changes nothing a run asks or recognises, so it isn't an edit.
 */
function editedReason(
  category: CategoryRequests,
  file: SetupFile,
  entries: SetupToolEntry[],
  added: string[],
  missing: string[],
): string | null {
  if (file.job !== undefined && file.job !== category.name)
    return `its job line isn't ${category.slug}'s`;
  for (const intent of PROMPT_INTENTS) {
    const text = file.requests?.[intent];
    const published = category.prompts.find((p) => p.intent === intent)?.text;
    if (text === undefined || (text === null && !published)) continue;
    if (text === null)
      return `it leaves out ${category.slug}'s ${intent} request`;
    if (text !== published)
      return `its ${intent} request isn't ${category.slug}'s`;
  }
  if (entries.length > 0)
    return `it gives ${entries.map((e) => e.key).join(', ')} signals of its own`;
  if (added.length > 0)
    return `it measures ${added.join(', ')}, which ${category.slug} doesn't`;
  if (missing.length > 0)
    return `it doesn't measure ${missing.join(', ')}, which ${category.slug} does`;
  return null;
}

function stackChoices(runsIn: string): string {
  return setupEnvironments(runsIn)
    .map((env) => env.slug)
    .join(', ');
}

/** A literal for a POSIX extended regex, which JavaScript's reads the same. */
export const escapeEre = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The watcher's form of a package name: quoted, lowercase, `_` as `-`, as it normalises manifest
 * entries. A prefix (`@clerk/`, `omniauth*`) keeps its closing quote off.
 */
function watchedPackage(name: string): string {
  const prefix = name.endsWith('/') || name.endsWith('*');
  const normalised = name.replace(/\*$/, '').toLowerCase().replace(/_/g, '-');
  return `"${escapeEre(normalised)}${prefix ? '' : '"'}`;
}

/** The early stops of several templates as one: a pick any of them watches for stops the run. Undefined for none. */
function joinedEarlyStop(
  stops: readonly EarlyStopPatterns[],
): EarlyStopPatterns | undefined {
  if (stops.length === 0) return undefined;
  const join = (patterns: (string | undefined)[]) =>
    patterns.filter(Boolean).join('|') || undefined;
  const pathPattern = join(stops.map((stop) => stop.pathPattern));
  return {
    installPattern: join(stops.map((stop) => stop.installPattern)) ?? '',
    codePattern: join(stops.map((stop) => stop.codePattern)) ?? '',
    ...(pathPattern ? { pathPattern } : {}),
  };
}

/**
 * The templates' early stop, if any, with the package and config names of the setup's own tools
 * (`entries`) added, as a managed run derives a job's (`jobCategorySignals`): a tool that yields to
 * another tool in the setup (`listedKeys`: every key it lists, and its category's) can't start it.
 * The schema has already refused a name the watcher can't carry.
 */
export function mergeEarlyStop(
  base: EarlyStopPatterns | undefined,
  entries: readonly Pick<SetupToolEntry, 'key' | 'signals'>[],
  listedKeys: readonly string[],
): EarlyStopPatterns {
  const stopping = entries.filter(
    (tool) => !tool.signals.yieldsTo?.some((key) => listedKeys.includes(key)),
  );
  const unique = (names: string[]) => [...new Set(names)];
  const packages = unique(
    stopping.flatMap((tool) => [
      ...(tool.signals.packages?.npm ?? []),
      ...(tool.signals.packages?.pypi ?? []),
      ...(tool.signals.packages?.gem ?? []),
    ]),
  ).map(watchedPackage);
  const configNames = unique(
    stopping.flatMap((tool) => tool.signals.configNames ?? []),
  ).map(escapeEre);
  const join = (inherited: string | undefined, added: string[]) =>
    [inherited, ...added].filter(Boolean).join('|') || NEVER_PATTERN;
  return {
    installPattern: join(base?.installPattern, packages),
    codePattern: join(base?.codePattern, configNames),
    ...(base?.pathPattern ? { pathPattern: base.pathPattern } : {}),
  };
}

/** The words that name a full entry, as the app's `names_tool` rail reads them: its name, aliases and domains. */
function entryWords(tool: SetupToolEntry): string[] {
  return [
    tool.name,
    ...(tool.signals.aliases ?? []),
    ...(tool.signals.brandDomains ?? []),
    ...(tool.domain ? [tool.domain] : []),
  ];
}

/** Whether `text` holds one of `words` standing as a word (no letter or digit touching either end), without case. */
function namesWord(text: string, words: readonly string[]): boolean {
  return words.some(
    (word) =>
      word.trim() !== '' &&
      new RegExp(
        `(^|[^\\p{L}\\p{N}])${escapeEre(word.trim())}($|[^\\p{L}\\p{N}])`,
        'iu',
      ).test(text),
  );
}
