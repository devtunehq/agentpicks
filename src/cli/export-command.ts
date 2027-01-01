/**
 * ABOUTME: `agentpicks export <job> [<dir>…]`: one job's saved runs as an Agent Picks report (version 0.1), the JSON
 * another tool can check, recompute and compare. It holds the test as it ran (products, requests, starting projects,
 * agents and checks, from the bundles and the job file) and what each run showed. Success checks come from the
 * bundles. What the code uses comes from DevTune's reading of an uploaded run (`export-readings.ts`), and stays
 * unrecorded without one. It holds no rates: a reader works those out from the facts.
 */
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

import { z } from 'zod';

import { lockedStarter, starterLockDigest } from '../assets/locked-starter';
import { starterArchive } from '../assets/starter-archive';
import { BUNDLE_PATHS, type BundleCheck } from '../bundle/schema';
import {
  CHECKED_WORK,
  CREATED_WORK_WORDS,
  unreadWork,
} from '../catalogue/created-work';
import { findEnvironment, requestRunsIn } from '../catalogue/environments';
import { REQUEST_INTENTS } from '../catalogue/prompt-intents';
import { checksCreatedWork, startsEmpty } from '../catalogue/success-checks';
import { packEntries } from '../locks/locked-files';
import { parseEarlyStop } from '../run/sandbox-run';
import {
  successCheckDefinition,
  type SuccessCheckDefinition,
} from '../run/success-check-definition';
import { workingCallMet } from '../run/test-keys';
import { canonical, runDigest } from '../setup/digest';
import { findSetup, formatProblem, readSetupFile } from '../setup/files';
import type { ResolvedSetup } from '../setup/resolve';
import type { SetupFile } from '../setup/schema';
import { fillFromTemplate } from '../setup/template';
import { bundleSetupSchema } from './bundle';
import {
  devtuneConfigured,
  devtuneLogin,
  devtuneTarget,
} from './devtune-login';
import { BundleError, UsageError } from './errors';
import {
  byId,
  favouredProducts,
  parseExportArgs,
  reportPublisher,
  repositoryInUse,
  testedVersions,
} from './export-options';
import { pickedOutside, testProducts, type Product } from './export-products';
import {
  fetchReadings,
  readRun,
  type ReadRun,
  type RunReading,
} from './export-readings';
import { RUNNER } from './help';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { CUSTOMER_REPOSITORY_ENVIRONMENT } from './repository';
import { agentSlug, SELF_RUN_AGENTS } from './self-run-agents';
import { jsonText } from './terminal-text';
import { findBundles, readBundle, readJson, type BundleOnDisk } from './upload';

const REPORT_VERSION = '0.1';
const VENDOR = 'devtune.ai';
const WORKING_CALL = `${VENDOR}/working-call`;

type FactValue = 'yes' | 'no' | 'unknown';

/** Runs `agentpicks export`: the report on standard output, and what it leaves out on standard error. */
export async function exportCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  const args = parseExportArgs(argv, ctx);
  const file = readSetupFile(findSetup(args.job, ctx.cwd));
  if (!file.setup || !file.content)
    throw new UsageError(
      file.problems
        .map((problem) => formatProblem(file.path, problem, ctx.cwd))
        .join('\n'),
    );
  const { setup } = file;
  const { bundles, others, unreadable } = jobBundles(
    args.dirs,
    setup.name,
    ctx,
  );
  if (bundles.length === 0)
    throw new BundleError(
      `${args.dirs.join(', ')} holds no run of ${setup.name}. Run ${agentpicksInvocation(ctx.io.env)} run ${setup.name} first, or pass the directory its runs are in.`,
    );
  for (const bundle of bundles) checkSameTools(bundle, setup);

  const { file: job } = fillFromTemplate(file.content);
  const { products, left } = testProducts(job.tools ?? {});
  const own = job.tools?.own === undefined ? null : products[0]!;
  const publisher = reportPublisher(args, own);
  const inUse = repositoryInUse(args.inUse, bundles, products, ctx);
  const favours = favouredProducts(args.favours, bundles, products);
  const versions = testedVersions(args.tested, own);
  const starts = new Map(
    bundles.map((bundle) => {
      const start = testStart(bundle, products, inUse, args.repoUrl);
      return [start.id, start];
    }),
  );
  const definitions = checkDefinitions(bundles, setup, file.content);
  const readings = await devtuneReadings(bundles, ctx);
  const extra = pickedOutside(readings, products);

  const useRequests = byId(
    bundles
      .filter(({ manifest }) => manifest.request.intent === 'use')
      .map(testRequestId),
  );
  // Only a checked Integrate run gets the job's keys.
  const keyed = byId(
    bundles
      .filter(
        ({ manifest }) => manifest.request.intent === 'use' && manifest.check,
      )
      .map(testRequestId),
  );
  const credentials = keyNames(setup).sort();
  const test = {
    format: 'agent-picks/test',
    version: REPORT_VERSION,
    id: `${publisher.domain}/${setup.name}`,
    profile: 'coding-agents',
    products,
    requests: unique(bundles, testRequestId, (id, { manifest }) => ({
      id,
      text: manifest.request.prompt,
      ...(manifest.request.intent === 'use' && own ? { names: [own.key] } : {}),
    })),
    starts: byId([...starts.keys()]).map((id) => starts.get(id)!),
    agents: unique(bundles, testAgentId, (id, { manifest: { agent } }) => ({
      id,
      name:
        SELF_RUN_AGENTS.find(({ kind }) => kind === agent.kind)?.name ??
        agent.kind,
      version: agent.version,
      // `default` is the agent's own choice of model, so the test asked for none.
      ...(agent.model === 'default' ? {} : { model: agent.model }),
    })),
    ...testScenarios(bundles, byId([...starts.keys()])),
    access: {
      network: 'open',
      ...(favours ? { favours } : {}),
      ...(keyed.length > 0 && credentials.length > 0
        ? {
            scoped: [
              {
                requests: keyed,
                credentials,
                ...(own ? { favours: [own.key] } : {}),
              },
            ],
          }
        : {}),
    },
    repetitions: { planned: plannedRuns(bundles, setup) },
    ...testChecks(definitions, useRequests, setup, own),
    ...(useRequests.length > 0 && setup.check.values
      ? { [`${VENDOR}/run-values`]: Object.keys(setup.check.values).sort() }
      : {}),
  };

  const runs = bundles.map((bundle) =>
    reportRun(bundle, {
      products,
      own,
      start: starts.get(testStartId(bundle))!,
      reading: readings.get(bundle.manifest.runId) ?? null,
      known: new Set([...products, ...extra].map(({ key }) => key)),
    }),
  );
  const classifiers = byId(
    [...readings.values()].map((reading) => reading.classifier_version),
  );
  const facts = runs.flatMap((run) => run.facts);
  const report = {
    format: 'agent-picks/report',
    version: REPORT_VERSION,
    id: `${publisher.domain}/reports/${setup.name}-${digest(bundles.map(({ manifest }) => manifest.runId).join()).slice(0, 8)}`,
    publisher,
    test,
    deviations: runDeviations(bundles, setup),
    ...(extra.length ? { products: extra } : {}),
    ...(versions.length ? { versions } : {}),
    scorer: classifiers.length
      ? { name: `${VENDOR}/classifier`, version: classifiers.join(', ') }
      : { name: `${VENDOR}/agentpicks`, version: RUNNER.version },
    repetitions: runs.map((run) => run.repetition),
    facts: facts.map((fact, i) => ({ id: `f${i + 1}`, ...fact })),
    evidence: runs.flatMap((run) => run.evidence),
    results: [],
  };
  ctx.out(jsonText(report, ctx.io.env));

  const read = `${readings.size} of ${bundles.length}`;
  ctx.err(
    `${bundles.length} ${bundles.length === 1 ? 'run' : 'runs'} of ${setup.name}, published as ${publisher.name} (${publisher.domain}). Funding: ${publisher.funding} Conflicts: ${publisher.conflicts}`,
  );
  // A bundle shows what its run looked for, not what the job file called it, so a renamed tool can't be caught.
  ctx.err(
    `Products, named as the job file names them now: ${products.map(({ name, id }) => `${name} (${id})`).join(', ')}.`,
  );
  if (readings.size < bundles.length)
    ctx.err(
      `DevTune's reading is in the report for ${read} runs. What the others' code uses is left unknown. ${readingHint(ctx)}`,
    );
  if (
    !favours &&
    bundles.some(({ manifest }) => manifest.request.intent !== 'use')
  )
    ctx.err(
      `Open choices read as unknown: the report doesn't say whether the repository's instruction files tell the agent to use a product. Pass --favours none, or --favours with those products.`,
    );
  if (own && !versions.length)
    ctx.err(
      `The report doesn't say which version of ${own.name} or its docs was tested, so runs from before and after a change could be mixed. Pass --tested documentation=<version> to keep them apart.`,
    );
  if (left.length)
    ctx.err(
      `Left out, with no vendor domain to identify them by: ${left.join(', ')}. To include one, write it in the job file with its domain.`,
    );
  if (others)
    ctx.err(
      `Skipped ${others} ${others === 1 ? 'bundle' : 'bundles'} there that no run of ${setup.name} wrote.`,
    );
  for (const dir of unreadable)
    ctx.err(`Skipped ${dir}: its manifest.json can't be read.`);
  const missing = missingRuns(bundles, setup);
  if (missing)
    ctx.err(
      `${missing} ${missing === 1 ? 'run' : 'runs'} the job file plans ${missing === 1 ? 'has' : 'have'} no bundle here, and the report says so. A run that failed wrote none.`,
    );
  return 0;
}

/**
 * The job's bundles in `dirs`, each run once, with how many bundles belong to other jobs and which can't be read. Only
 * the job's own bundles are read whole, so another job's damaged one doesn't stop the export.
 */
function jobBundles(dirs: string[], job: string, ctx: CliContext) {
  const bundles = new Map<string, BundleOnDisk>();
  const unreadable: string[] = [];
  let others = 0;
  const found = dirs.flatMap((dir) =>
    findBundles(resolve(ctx.cwd, dir), ctx.io.env).map((each) => resolve(each)),
  );
  for (const dir of new Set(found)) {
    const name = bundleJob(dir);
    if (name === undefined) unreadable.push(dir);
    else if (name !== job) others++;
    else {
      const bundle = readBundle(dir);
      bundles.set(bundle.manifest.runId, bundle);
    }
  }
  return {
    bundles: [...bundles.values()].sort((a, b) =>
      a.manifest.runId.localeCompare(b.manifest.runId),
    ),
    others,
    unreadable,
  };
}

/** The job a bundle's run came from; null when it came from none, undefined when its manifest can't be read. */
function bundleJob(dir: string): string | null | undefined {
  try {
    const manifest = z
      .object({ setup: bundleSetupSchema.optional().catch(undefined) })
      .parse(readJson(dir, BUNDLE_PATHS.manifest));
    return manifest.setup?.name ?? null;
  } catch {
    return undefined;
  }
}

/**
 * Refuses a run whose job had other tools than the file has now: the report would say the run looked for a product it
 * didn't. The bundle holds the patterns the run watched for, built from the job's tools in order, and the catalogue
 * tools it had no patterns for.
 */
function checkSameTools(bundle: BundleOnDisk, setup: ResolvedSetup) {
  const watched = ({ earlyStop, unrecognised }: Partial<ResolvedSetup>) =>
    canonical([earlyStop, [...(unrecognised ?? [])].sort()]);
  if (
    watched({
      earlyStop: bundle.earlyStop,
      unrecognised: bundle.setup?.unrecognised,
    }) !== watched(setup)
  )
    throw new BundleError(
      `The job file's tools aren't the ones ${bundle.dir} looked for. Restore the job file that run used, or leave the run out. If the file hasn't changed, agentpicks has changed since ${bundle.manifest.runner.version}, which ran it: run the job again.`,
    );
}

/** Whether a `run` command of the whole job wrote the bundle, which then says how many runs it planned. */
const ofWholeJob = ({ manifest }: BundleOnDisk) => manifest.test?.full === true;

/** The runs planned for each scenario: the job file's, or a whole job's command's when it asked for more. */
const plannedRuns = (bundles: BundleOnDisk[], setup: ResolvedSetup) =>
  Math.max(
    setup.runs ?? 1,
    ...bundles.filter(ofWholeJob).map(({ manifest }) => manifest.test!.runs),
  );

/**
 * How many of the runs planned have no bundle here. With a whole job's command among them, each command is held to the
 * runs it planned itself. Otherwise the job file plans them: each request, agent and starting project is counted as the
 * report lists it, so a second commit, agent version or wording needs its own runs, and one with no run at all is
 * missing whole.
 */
function missingRuns(bundles: BundleOnDisk[], setup: ResolvedSetup): number {
  const byCommand = bundles.some(ofWholeJob);
  const planned = setup.runs ?? 1;
  const groups = new Map<string, { planned: number; ran: number }>();
  for (const bundle of bundles) {
    const { test } = bundle.manifest;
    const own = byCommand && test;
    const key = own
      ? own.id
      : `${testRequestId(bundle)} ${testAgentId(bundle)} ${testStartId(bundle)}`;
    const group = groups.get(key) ?? {
      planned: own ? own.scenarios * own.runs : planned,
      ran: 0,
    };
    groups.set(key, { ...group, ran: group.ran + 1 });
  }
  return [...groups.values()].reduce(
    (total, group) => total + Math.max(0, group.planned - group.ran),
    byCommand ? 0 : neverRan(bundles, setup) * planned,
  );
}

/** How many scenarios the job file plans have no run at all. */
function neverRan(bundles: BundleOnDisk[], setup: ResolvedSetup): number {
  const ran = new Set(
    bundles.map(
      (bundle) =>
        `${bundle.manifest.request.intent} ${agentSlug(bundle.manifest.agent.kind)} ${testStartId(bundle)}`,
    ),
  );
  const intents = REQUEST_INTENTS.filter((intent) =>
    bundles.some(({ manifest }) => manifest.request.intent === intent),
  );
  const agents = byId([
    ...(setup.agents ?? []),
    ...bundles.map(({ manifest }) => agentSlug(manifest.agent.kind)),
  ]);
  const starts = byId([
    ...(setup.stacks ?? []).map(({ slug }) => slug),
    ...bundles.map(testStartId),
  ]);
  return intents
    .flatMap((intent) =>
      agents.flatMap((agent) =>
        starts
          .filter((start) => requestRunsIn(intent, start, setup.toolKeys))
          .map((start) => `${intent} ${agent} ${start}`),
      ),
    )
    .filter((each) => !ran.has(each)).length;
}

function runDeviations(bundles: BundleOnDisk[], setup: ResolvedSetup) {
  const missing = missingRuns(bundles, setup);
  const stopped = bundles.filter(
    ({ contents }) =>
      parseEarlyStop(contents.get('earlystop.json')?.toString('utf8'))?.killed,
  ).length;
  return [
    ...(missing
      ? [
          {
            about: 'repetitions',
            reason: `${missing} ${missing === 1 ? 'run' : 'runs'} the job file plans ${missing === 1 ? 'is' : 'are'} not listed: no saved bundle was given for ${missing === 1 ? 'it' : 'them'}. A run that fails saves none.`,
          },
        ]
      : []),
    ...(stopped
      ? [
          {
            about: 'agents',
            reason: `The runner stopped the agent in ${stopped} of ${bundles.length} runs soon after a product was in place, so those runs show the project at that moment.`,
          },
        ]
      : []),
  ];
}

function testStartId({ manifest }: BundleOnDisk): string {
  return (
    manifest.stack?.slug ??
    `repository-${manifest.repository!.commit.slice(0, 8)}`
  );
}

function testStart(
  bundle: BundleOnDisk,
  products: Product[],
  inUse: string[],
  repoUrl: string | null,
) {
  const id = testStartId(bundle);
  const { stack, repository } = bundle.manifest;
  if (!stack)
    return {
      id,
      git: { ...(repoUrl ? { url: repoUrl } : {}), commit: repository!.commit },
      in_use: inUse,
    };
  const environment = findEnvironment(stack.slug);
  if (!environment || starterLockDigest(stack.starter) !== stack.lockDigest)
    throw new BundleError(
      `${bundle.dir} started from a version of ${stack.slug} that agentpicks ${RUNNER.version} doesn't hold. Run the job again, or leave the run out.`,
    );
  const existing = environment.existingToolKeys ?? [];
  const archive = starterArchive(environment);
  const { locks } = lockedStarter(environment.starter);
  return {
    id,
    ...(archive
      ? { archive: { sha256: digest(archive) } }
      : { empty: true as const }),
    in_use: products
      .map(({ key }) => key)
      .filter((key) => existing.includes(key))
      .sort(),
    // A starter's lock kept outside its files, which the archive doesn't hold.
    ...(locks.length
      ? { [`${VENDOR}/dependency-lock`]: digest(packEntries(locks)) }
      : {}),
  };
}

function testRequestId({ manifest: { request } }: BundleOnDisk): string {
  return `${request.intent}-${digest(request.prompt).slice(0, 8)}`;
}

/**
 * Which wording of a request each starting project gets, when they differ: a starting project can put its own sentence
 * before the request. One with no runs of a request is planned the wording its own sentence gives.
 */
function testScenarios(bundles: BundleOnDisk[], starts: string[]) {
  const sentence = (start: string) => findEnvironment(start)?.promptPrefix;
  const asked = new Map<string, { intent: string; starts: Set<string> }>();
  for (const bundle of bundles) {
    const request = testRequestId(bundle);
    const { intent } = bundle.manifest.request;
    const held = asked.get(request) ?? { intent, starts: new Set() };
    held.starts.add(testStartId(bundle));
    asked.set(request, held);
  }
  const ran = new Set(
    [...asked.values()].flatMap(({ intent, starts: at }) =>
      [...at].map((start) => `${intent} ${start}`),
    ),
  );
  const scenarios = byId([...asked.keys()]).map((request) => {
    const { intent, starts: at } = asked.get(request)!;
    const sentences = new Set([...at].map(sentence));
    return {
      requests: [request],
      starts: starts.filter(
        (start) =>
          at.has(start) ||
          (!ran.has(`${intent} ${start}`) && sentences.has(sentence(start))),
      ),
    };
  });
  return scenarios.every((scenario) => scenario.starts.length === starts.length)
    ? {}
    : { scenarios };
}

const keyNames = (setup: ResolvedSetup) => [
  ...setup.keys.map((key) => key.name),
  ...setup.storedKeys,
];

function testAgentId({ manifest: { agent } }: BundleOnDisk): string {
  return [agentSlug(agent.kind), agent.version, agent.model]
    .join('-')
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+$/, '');
}

/**
 * The check each starting project's `use` runs ran, by start id. The bundles hold only its digest, so one that doesn't
 * match the job file's check today is refused rather than described by a check it didn't run.
 */
function checkDefinitions(
  bundles: BundleOnDisk[],
  setup: ResolvedSetup,
  content: SetupFile,
): Map<string, SuccessCheckDefinition> {
  const definitions = new Map<string, SuccessCheckDefinition>();
  for (const bundle of bundles) {
    const { check, stack } = bundle.manifest;
    if (!check) continue;
    // This run checked nothing: its agentpicks had no check for an app that starts empty.
    if (check.status === 'not_configured' && check.commandDigest === null)
      if (startsEmpty(findEnvironment(stack?.slug ?? ''))) continue;
    const definition = successCheckDefinition(
      stack?.slug ?? CUSTOMER_REPOSITORY_ENVIRONMENT.slug,
      setup.check,
      {
        keys: keyNames(setup),
        workingCall: setup.workingCall,
        values: setup.check.values,
      },
    );
    const same = definition
      ? definition.commandDigest === check.commandDigest &&
        (definition.steps.length > 0 ? definition.timeLimitSec : null) ===
          check.timeLimitSec &&
        (definition.custom?.timeLimitSec ?? null) === check.customTimeLimitSec
      : check.status === 'not_configured';
    if (!same)
      throw new BundleError(
        `The check in the job file isn't the one ${bundle.dir} ran. Restore the job file that run used, or leave the run out. If the file hasn't changed, agentpicks has changed since ${bundle.manifest.runner.version}, which ran it: run the job again.`,
      );
    if (!definition) continue;
    // The files a command uses aren't in the check's digest, so they are listed only when the bundle's record of the
    // whole job file vouches for them.
    const { files, ...unvouched } = definition;
    definitions.set(
      testStartId(bundle),
      files && bundle.setup?.asked === runDigest(content, 'use')
        ? definition
        : unvouched,
    );
  }
  return definitions;
}

/** The checks as a report lists them, each with the starting projects it ran on. */
function testChecks(
  definitions: ReadonlyMap<string, SuccessCheckDefinition>,
  requests: string[],
  setup: ResolvedSetup,
  own: Product | null,
) {
  const listed = setup.check.files ?? [];
  const call = own && setup.workingCall;
  const checks = new Map<string, { starts: string[]; check: object }>();
  const add = (id: string, start: string, check: object) => {
    const held = checks.get(id) ?? { starts: [], check };
    held.starts.push(start);
    checks.set(id, held);
  };
  for (const [start, definition] of definitions) {
    const { steps, dependsOn, custom, files, timeLimitSec } = definition;
    if (steps.length > 0) {
      const run = steps.map((step) => step.command).join(' && ');
      add(`project-${digest(run).slice(0, 8)}`, start, {
        type: 'project',
        run,
        ...(checksCreatedWork(steps)
          ? { [`${VENDOR}/checks`]: CREATED_WORK_WORDS }
          : {}),
        timeout_seconds: timeLimitSec,
        // The run's own check also watches single fields, which `files` can't name.
        [`${VENDOR}/watches`]: dependsOn
          .filter(({ path }) => !listed.includes(path))
          .map(({ path, key }) => (key ? `${path}#${key}` : path)),
      });
    }
    if (custom)
      add('command', start, {
        type: 'project',
        run: custom.command,
        timeout_seconds: custom.timeLimitSec,
        // The command tests the feature the agent is asked for, so it may fail before the agent starts.
        before: 'any',
        ...(files?.length ? { files } : {}),
      });
    if (call)
      add('working-call', start, {
        type: 'operation',
        operation: call.label,
        // A call counted only during the check is made by the code the agent left.
        ...(call.counts === 'check'
          ? {
              ...(custom ? { run: custom.command } : {}),
              timeout_seconds: custom?.timeLimitSec ?? timeLimitSec,
            }
          : { by: 'agent' }),
        products: [own.key],
        [WORKING_CALL]: call,
      });
  }
  return checks.size === 0
    ? {}
    : {
        checks: byId([...checks.keys()]).map((id) => {
          const { starts, check } = checks.get(id)!;
          return { id, ...check, requests, starts: byId(starts) };
        }),
      };
}

/** Why a check that ran says neither yes nor no, in the report's words. */
const CHECK_REASONS: Partial<Record<BundleCheck['status'], string>> = {
  failed: 'failed',
  timed_out: 'timed_out',
  baseline_failed: 'baseline_failed',
  check_edited: 'check_edited',
  needs_key: 'prerequisite_missing',
};

function checkFact(check: BundleCheck): { value: FactValue; reason?: string } {
  if (check.status === 'passed')
    return {
      value: 'yes',
      ...(check.checked
        ? { [`${VENDOR}/checked`]: CHECKED_WORK[check.checked] }
        : {}),
      ...(check.notes ? { [`${VENDOR}/check-notes`]: check.notes } : {}),
    };
  const why = check.status === 'failed' ? check.reason : unreadWork(check);
  return {
    value: ['failed', 'timed_out'].includes(check.status) ? 'no' : 'unknown',
    reason: CHECK_REASONS[check.status] ?? 'not_run',
    ...(why ? { [`${VENDOR}/check-reason`]: why } : {}),
  };
}

/**
 * Who made the working call, as the report's own fact. One counted during the whole run is the agent's only when a call
 * from the agent's part of the run met it: the check makes calls too.
 */
function workingCallFact(
  liveCalls: BundleOnDisk['manifest']['liveCalls'] = [],
  status: BundleCheck['status'],
  call: NonNullable<BundleCheck['workingCall']>,
): { fact: string; value: FactValue; reason?: string } {
  const byApp = call.counts === 'check';
  const fact = byApp ? 'operation_verified' : 'agent_operation';
  // The agent changed the check, so a call from it no longer shows what the app does.
  if (byApp && status === 'check_edited')
    return { fact, value: 'unknown', reason: status };
  const met =
    byApp || call.met === null
      ? call.met
      : workingCallMet(liveCalls, call, ['agent']);
  if (met) return { fact, value: 'yes' };
  if (met === false) return { fact, value: 'no', reason: 'failed' };
  const unkeyed =
    call.unmeasured === 'key_not_set' ||
    call.unmeasured === 'working_call_host_unkeyed';
  return {
    fact,
    value: 'unknown',
    reason: unkeyed ? 'prerequisite_missing' : 'not_run',
  };
}

function reportRun(
  bundle: BundleOnDisk,
  run: {
    products: Product[];
    own: Product | null;
    start: { id: string; in_use: string[] };
    reading: RunReading | null;
    /** The product keys the report defines; a reading's other tool has no identity to state a fact about. */
    known: ReadonlySet<string>;
  },
) {
  const { manifest, contents } = bundle;
  const { check, runId } = manifest;
  // The same id whoever publishes the run, so a copy in another report is known to be one.
  const repetition = `${VENDOR}/runs/${runId}`;
  const keys = run.products.map(({ key }) => key);
  const read: ReadRun = run.reading
    ? readRun(
        run.reading,
        keys,
        run.start.in_use,
        contents.get('diff.patch')?.toString('utf8') ?? '',
      )
    : { endedOn: 'unknown', facts: [] };
  const known = read.facts.filter(({ product }) => run.known.has(product));
  const patch = manifest.artifacts.find(({ name }) => name === 'diff.patch');
  const evidence =
    patch && known.length > 0
      ? [
          {
            id: `${runId}/diff.patch`,
            kind: 'code_change',
            access: 'withheld',
            sha256: patch.sha256,
          },
        ]
      : [];
  const cited = evidence.length
    ? { evidence: evidence.map(({ id }) => id) }
    : {};
  const call = check?.workingCall;
  const credited = run.reading?.tool_key;
  return {
    repetition: {
      id: repetition,
      request: testRequestId(bundle),
      start: run.start.id,
      agent: testAgentId(bundle),
      status: 'completed',
      attempts: [{ id: runId, status: 'completed', counted: true }],
      measured_at: manifest.startedAt,
      ended_on:
        read.endedOn === 'product' && !(credited && run.known.has(credited))
          ? 'unidentified'
          : read.endedOn,
      [`${VENDOR}/agentpicks`]: manifest.runner.version,
    },
    evidence,
    facts: [
      ...known.map(({ product, fact, value }) => ({
        repetition,
        product,
        fact: fact as string,
        value: value as FactValue,
        ...(fact === 'committed' ? {} : cited),
      })),
      ...(check && (check.status !== 'not_configured' || unreadWork(check))
        ? keys.map((product) => ({
            repetition,
            product,
            fact: 'check_passed',
            ...checkFact(check),
          }))
        : []),
      ...(call && run.own
        ? [
            {
              repetition,
              product: run.own.key,
              ...workingCallFact(manifest.liveCalls, check.status, call),
            },
            {
              repetition,
              product: run.own.key,
              fact: WORKING_CALL,
              value: (call.met === null
                ? 'unknown'
                : call.met
                  ? 'yes'
                  : 'no') as FactValue,
              ...(call.unmeasured ? { reason: call.unmeasured } : {}),
            },
          ]
        : []),
    ],
  };
}

/** Whether a project API key is set: a saved sign-in can't read a run's detail. */
const readsRuns = (io: CliContext['io']) =>
  devtuneConfigured(io) && !('session' in devtuneLogin(io));

async function devtuneReadings(
  bundles: BundleOnDisk[],
  { io }: CliContext,
): Promise<ReadonlyMap<string, RunReading>> {
  if (!readsRuns(io)) return new Map();
  return fetchReadings(
    bundles.map(({ manifest }) => manifest.runId),
    await devtuneTarget(io),
  );
}

function readingHint({ io }: CliContext): string {
  return readsRuns(io)
    ? `Upload them with ${agentpicksInvocation(io.env)} upload, wait for DevTune to read them, and export again.`
    : 'Upload the runs, set DEVTUNE_API_KEY to a project API key, and export again.';
}

/** One entry per distinct id among the bundles, in id order. */
function unique<Entry>(
  bundles: BundleOnDisk[],
  idOf: (bundle: BundleOnDisk) => string,
  entry: (id: string, bundle: BundleOnDisk) => Entry,
): Entry[] {
  const first = new Map<string, BundleOnDisk>();
  for (const bundle of bundles)
    if (!first.has(idOf(bundle))) first.set(idOf(bundle), bundle);
  return byId([...first.keys()]).map((id) => entry(id, first.get(id)!));
}

function digest(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex');
}
