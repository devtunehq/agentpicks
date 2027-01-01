/**
 * ABOUTME: Covers use requests and success checks end-to-end: `validate` rules, 0.4.11 file/manifest
 * compatibility, `run --only use` baseline/agent/verifier lifecycle, needs_key/baseline_failed/
 * check_edited/verifier-move/`--no-check` outcomes, DevTune pull/refusal, and catalogue use-request drafting.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { checkDir, CHECK_ROOT } from '../assets/success-check';
import {
  manifestsPresentCommand,
  STAGED_APP,
  VERIFIED_CHECK_COMMAND,
} from '../assets/verifier-scripts';
import { bundleManifestSchema } from '../bundle/schema';
import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { findEnvironment } from '../catalogue/environments';
import { SUCCESS_CHECK_LIMIT_SEC } from '../catalogue/success-checks';
import { REQUEST_ENDING } from '../run/sandbox-run';
import { VERIFIER_UNMEASURED } from '../run/verified-check';
import type {
  Sandbox,
  SandboxExecOptions,
  SandboxExecResult,
} from '../sandbox/provider';
import { fileDigest, runDigest } from '../setup/digest';
import { checkSetupText } from '../setup/files';
import { toolNames } from '../setup/resolve';
import { draftUseRequest } from '../setup/rules';
import { planAgent } from './agent-plan';
import { parseRunCommand, setupPlan } from './args';
import { resolveCredentials } from './credentials';
import { chooseAgent } from './discover';
import { SETUPS, setupList, stubFetch, templateToolRows } from './fake-devtune';
import { fakeHost } from './fake-host';
import { main } from './main';
import { selfRun } from './self-run';
import {
  CLAUDE_CMD,
  createCliContext,
  DEVTUNE_ENV,
  hex64,
  TEST_DIGEST,
  TEST_KEY,
  tempDirFixture,
} from './test-utils/cli-harness';

const tmp = tempDirFixture('agentpicks-use-');
const USE = 'Add error tracking to this app with Sentry.';
const COMMAND = 'node -e "require(\'@sentry/node\')"';
const ACME = `from: error-tracking
tools:
  own: sentry
  competitors: [rollbar]
requests:
  use: ${USE}
check:
  command: ${JSON.stringify(COMMAND)}
  timeout: 120
stacks: [express]
agents: [claude-code]
`;

const problems = (text: string) =>
  checkSetupText(tmp.path('agentpicks/acme.yaml'), text).problems.map(
    (p) => `${p.field}: ${p.message}`,
  );
const cli = async (argv: string[], env: Record<string, string> = {}) => {
  const ctx = createCliContext({
    io: fakeHost({ env }),
    cwd: tmp.dir(),
    splitLines: true,
  });
  return { code: await main(argv, ctx), lines: ctx.lines, errors: ctx.errors };
};

describe('validate, 0.4.11 compatibility, planning, and use-request drafting', () => {
  it('rejects an unquoted numeric ID without echoing it', () => {
    const text = ACME.replace(
      'check:',
      'check:\n  values: { APP_ID: 0123456789 }',
    );
    const [problem] = problems(text);
    expect(problem).toMatch(/^check\.values\.APP_ID:.*quote it/);
    expect(problem).not.toContain('123456789');
    expect(problems(text.replace('0123456789', '"0123456789"'))).toEqual([]);
  });

  it('validates use requests/check bounds and drafts valid use requests for every catalogue tool', () => {
    expect(
      problems(
        'from: error-tracking\nrequests:\n  use: Add error tracking with Sentry.\nstacks: [express]\n',
      )[0],
    ).toMatch(/^requests\.use:.*tools\.own/);
    expect(
      problems(
        ACME.replace(USE, 'Add error tracking with sentry, not rollbar.'),
      )[0],
    ).toMatch(/^requests\.use:.*Rollbar/);
    expect(
      problems(
        'from: error-tracking\ntools:\n  own: sentry\nrequests:\n  use: Add error tracking to this app.\nstacks: [express]\n',
      )[0],
    ).toMatch(/^requests\.use:.*Sentry/);
    expect(
      problems(
        `from: error-tracking\ntools:\n  own: sentry\ncheck:\n  command: ${'x'.repeat(1000)}\n  timeout: 10\nstacks: [express]\n`,
      ),
    ).toEqual([]);

    const refused = Object.entries(CATEGORY_TOOLS).flatMap(([slug, keys]) =>
      keys.flatMap((key) => {
        const use = draftUseRequest(
          findCategoryRequests(slug)!.prompts[0].text,
          toolNames(key),
        );
        const found = use
          ? problems(
              `from: ${slug}\ntools:\n  own: ${key}\nrequests:\n  use: ${JSON.stringify(use)}\n`,
            )
          : ['no draft'];
        return found.length ? [`${key}: ${found.join('; ')}`] : [];
      }),
    );
    expect(refused).toEqual([]);
  });

  it('preserves 0.4.11 digests/plans/manifests and plans add vs --only use vs --no-check', () => {
    for (const [name, text, rDig, fDig, cat, prompt] of [
      [
        'category',
        'from: error-tracking\ntools:\n  own: sentry\n  competitors: [rollbar]\nstacks: [nextjs]\nagents: [claude-code]\nruns: 2\n',
        'acded982314a4d0db6366ba47ebd170ce348bb7509e7c68339df7934e823a5c2',
        '09a41d64d61415e3da479b30f3191ccfb363d878beed16d4aeff64b9d34ba348',
        'error-tracking',
        findCategoryRequests('error-tracking')!.prompts[0].text,
      ],
      [
        'job',
        'job: Add feature flags\nrequests:\n  add: Add feature flags to this app, and put a new checkout page behind one.\n  recommend: What should I use for feature flags here? Pick one and set it up.\ntools:\n  own:\n    key: flagkit\n    name: Flagkit\n    signals:\n      packages:\n        npm: ["@acme/flagkit"]\nstacks: [nextjs]\n',
        '4ebeced6037d2fba0c49dd417d5dfa6c68edf35952d73adefc72aff7acd236b4',
        '396895eb52579880f45e2b79a697e52f54c5676b49711ff77c53358f7273b959',
        'setup:job',
        'Add feature flags to this app, and put a new checkout page behind one.',
      ],
    ] as const) {
      const file = checkSetupText(tmp.path(`agentpicks/${name}.yaml`), text);
      expect(file.problems).toEqual([]);
      expect(runDigest(file.content!)).toBe(rDig);
      expect(fileDigest(file.content!)).toBe(fDig);
      const plan = setupPlan(
        { path: file.path, root: tmp.dir(), setup: file.setup! },
        { out: './agentpicks-runs', upload: true },
        tmp.dir(),
      );
      expect(plan.check).toBeUndefined();
      expect(
        plan.tests.map((t) => [t.category.slug, t.intent, t.prompt]),
      ).toEqual([[cat, 'add', prompt]]);
    }

    const manifest = {
      bundleVersion: 1,
      runId: '0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21',
      runner: { name: '@devtune/agentpicks', version: '0.4.11' },
      agent: { kind: 'claude_code', version: '2.1.322', model: 'opus' },
      host: { os: 'linux', arch: 'x64' },
      sandbox: { provider: 'docker', imageDigest: TEST_DIGEST, egressIp: null },
      stack: { slug: 'nextjs', starter: 'nextjs', lockDigest: hex64('a') },
      request: { category: 'error-tracking', intent: 'add', prompt: 'Add it' },
      startedAt: '2026-11-11T12:00:00Z',
      finishedAt: '2026-11-11T12:05:00Z',
      artifacts: [{ name: 'meta.json', bytes: 14, sha256: hex64('b') }],
    };
    const check = {
      source: 'custom',
      commandDigest: hex64('d'),
      version: 'default-2',
      timeLimitSec: null,
      baselineStatus: null,
      customStatus: 'failed',
      customBaselineStatus: 'failed',
      customTimeLimitSec: 120,
      status: 'failed',
      exitCode: 1,
      durationMs: 30,
      failureKind: 'custom',
    };
    expect(bundleManifestSchema.parse(manifest)).toEqual(manifest);
    const useM = {
      ...manifest,
      request: { ...manifest.request, intent: 'use' },
      check,
    };
    expect(bundleManifestSchema.parse(useM)).toEqual(useM);
    expect(bundleManifestSchema.safeParse({ ...manifest, check }).success).toBe(
      false,
    );
    expect(
      bundleManifestSchema.safeParse({
        ...useM,
        check: { ...check, failureKind: null },
      }).success,
    ).toBe(false);

    const plan = (argv: string[]) => {
      const f = checkSetupText(tmp.path('agentpicks/acme.yaml'), ACME);
      const cmd = parseRunCommand(['acme', ...argv], { picker: false });
      if (cmd.kind !== 'setup') throw new Error('not a job run');
      return setupPlan(
        { ...f, root: tmp.dir(), setup: f.setup!, content: f.content! },
        cmd.flags,
        tmp.dir(),
      );
    };
    expect(plan([]).check).toBeUndefined();
    const usePlan = plan(['--only', 'use']);
    expect(usePlan.tests[0]).toMatchObject({
      intent: 'use',
      prompt: USE,
      category: { slug: 'setup:acme' },
    });
    expect(usePlan.check).toEqual({
      check: { default: true, command: COMMAND, timeout: 120 },
      brandDomains: ['sentry.io'],
    });
    expect(plan(['--only', 'use', '--no-check']).check).toBeUndefined();

    // --full asks every request, inherited ones too, but one the starter contradicts or the file leaves out.
    const full = (text: string, argv: string[] = []) => {
      const f = checkSetupText(tmp.path('agentpicks/acme.yaml'), text);
      expect(f.problems).toEqual([]);
      const cmd = parseRunCommand(['acme', ...argv], { picker: false });
      if (cmd.kind !== 'setup') throw new Error('not a job run');
      return setupPlan(
        { ...f, root: tmp.dir(), setup: f.setup!, content: f.content! },
        cmd.flags,
        tmp.dir(),
      );
    };
    // Every run of a command that asks the use request files under the job, never some under its common job.
    const whole = full(ACME, ['--full']);
    expect(whole.tests.map((t) => [t.intent, t.category.slug])).toEqual(
      ['add', 'recommend', 'hosted', 'use'].map((i) => [i, 'setup:acme']),
    );
    expect(whole).toMatchObject({ runs: 3, wholeJob: true });
    expect(whole.check).toEqual(usePlan.check);
    expect(full(ACME, ['--full', '--runs', '5']).runs).toBe(5);
    expect(
      full(
        ACME.replace('[express]', '[express, rails-own-servers-eu]').replace(
          'requests:',
          'requests:\n  improve: null',
        ),
        ['--full'],
      ).tests.map((t) => `${t.environment.slug} ${t.intent}`),
    ).toEqual([
      ...['add', 'recommend', 'hosted', 'use'].map((i) => `express ${i}`),
      ...['add', 'recommend', 'use'].map((i) => `rails-own-servers-eu ${i}`),
    ]);

    // An improve request runs only where the stack starts with one of the job's tools, as in a hosted test.
    const ci =
      'from: ci\nstacks: [nextjs, nextjs-github-actions]\nagents: [claude-code]\n';
    const improved = full(ci, ['--full']);
    expect(improved.wholeJob).toBe(true);
    expect(
      improved.tests
        .filter((t) => t.intent === 'improve')
        .map((t) => t.environment.slug),
    ).toEqual(['nextjs-github-actions']);
    expect(
      full(ci.replace(/stacks: .*/, 'repo: .'), ['--full']).tests.map(
        (t) => t.intent,
      ),
    ).not.toContain('improve');

    // A plain run is the whole job only where the job has one request.
    const one = ACME.replace(/ {2}use: .*/, '').replace(
      'requests:',
      'requests: {recommend: null, hosted: null, improve: null}',
    );
    expect(full(ACME)).not.toHaveProperty('wholeJob');
    expect(full(one)).toMatchObject({ runs: 1, wholeJob: true });
    expect(full(one, ['--stack', 'nextjs'])).not.toHaveProperty('wholeJob');

    for (const argv of [
      ['--stack', 'express'],
      ['--repo', '.'],
      ['--agent', 'codex'],
      ['--only', 'use'],
      ['--no-check'],
      ['--runs', '2'],
    ])
      expect(() => full(ACME, ['--full', ...argv])).toThrow(/^--full /);
    expect(() =>
      parseRunCommand(['--from', 'ci', '--full'], { picker: false }),
    ).toThrow(/init --from ci/);
  });
});

describe('agentpicks run --only use and DevTune pull', () => {
  const PASSED_STEPS = {
    status: 'passed',
    exitCode: 0,
    durationMs: 800,
    failedStep: null,
    steps: [{ exitCode: 0, durationMs: 800 }],
    hashes: { 'package.json': 'a' },
  };
  const COMMAND_PASSED = {
    status: 'passed',
    exitCode: 0,
    durationMs: 50,
    outputStart: 0,
  };
  const PASSED = JSON.stringify({ ...PASSED_STEPS, custom: COMMAND_PASSED });
  const APP_FILES: Record<string, string> = {
    '/work/app/package.json': '{"name":"app"}',
    '/work/app/package-lock.json':
      '{"lockfileVersion":3,"packages":{"":{"name":"app"}}}',
  };

  function sandbox(
    after?: { result: string; output: string; diff: string },
    answer?: (command: string) => SandboxExecResult | undefined,
    baseline = PASSED,
  ) {
    const commands: { command: string; env?: Record<string, string> }[] = [];
    const written = new Map<string, string>();
    const box: Sandbox & { imageDigest(): Promise<string> } = {
      id: 'use-test',
      imageDigest: async () => TEST_DIGEST,
      async exec(command, options?: SandboxExecOptions) {
        commands.push({ command, env: options?.env });
        const answered = answer?.(command);
        if (answered) return answered;
        if (command === VERIFIED_CHECK_COMMAND)
          return { exitCode: 0, stdout: after?.result ?? PASSED, stderr: '' };
        if (command === manifestsPresentCommand())
          return {
            exitCode: 0,
            stdout: 'package.json\npackage-lock.json\n',
            stderr: '',
          };
        const log =
          after && command.startsWith(`wc -c < ${checkDir('after')}/`);
        return {
          exitCode: 0,
          stdout: log ? `${after.output.length}\n${after.output}` : '',
          stderr: '',
        };
      },
      spawn: async () => {},
      copyTreeTo: async () => true,
      writeFile: async (p, c) => void written.set(p, c),
      readFile: async (p) =>
        p.endsWith('meta.json')
          ? '{"exitCode":0}'
          : after && p.endsWith('/out/diff.patch')
            ? after.diff
            : p === `${checkDir('baseline')}/result.json`
              ? baseline
              : (APP_FILES[p] ?? null),
      destroy: async () => {},
    };
    const provider = {
      name: 'fake',
      create: async () => box,
      get: async () => box,
    };
    const ctx = createCliContext({
      io: fakeHost({
        commands: CLAUDE_CMD,
        env: { ANTHROPIC_API_KEY: TEST_KEY },
      }),
      cwd: tmp.dir(),
      splitLines: true,
      provider,
    });
    const manifest = () => {
      const [line] = ctx.lines.filter((l) => l.includes('Bundle: '));
      return JSON.parse(
        readFileSync(
          join(
            line!.split('Bundle: ')[1]!.replace(/ \(.*\)$/, ''),
            'manifest.json',
          ),
          'utf8',
        ),
      );
    };
    const order = () =>
      commands
        .map(({ command }) =>
          command === `bash ${CHECK_ROOT}/check.sh baseline`
            ? 'baseline'
            : command === VERIFIED_CHECK_COMMAND
              ? 'after'
              : command.includes('run-agent.sh')
                ? 'agent'
                : null,
        )
        .filter(Boolean);
    const agentEnv = () =>
      commands.find(({ command }) => command.includes('run-agent.sh'))?.env;
    return { ctx, written, manifest, order, agentEnv, provider, commands };
  }

  it('passes literal values only to the Use agent and after-check, including the verifier allowlist', async () => {
    tmp.write(
      'agentpicks/acme.yaml',
      ACME.replace('check:', 'check:\n  values: { APP_ID: "0123456789" }'),
    );
    const run = sandbox();
    const args = ['run', 'acme', '--only', 'use', '--no-upload'];
    expect(await main(args, run.ctx)).toBe(0);
    expect(run.agentEnv()?.APP_ID).toBe('0123456789');
    expect(
      run.commands.find(({ command }) => command === VERIFIED_CHECK_COMMAND)
        ?.env,
    ).toMatchObject({
      APP_ID: '0123456789',
      AGENT_PICKS_CHECK_KEYS: 'APP_ID',
    });
    expect(run.commands.filter(({ env }) => env?.APP_ID)).toHaveLength(2);
    expect(run.manifest().request.prompt).toBe(
      USE + ' Make any decisions yourself.',
    );
    const skipped = sandbox();
    expect(await main([...args, '--no-check'], skipped.ctx)).toBe(0);
    expect(skipped.agentEnv()).not.toHaveProperty('APP_ID');
    expect(skipped.manifest().request.prompt).toBe(USE + REQUEST_ENDING);
    expect(skipped.manifest().check).toBeUndefined();
  });

  it("keeps what an empty folder's check found wrong, without a key in it, for run and inspect", async () => {
    tmp.write(
      'agentpicks/acme.yaml',
      ACME.replace(/check:\n(?: .*\n)+/, '').replace('[express]', '[empty]'),
    );
    const run = sandbox(
      {
        result: JSON.stringify({
          ...PASSED_STEPS,
          status: 'failed',
          exitCode: 1,
          failedStep: 'other',
          failedOutputStart: 0,
        }),
        output: '',
        diff: '',
      },
      (command) => {
        const stdout = command.startsWith('cd /work/app && python3 -I -c')
          ? '{"python":true,"node":false,"packageJson":[],"node_packages":[],"python_manifests":[]}'
          : command.startsWith('tail -c') && command.includes('/after/')
            ? `$ files\n${TEST_KEY}.py:1\nerror: imports rich, which isn't installed\n`
            : null;
        return stdout === null
          ? undefined
          : { exitCode: 0, stdout, stderr: '' };
      },
    );
    const args = ['run', 'acme', '--only', 'use', '--no-upload', '--out', 'e'];
    expect(await main(args, run.ctx)).toBe(0);
    const { check, runId } = run.manifest();
    expect(check.reason).toMatch(
      /\.py:1 imports rich, which isn't installed\.$/,
    );
    expect(check.reason).not.toContain(TEST_KEY);
    const said = check.reason.slice(0, -1);
    expect(run.ctx.lines.join('\n')).toContain(`Check: failed, ${said}`);
    expect((await cli(['inspect', runId, 'e'])).lines).toContain(
      `Check     failed: ${check.reason}`,
    );
  });

  it('runs a failed check again, and says what each go did when they differ', async () => {
    tmp.write('agentpicks/acme.yaml', ACME.replace(/check:\n(?: .*\n)+/, ''));
    const failed = JSON.stringify({
      ...PASSED_STEPS,
      status: 'failed',
      exitCode: 1,
      failedStep: 'build',
      failedOutputStart: 0,
    });
    let goes = 0;
    const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });
    const run = sandbox({ result: failed, output: '', diff: '' }, (command) =>
      command === VERIFIED_CHECK_COMMAND && ++goes === 2
        ? ok(JSON.stringify(PASSED_STEPS))
        : command.startsWith('tail -c') && command.includes('/after/')
          ? ok(
              `Error: port 3000 is in use by ${TEST_KEY}\n    at listen (net.js:1:2)\n`,
            )
          : undefined,
    );
    const args = ['run', 'acme', '--only', 'use', '--no-upload', '--out', 'g'];
    expect(await main(args, run.ctx)).toBe(0);
    const { check, runId } = run.manifest();
    expect(check).toMatchObject({
      status: 'error',
      reason: VERIFIER_UNMEASURED.differs,
      notes: [
        {
          kind: 'second_try',
          detail: [
            'First: failed (build)',
            'Second: passed',
            expect.stringMatching(/^Error: port 3000 is in use by \[/),
          ],
        },
      ],
    });
    expect((await cli(['inspect', runId, 'g'])).lines.join('\n')).toContain(
      'First: failed (build); Second: passed; Error: port 3000 is in use by ',
    );
  });

  it('records the canonical digest without the literal map in a self-run bundle', async () => {
    const run = async (values: Record<string, string>) => {
      const { ctx, provider } = sandbox();
      const plan = planAgent(chooseAgent(ctx.io, {}));
      const outcome = await selfRun({
        test: {
          category: findCategoryRequests('error-tracking')!,
          environment: findEnvironment('express')!,
          intent: 'use',
          prompt: USE,
        },
        check: {
          check: { default: true, command: COMMAND, timeout: 120, values },
          brandDomains: [],
        },
        plan,
        credentials: resolveCredentials(plan, ctx.io),
        provider,
        outDir: tmp.path('out'),
        runner: { name: '@devtune/agentpicks', version: '0.21.0' },
        host: { os: 'linux', arch: 'x64' },
        platform: 'linux/amd64',
        stage: () => {},
        egressIpUrl: null,
      });
      const raw = readFileSync(
        join(outcome.bundle!.dir, 'manifest.json'),
        'utf8',
      );
      expect(raw).not.toContain('unlisted-marker');
      return bundleManifestSchema.parse(JSON.parse(raw)).check!;
    };
    const plain = await run({});
    expect(plain).not.toHaveProperty('valuesDigest');
    const pinned = await run({ APP_ID: 'unlisted-marker' });
    expect(pinned.commandDigest).not.toBe(plain.commandDigest);
    expect(pinned.valuesDigest).toBe(
      '822c07c45f8d78fdf42deb91cd10bc7634f9e57605066b86444faf030f491395',
    );
  });

  it('runs once per repetition without attaching the hosted MCP server and gives one notice', async () => {
    tmp.write(
      'agentpicks/acme.yaml',
      ACME.replace('check:', 'check:\n  keys: [ACME_KEY]') +
        'mcp_server: { name: acme, url: https://api.acme.com/mcp, key: ACME_KEY }\n',
    );
    const run = sandbox();
    expect(
      await main(
        [
          'run',
          'acme',
          '--only',
          'use',
          '--no-upload',
          '--runs',
          '2',
          '--concurrency',
          '1',
        ],
        run.ctx,
      ),
    ).toBe(0);
    expect(run.order().filter((step) => step === 'agent')).toHaveLength(2);
    expect(run.manifest().request.prompt).toBe(
      USE + ' Make any decisions yourself.',
    );
    expect(run.ctx.lines.filter((line) => line.includes('MCP'))).toHaveLength(
      1,
    );
    expect(JSON.stringify([run.agentEnv(), ...run.written])).not.toContain(
      'https://api.acme.com/mcp',
    );
  });

  it('runs lifecycle, skips check on --no-check, reports verifier/needs_key/baseline_failed/check_edited, and handles DevTune pull', async () => {
    tmp.write('agentpicks/acme.yaml', ACME);

    const run = sandbox();
    expect(
      await main(['run', 'acme', '--only', 'use', '--no-upload'], run.ctx),
    ).toBe(0);
    expect(run.order()).toEqual(['baseline', 'agent', 'after']);
    expect(run.manifest().request.prompt).toBe(USE + REQUEST_ENDING);
    expect(run.agentEnv()).not.toHaveProperty('EARLY_STOP_GRACE');
    // The verifier's start reads as the check's own sandbox, not a second start of the agent's.
    const starts = run.ctx.lines.filter((l) => l.startsWith('  Starting'));
    expect(starts).toHaveLength(2);
    expect(new Set(starts).size).toBe(2);
    expect(
      JSON.parse(run.written.get(`${checkDir('after')}/check.json`)!),
    ).toMatchObject({
      limitSec: SUCCESS_CHECK_LIMIT_SEC,
      custom: { command: COMMAND, limitSec: 120 },
    });
    expect(run.manifest().check).toMatchObject({
      source: 'both',
      status: 'passed',
      baselineStatus: 'passed',
      customStatus: 'passed',
      customBaselineStatus: 'passed',
    });
    expect((await cli(['results'])).lines[1]).toMatch(/ passed$/);

    // A full run checks its use runs alone, and gives every bundle the one test.
    const whole = sandbox();
    expect(
      await main(
        ['run', 'acme', '--full', '--no-upload', '--out', 'full'],
        whole.ctx,
      ),
    ).toBe(0);
    const bundles = readdirSync(tmp.path('full')).map((id) =>
      JSON.parse(readFileSync(tmp.path('full', id, 'manifest.json'), 'utf8')),
    );
    const requests = whole.order().filter((step) => step === 'agent').length;
    expect(bundles).toHaveLength(requests);
    expect(bundles.filter((b) => b.check).map((b) => b.request.intent)).toEqual(
      ['use', 'use', 'use'],
    );
    expect(new Set(bundles.map((b) => JSON.stringify(b.test))).size).toBe(1);
    expect(bundles[0].test).toMatchObject({
      scenarios: requests / 3,
      runs: 3,
      full: true,
    });

    const noChk = sandbox();
    expect(
      await main(
        [
          'run',
          'acme',
          '--only',
          'use',
          '--no-check',
          '--no-upload',
          '--out',
          'nochk',
        ],
        noChk.ctx,
      ),
    ).toBe(0);
    expect(noChk.order()).toEqual(['agent']);
    expect(noChk.manifest()).not.toHaveProperty('check');
    expect((await cli(['results', 'nochk'])).lines.at(-1)).toMatch(
      /--no-check\)\.$/,
    );

    const diff =
      'diff --git a/src/sentry.js b/src/sentry.js\nnew file mode 100644\n--- /dev/null\n+++ b/src/sentry.js\n@@ -0,0 +1 @@\n+Sentry.init({ dsn: process.env.SENTRY_DSN });\n';
    const cases: {
      out: string;
      run: ReturnType<typeof sandbox>;
      order?: string[];
      check: Record<string, unknown>;
      inspect?: string;
    }[] = [
      {
        out: 'r1',
        run: sandbox(undefined, (c) =>
          c.includes(`cd ${STAGED_APP} `)
            ? { exitCode: 2, stdout: '', stderr: '' }
            : undefined,
        ),
        order: ['baseline', 'agent'],
        check: { status: 'error', reason: VERIFIER_UNMEASURED.moved },
        inspect: `Check     Unmeasured: ${VERIFIER_UNMEASURED.moved}`,
      },
      {
        out: 'r2',
        run: sandbox({
          output: 'Error: environment variable SENTRY_DSN is not set\n',
          diff,
          result: JSON.stringify({
            ...PASSED_STEPS,
            custom: {
              status: 'failed',
              exitCode: 1,
              durationMs: 40,
              outputStart: 0,
            },
          }),
        }),
        check: { status: 'needs_key', failureKind: 'custom' },
      },
      {
        out: 'r3',
        run: sandbox({
          output: 'Error: environment variable SENTRY_DSN is not set\n',
          diff,
          result: JSON.stringify({
            ...PASSED_STEPS,
            status: 'failed',
            exitCode: 1,
            failedStep: 'other',
            failedOutputStart: null,
            custom: COMMAND_PASSED,
          }),
        }),
        check: { status: 'failed', failureKind: 'other' },
      },
      {
        out: 'r4',
        run: sandbox(
          undefined,
          undefined,
          JSON.stringify({
            ...PASSED_STEPS,
            status: 'failed',
            exitCode: 1,
            failedStep: 'build',
            failedOutputStart: 0,
            custom: COMMAND_PASSED,
          }),
        ),
        order: ['baseline', 'agent'],
        check: {
          status: 'baseline_failed',
          baselineStatus: 'failed',
          customStatus: null,
        },
      },
      {
        out: 'r5',
        run: sandbox({
          result: JSON.stringify({
            ...PASSED_STEPS,
            hashes: { 'package.json': 'b', 'forged.js': 'c' },
            custom: COMMAND_PASSED,
          }),
          output: '',
          diff: '',
        }),
        check: { status: 'check_edited', editedFiles: ['package.json'] },
        inspect: 'Check     Unmeasured: the agent changed package.json.',
      },
    ];
    for (const c of cases) {
      expect(
        await main(
          ['run', 'acme', '--only', 'use', '--no-upload', '--out', c.out],
          c.run.ctx,
        ),
      ).toBe(0);
      if (c.order) expect(c.run.order()).toEqual(c.order);
      expect(c.run.manifest().check).toMatchObject(c.check);
      if (c.inspect)
        expect(
          (await cli(['inspect', c.run.manifest().runId, c.out])).lines,
        ).toContain(c.inspect);
    }

    // Remote-only refusal & DevTune pull
    const HELD = {
      id: 'a0000000-0000-4000-8000-000000000001',
      slug: 'error-tracking',
      name: 'Error tracking',
      kind: 'common',
      common_job: 'error-tracking',
      snapshot_digest: hex64('a'),
      requests: {
        ...Object.fromEntries(
          findCategoryRequests('error-tracking')!.prompts.map((p) => [
            p.intent,
            p.text,
          ]),
        ),
        use: USE,
      },
      tools: templateToolRows('error-tracking'),
      own_tool_key: 'sentry',
      competitor_tool_keys: [],
      environments: [
        { id: 'e0000000-0000-4000-8000-000000000002', slug: 'express' },
      ],
      agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
      building_blocks: null,
      check: { default: true, command: 'npm run check:sentry', timeout: 60 },
    };
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD]), setupList([HELD])] });
    const ref = await cli(
      ['run', 'error-tracking', '--only', 'use'],
      DEVTUNE_ENV,
    );
    expect(ref.code).toBe(1);
    expect(ref.errors.join('\n')).toContain('agentpicks pull error-tracking');
    const pulled = await cli(['pull', 'error-tracking'], DEVTUNE_ENV);
    expect(pulled.code, pulled.errors.join('\n')).toBe(0);
    expect(
      checkSetupText(
        tmp.path('agentpicks/error-tracking.yaml'),
        readFileSync(tmp.path('agentpicks/error-tracking.yaml'), 'utf8'),
      ).content,
    ).toMatchObject({
      requests: { use: USE },
      check: { command: 'npm run check:sentry', timeout: 60 },
    });
  });
});
