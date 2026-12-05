/**
 * ABOUTME: A setup's use request and success check through the CLI: `validate` taking both keys and naming the version
 * each needs, and refusing a use request without your tool or naming a competitor and a malformed check; a 0.4.11
 * setup file planning, digesting and asking as 0.4.11 did, plain `run` asking the add request only; and
 * `run --only use` in a fake sandbox, with early stop off and the check before the agent and after it, recorded in the
 * manifest, or none with --no-check.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { checkDir, CHECK_ROOT } from '../assets/success-check';
import { bundleManifestSchema } from '../bundle/schema';
import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { SUCCESS_CHECK_LIMIT_SEC } from '../catalogue/success-checks';
import type {
  Sandbox,
  SandboxExecOptions,
  SandboxExecResult,
} from '../sandbox/provider';
import { fileDigest, runDigest } from '../setup/digest';
import { checkSetupText } from '../setup/files';
import { toolNames } from '../setup/resolve';
import { draftUseRequest, requestToolNames } from '../setup/rules';
import { parseRunCommand, setupPlan } from './args';
import { SETUPS, setupList, stubFetch, TARGET } from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import { main, type CliContext } from './main';

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-use-'));
});
afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const USE = 'Add error tracking to this app with Sentry.';
const COMMAND = 'node -e "require(\'@sentry/node\')"';
/** A setup file of your own with a use request and a check command, as init writes it. */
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

function writeSetup(name: string, text: string) {
  mkdirSync(join(cwd, 'agentpicks'), { recursive: true });
  writeFileSync(join(cwd, 'agentpicks', `${name}.yaml`), text);
}

function context(): CliContext & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    io: fakeHost(),
    out: (line) => lines.push(...line.split('\n')),
    err: (line) => errors.push(line),
    cwd,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
    lines,
    errors,
  };
}

const problems = (text: string) =>
  checkSetupText(join(cwd, 'agentpicks', 'acme.yaml'), text).problems.map(
    (problem) => `${problem.field}: ${problem.message}`,
  );

describe('validate', () => {
  it('passes a file with a use request and a check, naming no version since 0.5.0 is older than the previous minor release', async () => {
    writeSetup('acme', ACME);
    const ctx = context();
    expect(await main(['validate', 'acme'], ctx), ctx.errors.join('\n')).toBe(
      0,
    );
    expect(ctx.lines).toEqual([
      'agentpicks/acme.yaml: valid',
      '1 of 1 setup file valid.',
    ]);
  });

  it('refuses a use request without your tool, naming a competitor, or not naming your tool, with the reason', () => {
    expect(
      problems(
        'from: error-tracking\nrequests:\n  use: Add error tracking with Sentry.\nstacks: [express]\n',
      ),
    ).toEqual([
      'requests.use: A use request asks for your tool by name, and the setup has no tools.own. Give your tool under tools.own, or remove requests.use.',
    ]);
    expect(
      problems(
        ACME.replace(USE, 'Add error tracking with sentry, not rollbar.'),
      ),
    ).toEqual([
      'requests.use: It names Rollbar, another tool this setup measures, and a use request names only your tool. Reword it without Rollbar.',
    ]);
    // A catalogue tool is named by its display name, offline as DevTune names it.
    expect(
      problems(
        'from: error-tracking\ntools:\n  own: sentry\nrequests:\n  use: Add error tracking to this app.\nstacks: [express]\n',
      ),
    ).toEqual([
      'requests.use: It doesn\'t name Sentry, your tool (tools.own). Name it, such as "Add this with Sentry".',
    ]);
  });

  // Each check DevTune's saves refuse (setupCheckSchema), so a push never sends one only the server would refuse.
  it.each([
    ['an unknown key', 'check:\n  cmd: npm test\n'],
    [
      'a timeout past five minutes',
      'check:\n  command: npm test\n  timeout: 301\n',
    ],
    [
      'a timeout under ten seconds',
      'check:\n  command: npm test\n  timeout: 9\n',
    ],
    [
      'a timeout that is not whole seconds',
      'check:\n  command: npm test\n  timeout: 10.5\n',
    ],
    ['a timeout without a command', 'check:\n  timeout: 60\n'],
    ['a default that is not true or false', 'check:\n  default: maybe\n'],
    ['an empty command', "check:\n  command: ''\n"],
    ['a blank command', "check:\n  command: '   '\n"],
    ['a command on two lines', 'check:\n  command: "npm\\ntest"\n'],
    ['a command with a control character', 'check:\n  command: "npm\\ttest"\n'],
    [
      'a command past 1000 characters',
      `check:\n  command: ${'x'.repeat(1001)}\n`,
    ],
  ])('refuses a check with %s, naming check', (_why, check) => {
    const found = problems(
      `from: error-tracking\ntools:\n  own: sentry\n${check}stacks: [express]\n`,
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^check/);
  });

  it('takes a check at the bounds DevTune saves', () => {
    expect(
      problems(
        `from: error-tracking\ntools:\n  own: sentry\ncheck:\n  command: ${'x'.repeat(1000)}\n  timeout: 10\nstacks: [express]\n`,
      ),
    ).toEqual([]);
  });
});

describe('a 0.4.11 setup file', () => {
  /** Files agentpicks 0.4.11 ran, with the digests and requests it gave them (captured from origin/main). */
  const FILES = {
    category: {
      text: 'from: error-tracking\ntools:\n  own: sentry\n  competitors: [rollbar]\nstacks: [nextjs]\nagents: [claude-code]\nruns: 2\n',
      runDigest:
        'acded982314a4d0db6366ba47ebd170ce348bb7509e7c68339df7934e823a5c2',
      fileDigest:
        '09a41d64d61415e3da479b30f3191ccfb363d878beed16d4aeff64b9d34ba348',
      prompt: findCategoryRequests('error-tracking')!.prompts[0].text,
      category: 'error-tracking',
    },
    job: {
      text: 'job: Add feature flags\nrequests:\n  add: Add feature flags to this app, and put a new checkout page behind one.\n  recommend: What should I use for feature flags here? Pick one and set it up.\ntools:\n  own:\n    key: flagkit\n    name: Flagkit\n    signals:\n      packages:\n        npm: ["@acme/flagkit"]\nstacks: [nextjs]\n',
      runDigest:
        '4ebeced6037d2fba0c49dd417d5dfa6c68edf35952d73adefc72aff7acd236b4',
      fileDigest:
        '396895eb52579880f45e2b79a697e52f54c5676b49711ff77c53358f7273b959',
      prompt:
        'Add feature flags to this app, and put a new checkout page behind one.',
      category: 'setup:job',
    },
  };

  it.each(Object.entries(FILES))(
    'plans, digests and asks the %s file as 0.4.11 did: its add request, no check',
    (name, expected) => {
      const file = checkSetupText(
        `${cwd}/agentpicks/${name}.yaml`,
        expected.text,
      );
      expect(file.problems).toEqual([]);
      expect(runDigest(file.content!)).toBe(expected.runDigest);
      expect(fileDigest(file.content!)).toBe(expected.fileDigest);
      expect(file.setup).toMatchObject({
        use: null,
        check: { default: true, command: null },
      });
      const plan = setupPlan(
        { path: file.path, root: cwd, setup: file.setup! },
        { out: './agentpicks-runs', upload: true },
        cwd,
      );
      expect(plan.check).toBeUndefined();
      expect(
        plan.tests.map((test) => [
          test.category.slug,
          test.intent,
          test.prompt,
        ]),
      ).toEqual([[expected.category, 'add', expected.prompt]]);
    },
  );

  it("parses a 0.4.11 bundle's manifest unchanged, and refuses a check on any run but a use run", () => {
    const manifest = {
      bundleVersion: 1,
      runId: '0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21',
      runner: { name: '@devtune/agentpicks', version: '0.4.11' },
      agent: { kind: 'claude_code', version: '2.1.322', model: 'opus' },
      host: { os: 'linux', arch: 'x64' },
      sandbox: {
        provider: 'docker',
        imageDigest: `sha256:${'c'.repeat(64)}`,
        egressIp: null,
      },
      stack: { slug: 'nextjs', starter: 'nextjs', lockDigest: 'a'.repeat(64) },
      request: { category: 'error-tracking', intent: 'add', prompt: 'Add it' },
      startedAt: '2026-11-11T12:00:00Z',
      finishedAt: '2026-11-11T12:05:00Z',
      artifacts: [{ name: 'meta.json', bytes: 14, sha256: 'b'.repeat(64) }],
    };
    expect(bundleManifestSchema.parse(manifest)).toEqual(manifest);
    const check = {
      source: 'custom',
      commandDigest: 'd'.repeat(64),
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
    const use = {
      ...manifest,
      request: { ...manifest.request, intent: 'use' },
      check,
    };
    expect(bundleManifestSchema.parse(use)).toEqual(use);
    expect(bundleManifestSchema.safeParse({ ...manifest, check }).success).toBe(
      false,
    );
    expect(
      bundleManifestSchema.safeParse({
        ...use,
        check: { ...check, failureKind: null },
      }).success,
    ).toBe(false);
  });
});

describe('planning a use run', () => {
  const plan = (text: string, argv: string[]) => {
    const file = checkSetupText(`${cwd}/agentpicks/acme.yaml`, text);
    const command = parseRunCommand(['acme', ...argv], { picker: false });
    if (command.kind !== 'setup') throw new Error('not a setup run');
    return setupPlan(
      { ...file, root: cwd, setup: file.setup!, content: file.content! },
      command.flags,
      cwd,
    );
  };

  it('asks the add request without --only, and the use request under the custom category with its check with it', () => {
    const add = plan(ACME, []);
    expect(add.tests.map((test) => [test.intent, test.category.slug])).toEqual([
      ['add', 'error-tracking'],
    ]);
    expect(add.check).toBeUndefined();
    const use = plan(ACME, ['--only', 'use']);
    expect(use.tests.map((test) => [test.intent, test.prompt])).toEqual([
      ['use', USE],
    ]);
    expect(use.tests[0]!.category.slug).toBe('setup:acme');
    expect(use.check).toEqual({
      check: { default: true, command: COMMAND, timeout: 120 },
      brandDomains: ['sentry.io'],
    });
    expect(plan(ACME, ['--only', 'use', '--no-check']).check).toBeUndefined();
  });

  it('refuses --only use for a file with no use request, and --only or --no-check misused, by name', () => {
    expect(() =>
      plan('from: error-tracking\ntools:\n  own: sentry\nstacks: [express]\n', [
        '--only',
        'use',
      ]),
    ).toThrow(
      'agentpicks/acme.yaml has no requests.use, so --only use has nothing to ask. Add a use request naming your tool, such as "Add error tracking to this app with Sentry: capture',
    );
    expect(() => plan(ACME, ['--only', 'add'])).toThrow(
      "--only takes use, to ask the setup's use request, not add.",
    );
    expect(() => plan(ACME, ['--no-check'])).toThrow(
      "--no-check skips a use run's success check. Pass --only use too.",
    );
  });
});

describe('agentpicks run --only use', () => {
  /** A phase's result as check.sh writes it, from a phase whose default steps and command all passed. */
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

  /**
   * A fake sandbox at the provider boundary: every command succeeds, and each check phase wrote a passing result, or
   * the after phase `after.result` with `after.output` in its logs and the agent's change `after.diff`. `answer` gives
   * a command another result; `baseline` is the baseline phase's result.
   */
  function sandbox(
    after?: { result: string; output: string; diff: string },
    answer?: (command: string) => SandboxExecResult | undefined,
    baseline = PASSED,
  ) {
    const commands: { command: string; env?: Record<string, string> }[] = [];
    const written = new Map<string, string>();
    const box: Sandbox & { imageDigest(): Promise<string> } = {
      id: 'use-test',
      imageDigest: async () => `sha256:${'c'.repeat(64)}`,
      async exec(command, options?: SandboxExecOptions) {
        commands.push({ command, env: options?.env });
        const answered = answer?.(command);
        if (answered) return answered;
        // A failing step's own output, from the default steps' log or the command's.
        const log =
          after && command.startsWith(`wc -c < ${checkDir('after')}/`);
        return {
          exitCode: 0,
          stdout: log ? `${after.output.length}\n${after.output}` : '',
          stderr: '',
        };
      },
      spawn: async () => {},
      writeFile: async (path, content) => {
        written.set(path, content);
      },
      readFile: async (path) =>
        path.endsWith('meta.json')
          ? '{"exitCode":0}'
          : after && path === `${checkDir('after')}/result.json`
            ? after.result
            : after && path.endsWith('/out/diff.patch')
              ? after.diff
              : path === `${checkDir('baseline')}/result.json`
                ? baseline
                : path === `${checkDir('after')}/result.json`
                  ? PASSED
                  : null,
      destroy: async () => {},
    };
    const ctx: CliContext & { lines: string[]; errors: string[] } = {
      ...context(),
      io: fakeHost({
        commands: { claude: '2.1.322 (Claude Code)' },
        env: { ANTHROPIC_API_KEY: 'sk-ant-test-secret-value' },
      }),
      docker: {
        version: async () => '29.9.2',
        platform: async () => 'linux/amd64',
        ...fakeImageDocker('linux/amd64'),
        provider: () => ({
          name: 'fake',
          create: async () => box,
          get: async () => box,
        }),
      },
    };
    const manifest = () => {
      const [line] = ctx.lines.filter((each) => each.includes('Bundle: '));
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
            : command === `bash ${CHECK_ROOT}/check.sh after`
              ? 'after'
              : command.includes('run-agent.sh')
                ? 'agent'
                : null,
        )
        .filter(Boolean);
    const agentEnv = () =>
      commands.find(({ command }) => command.includes('run-agent.sh'))?.env;
    return { ctx, written, manifest, order, agentEnv };
  }

  it('runs the check before the agent and after it, with early stop off, and records it in the manifest', async () => {
    writeSetup('acme', ACME);
    const run = sandbox();
    expect(
      await main(['run', 'acme', '--only', 'use', '--no-upload'], run.ctx),
      run.ctx.errors.join('\n'),
    ).toBe(0);
    expect(run.order()).toEqual(['baseline', 'agent', 'after']);
    expect(run.agentEnv()).not.toHaveProperty('EARLY_STOP_GRACE');
    // The after phase runs the setup's command after the test app's own steps, each under its own limit.
    const spec = JSON.parse(
      run.written.get(`${checkDir('after')}/check.json`)!,
    );
    expect(spec).toMatchObject({
      limitSec: SUCCESS_CHECK_LIMIT_SEC,
      custom: { command: COMMAND, limitSec: 120 },
    });
    expect(spec.steps).not.toContainEqual(
      expect.objectContaining({ command: COMMAND }),
    );
    // The stages in the order the work happens: the agent's changes are collected before the check runs on them.
    expect(
      run.ctx.lines.filter((line) =>
        /^ {2}(?:Checking|Running|Collecting) .*…$/.test(line),
      ),
    ).toEqual([
      '  Checking the test app before the agent starts…',
      expect.stringMatching(/^ {2}Running /),
      '  Collecting what the agent did…',
      '  Checking what the agent left…',
    ]);
    // The run ends with the check as results reads it, and how long it took.
    expect(run.ctx.lines).toContainEqual(
      expect.stringMatching(/^ {2}Check: passed \(\d+\.\d s\)$/),
    );
    const manifest = run.manifest();
    expect(manifest.request).toMatchObject({
      category: 'setup:acme',
      intent: 'use',
    });
    expect(manifest.check).toMatchObject({
      source: 'both',
      status: 'passed',
      baselineStatus: 'passed',
      customStatus: 'passed',
      customBaselineStatus: 'passed',
      timeLimitSec: SUCCESS_CHECK_LIMIT_SEC,
      customTimeLimitSec: 120,
    });

    const results = context();
    expect(await main(['results'], results)).toBe(0);
    expect(results.lines[0]).toMatch(/ CHECK$/);
    expect(results.lines[1]).toMatch(/ passed$/);
  });

  it("reads needs_key when the failing step names a missing variable the agent's change reads, as a hosted run does", async () => {
    writeSetup('acme', ACME);
    // The setup's command failed after the default steps passed.
    const commandFailed = JSON.stringify({
      ...PASSED_STEPS,
      custom: { status: 'failed', exitCode: 1, durationMs: 40, outputStart: 0 },
    });
    // A default step failed, its output's start unrecorded, beside a command that passed.
    const stepFailed = JSON.stringify({
      ...PASSED_STEPS,
      status: 'failed',
      exitCode: 1,
      failedStep: 'other',
      failedOutputStart: null,
      custom: COMMAND_PASSED,
    });
    const after = {
      output: 'Error: environment variable SENTRY_DSN is not set\n',
      diff: [
        'diff --git a/src/sentry.js b/src/sentry.js',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/src/sentry.js',
        '@@ -0,0 +1 @@',
        '+Sentry.init({ dsn: process.env.SENTRY_DSN });',
        '',
      ].join('\n'),
    };
    const wall = sandbox({ ...after, result: commandFailed });
    expect(
      await main(['run', 'acme', '--only', 'use', '--no-upload'], wall.ctx),
      wall.ctx.errors.join('\n'),
    ).toBe(0);
    expect(wall.manifest().check).toMatchObject({
      status: 'needs_key',
      failureKind: 'custom',
    });
    expect(wall.ctx.lines).toContainEqual(
      expect.stringMatching(/^ {2}Check: needs a key \(\d+\.\d s\)$/),
    );
    // With no recorded start the failing step's output isn't read, so the check reads failed.
    const unread = sandbox({ ...after, result: stepFailed });
    expect(
      await main(['run', 'acme', '--only', 'use', '--no-upload'], unread.ctx),
    ).toBe(0);
    expect(unread.manifest().check).toMatchObject({
      status: 'failed',
      failureKind: 'other',
    });
    expect(unread.ctx.lines).toContainEqual(
      expect.stringMatching(/^ {2}Check: failed \(\d+\.\d s\)$/),
    );
  });

  it('runs the agent but no after phase when the default baseline failed, as a hosted run does', async () => {
    writeSetup('acme', ACME);
    const failed = JSON.stringify({
      ...PASSED_STEPS,
      status: 'failed',
      exitCode: 1,
      failedStep: 'build',
      failedOutputStart: 0,
      custom: COMMAND_PASSED,
    });
    const run = sandbox(undefined, undefined, failed);
    expect(
      await main(['run', 'acme', '--only', 'use', '--no-upload'], run.ctx),
      run.ctx.errors.join('\n'),
    ).toBe(0);
    expect(run.order()).toEqual(['baseline', 'agent']);
    expect(run.ctx.lines).not.toContain('  Checking what the agent left…');
    expect(run.manifest().check).toMatchObject({
      status: 'baseline_failed',
      baselineStatus: 'failed',
      customStatus: null,
      customBaselineStatus: 'passed',
    });
  });

  it("starts the agent's deadline after the check before it, however long that check took", async () => {
    writeSetup('acme', ACME);
    let now = Date.now();
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const run = sandbox(undefined, (command) => {
      // A baseline check that took longer than the agent's whole deadline, then an agent that failed at once.
      if (command === `bash ${CHECK_ROOT}/check.sh baseline`)
        now += 6 * 60 * 60 * 1000;
      return command.includes('run-agent.sh')
        ? { exitCode: 1, stdout: '', stderr: '' }
        : undefined;
    });
    await main(['run', 'acme', '--only', 'use', '--no-upload'], run.ctx);
    const said = [...run.ctx.lines, ...run.ctx.errors].join('\n');
    expect(said).toContain('run-agent exit 1');
    expect(said).not.toContain('limit: deadline');
  });

  it('runs no check with --no-check, and results show it Unmeasured with why', async () => {
    writeSetup('acme', ACME);
    const run = sandbox();
    expect(
      await main(
        ['run', 'acme', '--only', 'use', '--no-check', '--no-upload'],
        run.ctx,
      ),
      run.ctx.errors.join('\n'),
    ).toBe(0);
    expect(run.order()).toEqual(['agent']);
    expect(run.agentEnv()).not.toHaveProperty('EARLY_STOP_GRACE');
    expect(run.manifest()).not.toHaveProperty('check');
    expect(run.ctx.lines).toContain('  Check: not run (--no-check)');
    const results = context();
    expect(await main(['results'], results)).toBe(0);
    expect(results.lines[1]).toMatch(/ Unmeasured$/);
    expect(results.lines.at(-1)).toMatch(
      /^[0-9a-f]{8}'s check is Unmeasured: no success check ran \(--no-check\)\.$/,
    );
  });

  it('asks the add request with early stop on and no check without --only', async () => {
    writeSetup('acme', ACME);
    const run = sandbox();
    expect(
      await main(['run', 'acme', '--no-upload'], run.ctx),
      run.ctx.errors.join('\n'),
    ).toBe(0);
    expect(run.order()).toEqual(['agent']);
    expect(run.agentEnv()).toMatchObject({ EARLY_STOP_GRACE: '60' });
    expect(run.manifest()).not.toHaveProperty('check');
    expect(run.ctx.lines.some((line) => line.includes('Check:'))).toBe(false);
    expect(run.manifest().request.intent).toBe('add');
    const results = context();
    expect(await main(['results'], results)).toBe(0);
    expect(results.lines[0]).not.toContain('CHECK');
  });
});

describe('a DevTune setup with a use request', () => {
  /** DevTune's copy of error-tracking, holding a use request and a check command. */
  const HELD = {
    id: 'a0000000-0000-4000-8000-000000000001',
    category_slug: 'error-tracking',
    name: 'Error tracking',
    kind: 'category',
    source_category_slug: 'error-tracking',
    snapshot_digest: 'a'.repeat(64),
    requests: {
      ...Object.fromEntries(
        findCategoryRequests('error-tracking')!.prompts.map((prompt) => [
          prompt.intent,
          prompt.text,
        ]),
      ),
      use: USE,
    },
    tools: [],
    own_tool_key: 'sentry',
    competitor_tool_keys: [],
    environments: [
      { id: 'e0000000-0000-4000-8000-000000000002', slug: 'express' },
    ],
    agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
    building_blocks: null,
    check: { default: true, command: 'npm run check:sentry', timeout: 60 },
  };
  const signedIn = () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    return {
      ...context(),
      io: fakeHost({
        env: {
          DEVTUNE_API_KEY: TARGET.apiKey,
          DEVTUNE_PROJECT_ID: TARGET.projectId,
          DEVTUNE_API_BASE_URL: TARGET.baseUrl,
        },
      }),
    };
  };

  it("refuses run --only use with no file here, since a use run's check command runs only from a file in your repository", async () => {
    const ctx = signedIn();
    expect(await main(['run', 'error-tracking', '--only', 'use'], ctx)).toBe(1);
    expect(ctx.errors.join('\n')).toContain(
      "--only use runs a setup's use request and check command only from a setup file in your repository. Run agentpicks pull error-tracking to write a setup file",
    );
  });

  it('pulls both into the file, naming no version since 0.5.0 is older than the previous minor release', async () => {
    const ctx = signedIn();
    expect(
      await main(['pull', 'error-tracking'], ctx),
      ctx.errors.join('\n'),
    ).toBe(0);
    expect(ctx.lines.at(-1)).toBe(
      'Pulled DevTune setup error-tracking to agentpicks/error-tracking.yaml.',
    );
    const pulled = checkSetupText(
      join(cwd, 'agentpicks', 'error-tracking.yaml'),
      readFileSync(join(cwd, 'agentpicks', 'error-tracking.yaml'), 'utf8'),
    );
    expect(pulled.content).toMatchObject({
      requests: { use: USE },
      check: { command: 'npm run check:sentry', timeout: 60 },
    });
  });
});

describe('drafting a use request', () => {
  it("names the tool after the add request's first clause when a list follows it, else at its end", () => {
    expect(
      draftUseRequest(
        'Add payments to this app: checkout and a receipt page.',
        ['Stripe'],
      ),
    ).toBe(
      'Add payments to this app with Stripe: checkout and a receipt page.',
    );
    expect(
      draftUseRequest('Add a contact form that emails the site owner.', [
        'Resend',
      ]),
    ).toBe('Add a contact form that emails the site owner with Resend.');
    // A colon with no space after it, as in a port, isn't a clause's end.
    expect(
      draftUseRequest('Add a status page served at localhost:3000', ['Acme']),
    ).toBe('Add a status page served at localhost:3000 with Acme.');
  });

  it("drafts with a catalogue tool's display name, or that name without its domain ending when it reads as a link", () => {
    const add = findCategoryRequests('authentication')!.prompts[0].text;
    expect(toolNames('better-auth')).toEqual(['Better Auth']);
    expect(draftUseRequest(add, toolNames('better-auth'))).toMatch(
      /^Add authentication to this app with Better Auth: /,
    );
    expect(toolNames('highlight')).toEqual(['Highlight']);
    // A name refused either way is left out, and one that reads the same either way is given once.
    expect(requestToolNames(['Acme.io', 'Acme', 'ACME_CLOUD'])).toEqual([
      'Acme',
    ]);
    expect(
      problems(
        'from: error-tracking\ntools:\n  own: highlight\nrequests:\n  use: Add error tracking to this app.\n',
      ),
    ).toEqual([
      'requests.use: It doesn\'t name Highlight.io, your tool (tools.own). Name it, such as "Add this with Highlight".',
    ]);
    expect(
      draftUseRequest(
        findCategoryRequests('error-tracking')!.prompts[0].text,
        toolNames('highlight'),
      ),
    ).toMatch(/^Add error tracking to this app with Highlight\b/);
  });

  it("drafts a use request for every catalogue tool, from its category's add request, that validate passes", () => {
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
});
