/**
 * ABOUTME: `agentpicks export`: the report it writes from saved runs, what DevTune's readings may and may not claim in
 * it, and the runs it refuses rather than describe wrongly.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import { starterLockDigest } from '../assets/locked-starter';
import { starterArchive } from '../assets/starter-archive';
import type { BundleCheck } from '../bundle/schema';
import { CREATED_WORK_REASONS } from '../catalogue/created-work';
import { findEnvironment } from '../catalogue/environments';
import { successCheckDefinition } from '../run/success-check-definition';
import { workingCall, type WorkingCallEntry } from '../run/test-keys';
import { readSetupFile } from '../setup/files';
import { pickedOutside, testProducts } from './export-products';
import { readRun, type RunReading } from './export-readings';
import { stubFetch, TARGET, UPLOADS } from './fake-devtune';
import { fakeHost } from './fake-host';
import { main } from './main';
import {
  createCliContext,
  DEVTUNE_ENV,
  gitRepoFixture,
  writeTestBundle,
} from './test-utils/cli-harness';

const RUN = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;
const COMMIT = '7591d2fedc55ece4e325bd83c643208c142946da';
const JOB = (extra = '') => `job: Take card payments
requests:
  add: Take card payments in this app.
  use: Take card payments in this app with Acme.
check:
  command: node -e "require('@acme/node')"
  timeout: 60
tools:
  own:
    key: acme
    name: Acme
    domain: acme.example
    signals:
      packages:
        npm: ['@acme/node']
  competitors:
    - key: rival
      name: Rival
      domain: rival.example
      signals:
        packages:
          npm: [rival]
    - supabase
runs: 1
${extra}`;
const patch = (file: string, line: string) =>
  `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1 +1,2 @@\n+${line}\n`;
const CODE = patch('app/pay.ts', "import Acme from '@acme/node';");

const repo = gitRepoFixture('agentpicks-export-');
let out = '';
beforeEach(() => {
  out = repo.path('agentpicks-runs');
  repo.write('agentpicks/pay.yaml', JOB());
});

const check = (
  slug: string,
  over: Partial<BundleCheck> = {},
  keys: string[] = [],
  call?: WorkingCallEntry,
): BundleCheck => {
  const definition = successCheckDefinition(
    slug,
    {
      default: true,
      command: `node -e "require('@acme/node')"`,
      timeout: 60,
    },
    { keys, workingCall: call ? workingCall(call) : null },
  );
  if (!definition) throw new Error('the job has a check');
  return {
    source: definition.steps.length ? 'both' : 'custom',
    commandDigest: definition.commandDigest,
    version: definition.version,
    timeLimitSec: definition.steps.length ? definition.timeLimitSec : null,
    baselineStatus: definition.steps.length ? 'passed' : null,
    customStatus: 'passed',
    customBaselineStatus: 'failed',
    customTimeLimitSec: 60,
    status: 'passed',
    exitCode: 0,
    durationMs: 100,
    failureKind: null,
    ...over,
  };
};

/** What the job file as it is now has a run record of its tools. */
const tested = () => {
  const { earlyStop, unrecognised } = readSetupFile(
    repo.path('agentpicks/pay.yaml'),
  ).setup!;
  return { earlyStop, unrecognised };
};

const run = (
  runId: string,
  options: Parameters<typeof writeTestBundle>[3] = {},
  diff = CODE,
) =>
  writeTestBundle(
    out,
    runId,
    { 'meta.json': '{"exitCode":0}', 'diff.patch': diff },
    {
      setup: {
        name: 'pay',
        from: null,
        id: null,
        job: 'Take card payments',
        unrecognised: tested().unrecognised,
      },
      earlyStop: tested().earlyStop,
      ...(options.stack
        ? {
            lockDigest: starterLockDigest(
              findEnvironment(options.stack)!.starter,
            ),
          }
        : {}),
      ...options,
    },
  );

const cli = async (argv: string[], env: Record<string, string> = {}) => {
  const ctx = createCliContext({ io: fakeHost({ env }), cwd: repo.dir() });
  const code = await main(['export', 'pay', ...argv], ctx);
  const errors = ctx.errors.join('\n');
  return {
    code,
    errors,
    report: code === 0 ? JSON.parse(ctx.lines[0]!) : null,
  };
};

const reading = (over: Partial<RunReading> = {}): RunReading => ({
  outcome: 'installed',
  tool_key: 'acme',
  tool_display_name: 'Acme',
  tool_brand_domain: 'acme.example',
  classifier_version: 'agent-picks-classifier/18',
  decided_by: 'package',
  tool_packages: ['npm:@acme/node'],
  overlapping_tools: [],
  diff_truncated: false,
  useReading: 'own_tool',
  ...over,
});

/** The facts about one run as `product fact value`. */
const claims = (
  given: Partial<RunReading>,
  { inUse = [] as string[], diff = CODE } = {},
) => {
  const read = readRun(reading(given), ['acme', 'rival'], inUse, diff);
  return [
    read.endedOn,
    ...read.facts.map((f) => `${f.product} ${f.fact} ${f.value}`),
  ];
};

describe('the report', () => {
  it('lists each starting project with its own check and what it already used', async () => {
    await run(RUN(1), {
      stack: 'nextjs-supabase',
      use: check('nextjs-supabase'),
    });
    await run(RUN(2), { stack: 'express', use: check('express') });
    const { report } = await cli([]);
    expect([report.format, report.test.format]).toEqual([
      'agent-picks/report',
      'agent-picks/test',
    ]);
    const starts = Object.fromEntries(
      report.test.starts.map((start: { id: string }) => [start.id, start]),
    );
    expect(starts['nextjs-supabase'].in_use).toEqual(['supabase']);
    expect(starts.express.in_use).toEqual([]);
    expect(starts.express.archive.sha256).toMatch(/^[0-9a-f]{64}$/);
    const covered = report.test.checks.map(
      (listed: { id: string; starts: string[] }) => listed.starts,
    );
    expect(covered).toContainEqual(['express', 'nextjs-supabase']);
    expect(covered).toContainEqual(['express']);
    // The catalogue holds two Supabase tools, so its domain alone names neither.
    expect(report.test.products[2].id).toBe('supabase.com/supabase');
  });

  it("gives the job's keys only to the requests whose runs had them", async () => {
    repo.write(
      'agentpicks/pay.yaml',
      JOB().replace(
        '  timeout: 60\n',
        '  timeout: 60\n  keys: [{ name: ACME_KEY, hosts: [api.acme.com] }]\n',
      ),
    );
    await run(RUN(1), { stack: 'express', prompt: 'Take payments.' });
    await run(RUN(2), {
      stack: 'express',
      prompt: 'Take payments with Acme.',
      use: check('express', {}, ['ACME_KEY']),
    });
    const { report } = await cli([]);
    const use = report.test.requests.find((r: { names?: string[] }) => r.names);
    expect(report.test.access).toEqual({
      network: 'open',
      favours: [],
      scoped: [
        {
          requests: [use.id],
          credentials: ['ACME_KEY'],
          favours: ['acme'],
        },
      ],
    });
  });

  it.each([
    // Only the agent's own call shows the agent made one. The check's shows the code it left does.
    ['run', 'agent_operation', ['yes', 'no', 'unknown', 'no']],
    ['check', 'operation_verified', ['yes', 'yes', 'unknown', 'unknown']],
  ] as const)(
    'says who made a working call counted during the %s',
    async (counts, fact, values) => {
      repo.write(
        'agentpicks/pay.yaml',
        JOB().replace(
          '  timeout: 60\n',
          `  timeout: 60\n  keys: [{ name: ACME_KEY, hosts: [api.acme.com] }]\n  working_call: { label: A payment is taken, host: api.acme.com, counts: ${counts} }\n`,
        ),
      );
      const call = {
        label: 'A payment is taken',
        host: 'api.acme.com',
        counts,
      };
      const graded = (met: boolean | null) =>
        check(
          'express',
          {
            workingCall: {
              ...workingCall(call),
              met,
              unmeasured: met === null ? 'key_not_set' : null,
              unsetKeys: met === null ? ['ACME_KEY'] : [],
            },
          },
          ['ACME_KEY'],
          call,
        );
      const made = (...phases: ('agent' | 'check')[]) =>
        phases.map((phase) => ({
          phase,
          method: 'POST',
          host: 'api.acme.com',
          path: '/payments',
          status: 200,
          relayError: null,
          keyAdded: true,
          at: '2026-11-11T12:00:00Z',
        }));
      const use = { stack: 'express', prompt: 'Take payments with Acme.' };
      await run(RUN(1), {
        ...use,
        use: graded(true),
        liveCalls: made('agent', 'check'),
      });
      await run(RUN(2), {
        ...use,
        use: graded(true),
        liveCalls: made('check'),
      });
      await run(RUN(3), { ...use, use: graded(null) });
      await run(RUN(4), {
        ...use,
        use: { ...graded(true), status: 'check_edited' },
        liveCalls: made('check'),
      });
      const { report } = await cli([]);
      const facts = (name: string) =>
        report.facts
          .filter((each: { fact: string }) => each.fact === name)
          .map(({ value }: { value: string }) => value);
      expect(facts(fact)).toEqual(values);
      expect(facts('devtune.ai/working-call')).toEqual([
        'yes',
        'yes',
        'unknown',
        'yes',
      ]);
      expect(
        report.test.checks.find(
          ({ id }: { id: string }) => id === 'working-call',
        ).by,
      ).toBe(counts === 'run' ? 'agent' : undefined);
    },
  );

  it('claims a repository recommends no product only when told so', async () => {
    await run(RUN(1), { commit: COMMIT });
    const favours = async (...argv: string[]) =>
      (await cli(['--in-use', 'none', ...argv])).report.test.access.favours;
    expect(await favours()).toBeUndefined();
    expect(await favours('--favours', 'none')).toEqual([]);
    expect(await favours('--favours', 'rival')).toEqual(['rival']);
  });

  it('says which version of your own tool the runs met', async () => {
    await run(RUN(1), { stack: 'express' });
    const { report } = await cli(['--tested', 'documentation=2026-12-15']);
    expect(report.versions).toEqual([
      { product: 'acme', of: 'documentation', version: '2026-12-15' },
    ]);
    expect((await cli(['--tested', 'docs=2'])).code).toBe(1);
  });

  it('keeps a request worded for one starting project to that project', async () => {
    await run(RUN(1), { stack: 'express', prompt: 'Take payments.' });
    await run(RUN(2), {
      stack: 'empty',
      prompt: 'This folder is empty. Take payments.',
    });
    await run(RUN(3), {
      stack: 'express',
      prompt: 'Take payments with Acme.',
      use: 'unchecked',
    });
    await run(RUN(4), { stack: 'rails', prompt: 'Take payments.' });
    const { report } = await cli([]);
    const planned = Object.fromEntries(
      report.test.requests.map(({ id, text }: { id: string; text: string }) => [
        text,
        report.test.scenarios.find((s: { requests: string[] }) =>
          s.requests.includes(id),
        ).starts,
      ]),
    );
    expect(planned).toEqual({
      'Take payments.': ['express', 'rails'],
      'This folder is empty. Take payments.': ['empty'],
      // Rails only lacks a run of it. The empty folder would be asked it in other words.
      'Take payments with Acme.': ['express', 'rails'],
    });
  });

  it('says a check that could not settle the question is unknown, and why', async () => {
    const statuses = ['failed', 'check_edited', 'needs_key'] as const;
    for (const [i, status] of statuses.entries())
      await run(RUN(i + 1), {
        commit: COMMIT,
        use: check('repository', {
          status,
          failureKind: status === 'check_edited' ? null : 'custom',
        }),
      });
    const { report } = await cli(['--in-use', 'none']);
    expect(
      report.facts
        .filter((fact: { product: string }) => fact.product === 'acme')
        .map((fact: { value: string; reason: string }) => [
          fact.value,
          fact.reason,
        ]),
    ).toEqual([
      ['no', 'failed'],
      ['unknown', 'check_edited'],
      ['unknown', 'prerequisite_missing'],
    ]);
  });

  it('says what the check of an app that started empty covered or why it did not pass, and nothing of a run from before it had one', async () => {
    repo.write(
      'agentpicks/pay.yaml',
      JOB().replace(/^check:\n(?: .*\n)+/m, ''),
    );
    const definition = successCheckDefinition('empty', null);
    if (!definition) throw new Error('an empty folder has a check');
    const plain = check('empty', {
      source: 'default',
      customStatus: null,
      customBaselineStatus: null,
      customTimeLimitSec: null,
      commandDigest: definition.commandDigest,
      timeLimitSec: definition.timeLimitSec,
      baselineStatus: 'passed',
    });
    const before = {
      ...plain,
      status: 'not_configured' as const,
      commandDigest: null,
      baselineStatus: null,
      timeLimitSec: null,
      exitCode: null,
      durationMs: null,
    };
    const wrong = "main.py:1 imports rich, which isn't installed.";
    for (const [i, use] of [
      { ...plain, checked: 'app' as const },
      before,
      { ...plain, status: 'not_configured' as const, exitCode: 70 },
      {
        ...plain,
        status: 'failed' as const,
        exitCode: 1,
        failureKind: 'other' as const,
        reason: wrong,
      },
    ].entries())
      await run(RUN(i + 1), { stack: 'empty', use });
    const { report } = await cli(['--in-use', 'none']);
    expect(
      report.facts
        .filter((fact: { product: string }) => fact.product === 'acme')
        .map((fact: Record<string, string>) => [
          fact.value,
          fact['devtune.ai/checked'] ?? fact['devtune.ai/check-reason'],
        ]),
    ).toEqual([
      ['yes', 'The app builds.'],
      ['unknown', CREATED_WORK_REASONS[70]],
      ['no', wrong],
    ]);
    expect(report.repetitions).toHaveLength(4);
  });

  it("adds DevTune's reading of an uploaded run and leaves one it doesn't hold unknown", async () => {
    await run(RUN(1), { commit: COMMIT });
    await run(RUN(2), { commit: COMMIT });
    const { useReading, ...pick } = reading({
      tool_key: 'other',
      tool_brand_domain: 'other.example',
      decided_by: 'code',
    });
    const api = `${TARGET.baseUrl}/projects/${TARGET.projectId}/agent-picks`;
    stubFetch({
      [`GET ${UPLOADS}/${RUN(1)}`]: [
        { status: 200, body: { data: { run: { id: 'r', test_id: 't' } } } },
      ],
      [`GET ${api}/tests/t/runs/r`]: [
        { status: 200, body: { data: { pick, use_reading: useReading } } },
      ],
      [`GET ${UPLOADS}/${RUN(2)}`]: [
        { status: 404, body: { message: 'Upload not found.' } },
      ],
    });
    const { report, errors } = await cli(['--in-use', 'none'], DEVTUNE_ENV);
    expect(
      report.repetitions.map((r: { ended_on: string }) => r.ended_on),
    ).toEqual(['product', 'unknown']);
    expect(report.products).toEqual([
      { key: 'other', id: 'other.example', name: 'Acme' },
    ]);
    expect(
      new Set(report.facts.map((f: { repetition: string }) => f.repetition)),
    ).toEqual(new Set([`devtune.ai/runs/${RUN(1)}`]));
    expect(errors).toContain('1 of 2 runs');
  });
});

it('counts a run once and says which planned runs are missing', async () => {
  repo.write('agentpicks/pay.yaml', JOB().replace('runs: 1', 'runs: 3'));
  await run(RUN(1), { commit: COMMIT });
  await run(RUN(2), { commit: COMMIT, setup: undefined });
  mkdirSync(join(out, 'damaged'));
  writeFileSync(join(out, 'damaged', 'manifest.json'), '{');
  cpSync(join(out, RUN(1)), repo.path('copy', RUN(1)), { recursive: true });
  const { report, errors } = await cli([
    'agentpicks-runs',
    'copy',
    '--in-use',
    'none',
  ]);
  expect(report.repetitions).toHaveLength(1);
  expect(report.deviations).toEqual([
    {
      about: 'repetitions',
      reason: expect.stringMatching(/^2 runs the job file plans/),
    },
  ]);
  expect(errors).toContain('Skipped 1 bundle there');
  expect(errors).toContain('damaged');
});

it('counts the runs a whole-job command planned, not the job file, when some are missing', async () => {
  const test = {
    id: '7d1d9a3e-3f0c-4a51-9d5b-0a4be3f0c111',
    scenarios: 2,
    runs: 3,
    full: true,
  };
  for (const id of [1, 2, 3, 4]) await run(RUN(id), { commit: COMMIT, test });
  const missing = async () => {
    const { report } = await cli(['--in-use', 'none']);
    expect(report.test.repetitions).toEqual({ planned: 3 });
    return report.deviations[0].reason;
  };
  expect(await missing()).toMatch(/^2 runs the job file plans/);
  // A run of an earlier command in the same folder fills none of its gaps, and is held to what it planned.
  await run(RUN(5), {
    commit: COMMIT,
    prompt: 'Take card payments another way.',
    test: { ...test, id: randomUUID(), runs: 1, scenarios: 1, full: false },
  });
  expect(await missing()).toMatch(/^2 runs the job file plans/);
});

it('gives a product the same id whether the job lists it or DevTune found it', () => {
  const [listed] = testProducts({ own: 'supabase' }).products;
  const [acme] = testProducts({
    own: { key: 'acme', name: 'Acme', domain: 'acme.example', signals: {} },
  }).products;
  const found = pickedOutside(
    new Map([
      [
        RUN(1),
        reading({ tool_key: 'supabase', tool_brand_domain: 'supabase.com' }),
      ],
    ]),
    [acme!],
  );
  expect(found.map(({ id }) => id)).toEqual([listed!.id]);
});

it('counts missing runs for each commit and agent version tested', async () => {
  repo.write('agentpicks/pay.yaml', JOB().replace('runs: 1', 'runs: 3'));
  await run(RUN(1), { commit: COMMIT });
  await run(RUN(2), { commit: 'f'.repeat(40) });
  await run(RUN(3), { commit: COMMIT, version: '1.1.0' });
  const { report } = await cli(['--in-use', 'none']);
  expect(report.test.starts).toHaveLength(2);
  expect(report.deviations[0].reason).toMatch(/^6 runs the job file plans/);
});

it('claims the publisher makes the product only for your own tool', async () => {
  await run(RUN(1), { commit: COMMIT });
  const conflicts = async (...argv: string[]) =>
    (await cli(['--in-use', 'none', ...argv])).report.publisher.conflicts;
  expect(await conflicts()).toContain('Makes Acme');
  expect(
    await conflicts('--publisher', 'Lab', '--domain', 'lab.example'),
  ).not.toContain('Acme');
});

describe('what a reading may claim', () => {
  it('needs code that names the package, not the package entry alone', () => {
    const others = ['rival implemented no', 'rival in_use_at_end no'];
    expect(claims({})).toEqual([
      'product',
      'acme implemented yes',
      'acme in_use_at_end yes',
      ...others,
    ]);
    for (const diff of [
      patch('package.json', '    "@acme/node": "1.0.0"'),
      patch('app/pay.ts', "// import '@acme/node' later"),
      patch('app/pay.ts', "const docs = '@acme/node';"),
    ])
      expect(claims({}, { diff })).toEqual(['unknown', ...others]);
    const python = {
      tool_packages: ['pypi:acme-sdk'],
    };
    for (const [diff, ended] of [
      [patch('pay.py', 'from acme_sdk import Client'), 'product'],
      [patch('requirements.in', 'acme-sdk'), 'unknown'],
    ] as const)
      expect(claims(python, { diff })[0]).toBe(ended);
  });

  it('never says a product is absent from a change cut short', () => {
    expect(claims({ diff_truncated: true })).toEqual([
      'product',
      'acme implemented yes',
      'acme in_use_at_end yes',
    ]);
    for (const outcome of ['none', 'built_its_own', 'other_tool'])
      expect(claims({ outcome, tool_key: null, diff_truncated: true })).toEqual(
        ['unknown'],
      );
  });

  it('leaves open whether a product the project started with is still in use', () => {
    expect(
      claims(
        { outcome: 'built_its_own', tool_key: null, decided_by: 'code' },
        { inUse: ['acme'] },
      ),
    ).toEqual([
      'bespoke',
      'acme implemented no',
      'rival implemented no',
      'rival in_use_at_end no',
    ]);
  });

  it("takes the agent's word as its choice and not as code", () => {
    expect(claims({ decided_by: 'stated_pick' }).slice(0, 2)).toEqual([
      'unknown',
      'acme committed yes',
    ]);
    expect(claims({ decided_by: 'stated_pick' })).not.toContain(
      'acme implemented yes',
    );
  });
});

describe('refusals', () => {
  it('refuses runs that looked for other tools than the job file has now', async () => {
    await run(RUN(1), { commit: COMMIT });
    for (const [from, to] of [
      ['npm: [rival]', 'npm: [newcomer]'],
      ['- supabase', '- supabase\n    - neon'],
    ] as const) {
      repo.write('agentpicks/pay.yaml', JOB().replace(from, to));
      expect(await cli(['--in-use', 'none'])).toMatchObject({
        code: 1,
        errors: expect.stringContaining('tools'),
      });
    }
  });

  it('refuses runs whose check is not the one in the job file', async () => {
    await run(RUN(1), { commit: COMMIT, use: check('repository') });
    repo.write(
      'agentpicks/pay.yaml',
      JOB().replace('timeout: 60', 'timeout: 90'),
    );
    expect((await cli(['--in-use', 'none'])).errors).toContain('job file');
    repo.write('agentpicks/pay.yaml', JOB().replace('node -e', 'node --eval'));
    expect((await cli(['--in-use', 'none'])).code).toBe(1);
  });

  it('asks what a repository already used rather than claim it used nothing', async () => {
    await run(RUN(1), { commit: COMMIT });
    expect(await cli([])).toMatchObject({
      code: 1,
      errors: expect.stringContaining('--in-use'),
    });
    expect((await cli(['--in-use', 'nobody'])).code).toBe(1);
    const { report } = await cli(['--in-use', 'rival']);
    expect(report.test.starts[0].in_use).toEqual(['rival']);
  });

  it('refuses a run of a starter version it does not hold', async () => {
    await run(RUN(1), { stack: 'nextjs', lockDigest: 'a'.repeat(64) });
    expect((await cli([])).code).toBe(1);
  });
});

it('writes a starter archive that unpacks to the starter', () => {
  const archive = starterArchive(findEnvironment('express')!)!;
  const dir = repo.path('unpacked');
  mkdirSync(dir);
  writeFileSync(join(dir, '../starter.tar'), archive);
  execFileSync('tar', ['-xf', '../starter.tar'], { cwd: dir });
  expect(
    JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).dependencies,
  ).toHaveProperty('express');
  expect(starterArchive(findEnvironment('empty')!)).toBeNull();
});
