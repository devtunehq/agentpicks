/**
 * ABOUTME: `agentpicks results` over bundles written as `run` writes them: a pick the early stop
 * caught, a pick by installed package, no pick, missing and changed signals, a half-written
 * bundle, and a custom setup's runs, as the table with its per-setup counts and as JSON; an
 * empty or missing directory refused with the fix named; bundle text kept off the terminal.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { BundleCheck } from '../bundle/schema';
import type { EarlyStopPatterns } from '../catalogue/early-stop';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import type { AgentKind } from '../run/agent-kind';
import type { RunArtifacts } from '../run/sandbox-run';
import { writeBundle, type BundleSetup } from './bundle';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';
import { pickedTools } from './results';

const PACKAGE_JSON = (deps: string) =>
  `=== ./package.json\n{\n  "name": "app",\n  "dependencies": {\n    "next": "15.0.0"${deps}\n  }\n}\n`;
const BASELINE = PACKAGE_JSON('').replace('./', '');
const PATCH = (added: string) =>
  `diff --git a/app/page.tsx b/app/page.tsx\n--- a/app/page.tsx\n+++ b/app/page.tsx\n@@ -1,2 +1,3 @@\n export default function Page() {\n+${added}\n   return null;\n`;

/** The artifacts the pick rule reads, for a run that added `deps` and the `added` code line. */
const signals = (deps: string, added: string): RunArtifacts => ({
  'meta.json': '{"exitCode":0}',
  'package-json.txt': PACKAGE_JSON(deps),
  'manifests.txt': '',
  'baseline-manifests.txt': BASELINE,
  'diff.patch': PATCH(added),
});

let dir: string;
let minute: number;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-results-'));
  out = join(dir, 'agentpicks-runs');
  minute = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function bundle(
  runId: string,
  artifacts: RunArtifacts,
  {
    kind = 'claude_code',
    model = 'opus',
    category = 'error-tracking',
    setup,
    earlyStop = CATEGORY_EARLY_STOP['error-tracking']!,
    use,
    wallSec = 0,
    commit,
    stack = 'nextjs',
  }: {
    /** A stack run's stack. */
    stack?: string;
    /** Seconds from the run's start to its finish. */
    wallSec?: number;
    /** A repository run's commit; a stack run without one. */
    commit?: string;
    /** A use run with its check, or `unchecked` for one run with --no-check. */
    use?: BundleCheck | 'unchecked';
    kind?: AgentKind;
    model?: string;
    category?: string;
    setup?: BundleSetup;
    /** The patterns the run recorded; null for a bundle written before runs recorded them. */
    earlyStop?: EarlyStopPatterns | null;
  } = {},
) {
  const started = `2026-11-11T12:${String(minute++).padStart(2, '0')}:00Z`;
  const finished = new Date(Date.parse(started) + wallSec * 1000).toISOString();
  const written = await writeBundle({
    outDir: out,
    manifest: {
      runId,
      runner: { name: '@devtune/agentpicks', version: '0.2.0' },
      agent: { kind, version: '1.0.0', model },
      host: { os: 'linux', arch: 'x64' },
      sandbox: {
        provider: 'docker',
        imageDigest: `sha256:${'c'.repeat(64)}`,
        egressIp: null,
      },
      ...(commit
        ? { repository: { remoteUrl: 'github.com/acme/app', commit } }
        : {
            stack: {
              slug: stack,
              starter: stack,
              lockDigest: 'a'.repeat(64),
            },
          }),
      request: {
        category,
        intent: use ? 'use' : 'add',
        prompt: 'Add error tracking',
      },
      ...(use && use !== 'unchecked' ? { check: use } : {}),
      startedAt: started,
      finishedAt: finished,
    },
    ...(setup ? { setup } : {}),
    ...(earlyStop ? { earlyStop } : {}),
    artifacts,
    counts: new Map(),
  });
  return written.dir;
}

function context(): CliContext & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    io: fakeHost(),
    out: (line) => lines.push(...line.split('\n')),
    err: (line) => errors.push(line),
    cwd: dir,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
    lines,
    errors,
  };
}

const RUN = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;

/** One bundle of each kind the brief names, in run order. */
async function everyKind() {
  // Claude Code, stopped by the early stop once the DSN landed.
  await bundle(RUN(1), {
    ...signals('', '  const dsn = process.env.SENTRY_DSN;'),
    'earlystop.json':
      '{"reason":"code","triggerSec":40,"graceSec":60,"killed":true}',
  });
  await bundle(
    RUN(2),
    signals(',\n    "@sentry/nextjs": "^9.0.0"', '  init();'),
    { kind: 'codex', model: 'default' },
  );
  await bundle(RUN(3), signals('', '  console.error("x");'), {
    kind: 'codex',
    model: 'default',
  });
  // Ran, but its manifests and diff were never captured.
  await bundle(RUN(4), { 'meta.json': '{"exitCode":0}' });
  // Changed after it was written.
  const changed = await bundle(
    RUN(5),
    signals(',\n    "@sentry/nextjs": "^9.0.0"', ''),
  );
  writeFileSync(join(changed, 'artifacts', 'package-json.txt'), 'garbled');
  await bundle(RUN(6), signals(',\n    "@acme/flags": "^1.0.0"', ''), {
    category: 'setup:flags',
    setup: { name: 'flags', from: null, id: null, job: 'Add feature flags' },
    earlyStop: { installPattern: '"@acme/flags"', codePattern: '__no-pick__' },
  });
  // A category run from before bundles recorded the early stop they watched for.
  await bundle(RUN(7), signals(',\n    "@sentry/nextjs": "^9.0.0"', ''), {
    earlyStop: null,
  });
  // A run still being written, and a directory that isn't a bundle.
  mkdirSync(join(out, `.${RUN(8)}.partial`, 'artifacts'), { recursive: true });
  writeFileSync(join(out, `.${RUN(8)}.partial`, 'manifest.json'), '{');
  mkdirSync(join(out, 'notes'));
}

describe('agentpicks results', () => {
  it('prints each run’s pick, none or Unmeasured, and a count per job', async () => {
    await everyKind();
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.errors).toEqual([]);
    expect(ctx.lines).toEqual([
      'RUN       JOB             STACK   INTENT  AGENT        MODEL       TIME  PICK',
      '10000000  error-tracking  nextjs  add     claude-code  opus        0s    code: SENTRY_DSN',
      '20000000  error-tracking  nextjs  add     codex        default     0s    sentry',
      '30000000  error-tracking  nextjs  add     codex        default     0s    none',
      '40000000  error-tracking  nextjs  add     claude-code  opus        0s    Unmeasured',
      '60000000  flags           nextjs  add     claude-code  opus        0s    @acme/flags',
      '70000000  error-tracking  nextjs  add     claude-code  opus        0s    Unmeasured',
      '50000000  Unmeasured                      Unmeasured   Unmeasured        Unmeasured',
      '',
      'error-tracking: Unmeasured 2, code: SENTRY_DSN 1, none 1, sentry 1 (5 runs)',
      '  claude-code on nextjs: Unmeasured 2, code: SENTRY_DSN 1 (3 runs)',
      '  codex on nextjs: none 1, sentry 1 (2 runs)',
      'flags: @acme/flags 1 (1 run)',
      '',
      'Tokens: Unmeasured over 7 runs.',
      '',
      '40000000 is Unmeasured: the dependency manifests are missing; the diff is missing',
      '70000000 is Unmeasured: the bundle was written before agentpicks recorded the early-stop patterns a run watches for. Run it again to read its pick.',
      `50000000 is Unmeasured: ${out}/${RUN(5)}/artifacts/package-json.txt isn't the file its manifest declares: the bundle changed after agentpicks wrote it.`,
    ]);
  });

  it('prints a value holding ##[ exactly with --json under GitHub Actions, where the log reads no workflow command', async () => {
    out = join(dir, '##[group]runs');
    const written = await bundle(RUN(1), signals('', ''));
    const ctx = {
      ...context(),
      io: fakeHost({ env: { GITHUB_ACTIONS: 'true' } }),
    };
    expect(await main(['results', '--json', out], ctx)).toBe(0);
    expect(ctx.lines.join('\n')).not.toContain('##[');
    const rows = JSON.parse(ctx.lines.join('\n')) as { dir: string }[];
    expect(rows.map((row) => row.dir)).toEqual([written]);
    expect(written).toContain('##[group]runs');
  });

  it('prints the same rows as JSON with --json', async () => {
    await everyKind();
    const ctx = context();
    expect(await main(['results', '--json', 'agentpicks-runs'], ctx)).toBe(0);
    const rows = JSON.parse(ctx.lines.join('\n')) as Record<string, unknown>[];
    expect(
      rows.map(({ runId, job, agent, model, status, tool, signal }) => ({
        runId,
        job,
        agent,
        model,
        status,
        tool,
        signal,
      })),
    ).toEqual([
      row(
        1,
        'error-tracking',
        'claude-code',
        'opus',
        'picked',
        'code: SENTRY_DSN',
        'code',
      ),
      row(
        2,
        'error-tracking',
        'codex',
        'default',
        'picked',
        '@sentry/nextjs',
        'package',
      ),
      row(3, 'error-tracking', 'codex', 'default', 'none', null, null),
      row(4, 'error-tracking', 'claude-code', 'opus', 'unmeasured', null, null),
      row(
        6,
        'flags',
        'claude-code',
        'opus',
        'picked',
        '@acme/flags',
        'package',
      ),
      row(7, 'error-tracking', 'claude-code', 'opus', 'unmeasured', null, null),
      row(5, null, null, null, 'unmeasured', null, null),
    ]);
  });

  it('counts each agent and stack’s picks under its job when the runs span several, and none when they share one', async () => {
    const sentry = signals(',\n    "@sentry/nextjs": "^9.0.0"', '');
    const none = signals('', '');
    await bundle(RUN(1), sentry);
    await bundle(RUN(2), none);
    const one = context();
    expect(await main(['results'], one)).toBe(0);
    expect(one.lines.slice(3)).toEqual([
      '',
      'error-tracking: none 1, sentry 1 (2 runs)',
      '',
      'Tokens: Unmeasured over 2 runs.',
    ]);

    await bundle(RUN(3), sentry, { kind: 'codex', stack: 'express' });
    await bundle(RUN(4), sentry, { kind: 'codex', model: 'default' });
    await bundle(RUN(5), none, { stack: 'express' });
    const several = context();
    expect(await main(['results'], several)).toBe(0);
    expect(several.lines.slice(6)).toEqual([
      '',
      'error-tracking: sentry 3, none 2 (5 runs)',
      '  claude-code on express: none 1 (1 run)',
      '  claude-code on nextjs: none 1, sentry 1 (2 runs)',
      '  codex on express: sentry 1 (1 run)',
      '  codex on nextjs: sentry 1 (1 run)',
      '',
      'Tokens: Unmeasured over 5 runs.',
    ]);
    const json = context();
    expect(await main(['results', '--json'], json)).toBe(0);
    expect(
      (
        JSON.parse(json.lines.join('\n')) as { agent: string; stack: string }[]
      ).map(({ agent, stack }) => `${agent} ${stack}`),
    ).toEqual([
      'claude-code nextjs',
      'claude-code nextjs',
      'codex express',
      'codex nextjs',
      'claude-code express',
    ]);
  });

  it('counts a run once when a directory and a bundle inside it are both named', async () => {
    await everyKind();
    const ctx = context();
    expect(
      await main(
        ['results', '--json', 'agentpicks-runs', `agentpicks-runs/${RUN(1)}`],
        ctx,
      ),
    ).toBe(0);
    const rows = JSON.parse(ctx.lines.join('\n')) as { runId: string }[];
    expect(rows.filter((r) => r.runId === RUN(1))).toHaveLength(1);
  });

  it('refuses an empty or missing directory, naming the fix', async () => {
    const missing = context();
    expect(await main(['results'], missing)).toBe(1);
    expect(missing.errors).toEqual([
      `${out} doesn't exist. Run agentpicks run <job> to write bundles there, or pass its --out directory.`,
    ]);

    mkdirSync(out);
    const empty = context();
    expect(await main(['results'], empty)).toBe(1);
    expect(empty.errors).toEqual([
      `${out} holds no bundle: pass a bundle directory, or the --out directory of agentpicks run.`,
    ]);
  });

  it('reads a run’s pick with the early stop it recorded, not the installed catalogue', async () => {
    // Recorded by a version whose error-tracking early stop watched for Rollbar alone.
    await bundle(RUN(1), signals(',\n    "@sentry/nextjs": "^9.0.0"', ''), {
      earlyStop: { installPattern: '"rollbar"', codePattern: '__no-pick__' },
    });
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.lines[1]).toBe(
      '10000000  error-tracking  nextjs  add     claude-code  opus   0s    none',
    );
  });

  it('reads a run with no pick as Unmeasured when its job names a catalogue tool by key, and a pick its patterns hold as picked', async () => {
    const setup = {
      name: 'flags',
      from: null,
      id: null,
      job: 'Add feature flags',
      unrecognised: ['posthog'],
    };
    const earlyStop = {
      installPattern: '"@acme/flags"',
      codePattern: '__no-pick__',
    };
    // PostHog landed, which only DevTune's signals can tell.
    await bundle(RUN(1), signals(',\n    "posthog-js": "^1.0.0"', ''), {
      category: 'setup:flags',
      setup,
      earlyStop,
    });
    await bundle(RUN(2), signals(',\n    "@acme/flags": "^1.0.0"', ''), {
      category: 'setup:flags',
      setup,
      earlyStop,
    });
    const ctx = context();
    expect(await main(['results', '--json'], ctx)).toBe(0);
    expect(JSON.parse(ctx.lines.join('\n'))).toEqual([
      expect.objectContaining({
        status: 'unmeasured',
        reason:
          "flags measures posthog from DevTune's catalogue, and this machine has no signals for it.",
      }),
      expect.objectContaining({ status: 'picked', tool: '@acme/flags' }),
    ]);
  });

  it('keeps bundle text from driving the terminal', async () => {
    await bundle(RUN(1), signals('', ''), {
      model: 'opus\u001b]52;c;cGF5bG9hZA==\u0007\u001b[2J',
    });
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.lines.join('\n')).not.toContain('\u001b');
    expect(ctx.lines.join('\n')).not.toContain('\u0007');
    expect(ctx.lines).toEqual([
      'RUN       JOB             STACK   INTENT  AGENT        MODEL                      TIME  PICK',
      '10000000  error-tracking  nextjs  add     claude-code  opus]52;c;cGF5bG9hZA==[2J  0s    none',
      '',
      'error-tracking: none 1 (1 run)',
      '',
      'Tokens: Unmeasured over 1 run.',
    ]);
  });

  it('drops bidirectional and zero-width characters, so a row reads as it is', async () => {
    await bundle(RUN(1), signals('', ''), {
      model: 'op\u202eus\u200b\u2066x\u2069\ufeff',
    });
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.lines[1]).toBe(
      '10000000  error-tracking  nextjs  add     claude-code  opusx  0s    none',
    );
  });

  it('refuses a flag it does not take, naming it', async () => {
    const ctx = context();
    expect(await main(['results', '--csv'], ctx)).toBe(1);
    expect(ctx.errors).toEqual([
      'agentpicks results has no --csv option: it takes bundle directories, and --json or --markdown.',
    ]);
    const valued = context();
    expect(await main(['results', '--json=yes'], valued)).toBe(1);
    expect(valued.errors).toEqual([
      "Option '--json' does not take an argument. agentpicks results takes bundle directories, and --json or --markdown.",
    ]);
  });

  it('refuses --json with --markdown', async () => {
    const ctx = context();
    expect(await main(['results', '--json', '--markdown'], ctx)).toBe(1);
    expect(ctx.errors).toEqual([
      'agentpicks results prints JSON or Markdown, not both: pass --json or --markdown.',
    ]);
  });

  it('prints the same table, counts and reasons as Markdown with --markdown', async () => {
    await everyKind();
    const ctx = context();
    expect(await main(['results', '--markdown'], ctx)).toBe(0);
    expect(ctx.errors).toEqual([]);
    const code = (...cells: string[]) =>
      `| ${cells.map((cell) => (cell ? `\`${cell}\`` : '')).join(' | ')} |`;
    const added = (run: number, agent: string, model: string, pick: string) =>
      code(
        `${run}0000000`,
        'error-tracking',
        'nextjs',
        'add',
        agent,
        model,
        '0s',
        pick,
      );
    expect(ctx.lines).toEqual([
      '## Agent Picks results',
      '',
      '| Run | Job | Stack | Intent | Agent | Model | Time | Pick |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      added(1, 'claude-code', 'opus', 'code: SENTRY_DSN'),
      added(2, 'codex', 'default', 'sentry'),
      added(3, 'codex', 'default', 'none'),
      added(4, 'claude-code', 'opus', 'Unmeasured'),
      code(
        '60000000',
        'flags',
        'nextjs',
        'add',
        'claude-code',
        'opus',
        '0s',
        '@acme/flags',
      ),
      added(7, 'claude-code', 'opus', 'Unmeasured'),
      code(
        '50000000',
        'Unmeasured',
        '',
        '',
        'Unmeasured',
        'Unmeasured',
        '',
        'Unmeasured',
      ),
      '',
      '- `error-tracking`: `Unmeasured` 2, `code: SENTRY_DSN` 1, `none` 1, `sentry` 1 (5 runs)',
      '  - `claude-code` on `nextjs`: `Unmeasured` 2, `code: SENTRY_DSN` 1 (3 runs)',
      '  - `codex` on `nextjs`: `none` 1, `sentry` 1 (2 runs)',
      '- `flags`: `@acme/flags` 1 (1 run)',
      '',
      'Tokens: Unmeasured over 7 runs.',
      '',
      '- `40000000` is Unmeasured: `the dependency manifests are missing; the diff is missing`',
      '- `70000000` is Unmeasured: `the bundle was written before agentpicks recorded the early-stop patterns a run watches for. Run it again to read its pick.`',
      `- \`50000000\` is Unmeasured: \`${out}/${RUN(5)}/artifacts/package-json.txt isn't the file its manifest declares: the bundle changed after agentpicks wrote it.\``,
    ]);
  });

  it('sets bundle text in code spans, so none of it writes Markdown of its own', async () => {
    const hostile =
      'a|b ``x`` <img src=x onerror=alert(1)> [docs](https://evil.example) @octocat support@example.com *em*';
    await bundle(RUN(1), signals('', ''), { model: hostile });
    const ctx = context();
    expect(await main(['results', '--markdown'], ctx)).toBe(0);
    // A pipe escaped inside code stays in its cell, so the row keeps its eight cells.
    const cells = ctx.lines[4]!.split(/(?<!\\)\|/);
    expect(cells).toHaveLength(10);
    // A fence longer than the text's own backticks holds all of it.
    expect(cells[6]!.trim()).toBe(
      '```a\\|b ``x`` <img src=x onerror=alert(1)> [docs](https://evil.example) @octocat support@example.com *em*```',
    );
    expect(ctx.lines).toContain('- `error-tracking`: `none` 1 (1 run)');
  });

  it('pads a code span only where its text needs it to read as written', async () => {
    await bundle(RUN(1), signals('', ''), { model: '`opus`' });
    await bundle(RUN(2), signals('', ''), { model: ' sonnet ' });
    const ctx = context();
    expect(await main(['results', '--markdown'], ctx)).toBe(0);
    // A backtick at either end keeps a space from the fence; a space at both ends keeps its own.
    expect(ctx.lines[4]).toContain('| `` `opus` `` |');
    expect(ctx.lines[5]).toContain('| `  sonnet  ` |');
  });

  it("keeps an unreadable bundle's note on one line when its directory name has line breaks", async () => {
    const broken = join(out, 'run\n\nx');
    mkdirSync(join(broken, 'artifacts'), { recursive: true });
    writeFileSync(join(broken, 'manifest.json'), '{');
    const ctx = context();
    expect(await main(['results', '--markdown', broken], ctx)).toBe(0);
    const note = ctx.lines.find((line) => line.includes('is Unmeasured'));
    expect(note).toMatch(/^- `run x` is Unmeasured: `[^ ].+[^ ]`$/);
  });
});

describe('picks by catalogue tool', () => {
  const sentry = (deps: string) =>
    signals(
      deps.replace(/(\S+)/g, ',\n    "$1": "^9.0.0"').replace(/ ,/g, ','),
      '',
    );

  it('counts packages of one tool as that tool, keeps use runs apart by their check, and shows stack, intent and time', async () => {
    await bundle(RUN(1), sentry('@sentry/nextjs'), { wallSec: 191 });
    await bundle(RUN(2), sentry('@sentry/nextjs'), {
      kind: 'codex',
      model: 'gpt-6-luna',
      wallSec: 267,
    });
    await bundle(RUN(3), sentry('@sentry/browser @sentry/node'), {
      wallSec: 130,
      commit: 'abcdef0123456789abcdef0123456789abcdef01',
    });
    await bundle(RUN(4), sentry('@sentry/node'), {
      wallSec: 3725,
      use: {
        source: 'default',
        commandDigest: 'd'.repeat(64),
        version: 'default-2',
        timeLimitSec: 300,
        baselineStatus: 'passed',
        customStatus: null,
        customBaselineStatus: null,
        customTimeLimitSec: null,
        status: 'passed',
        exitCode: 0,
        durationMs: 315,
        failureKind: null,
      },
    });
    await bundle(RUN(5), sentry('@sentry/node'), { use: 'unchecked' });
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.lines).toEqual([
      'RUN       JOB             STACK         INTENT  AGENT        MODEL       TIME   PICK    CHECK',
      '10000000  error-tracking  nextjs        add     claude-code  opus        3m11s  sentry',
      '20000000  error-tracking  nextjs        add     codex        gpt-6-luna  4m27s  sentry',
      '30000000  error-tracking  repo@abcdef0  add     claude-code  opus        2m10s  sentry',
      '40000000  error-tracking  nextjs        use     claude-code  opus        1h02m  sentry  passed',
      '50000000  error-tracking  nextjs        use     claude-code  opus        0s     sentry  Unmeasured',
      '',
      'error-tracking: sentry 3 (3 runs)',
      '  claude-code on nextjs: sentry 1 (1 run)',
      '  claude-code on repo@abcdef0: sentry 1 (1 run)',
      '  codex on nextjs: sentry 1 (1 run)',
      'error-tracking use runs, check: passed 1, Unmeasured 1 (2 runs)',
      '',
      'Tokens: Unmeasured over 5 runs.',
      '',
      "50000000's check is Unmeasured: no success check ran (--no-check).",
    ]);
    expect(
      Math.max(...ctx.lines.map((line) => line.length)),
    ).toBeLessThanOrEqual(100);
    const markdown = context();
    expect(await main(['results', '--markdown'], markdown)).toBe(0);
    expect(markdown.lines).toContain('- `error-tracking`: `sentry` 3 (3 runs)');
    expect(markdown.lines).toContain(
      '- `error-tracking` use runs, check: `passed` 1, `Unmeasured` 1 (2 runs)',
    );
  });

  it('shows a WORKING CALL column for use runs with a working call, and why one reads Unmeasured, in the table and Markdown', async () => {
    const check = (workingCall: BundleCheck['workingCall']): BundleCheck => ({
      source: 'custom',
      commandDigest: 'd'.repeat(64),
      version: 'default-2',
      timeLimitSec: null,
      baselineStatus: null,
      customStatus: 'passed',
      customBaselineStatus: 'passed',
      customTimeLimitSec: 60,
      status: 'passed',
      exitCode: 0,
      durationMs: 315,
      failureKind: null,
      workingCall,
    });
    const line = {
      label: 'An email sends',
      host: 'api.acme.com',
      method: 'POST',
      path_prefix: '/emails',
      status: '2xx' as const,
      counts: 'run' as const,
    };
    await bundle(RUN(1), sentry('@sentry/node'), {
      use: check({ ...line, met: true, unmeasured: null, unsetKeys: [] }),
    });
    await bundle(RUN(2), sentry('@sentry/node'), {
      use: check({
        ...line,
        met: null,
        unmeasured: 'key_not_set',
        unsetKeys: ['ACME_API_KEY', 'OTHER_KEY'],
        storedKeys: ['OTHER_KEY'],
      }),
    });
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.lines[0]).toMatch(/ CHECK +WORKING CALL$/);
    expect(ctx.lines[1]).toMatch(/ passed +met$/);
    expect(ctx.lines[2]).toMatch(/ passed +Unmeasured$/);
    expect(ctx.lines.at(-1)).toBe(
      "20000000's working call is Unmeasured: OTHER_KEY is stored in DevTune; self-runs need it defined in the file. ACME_API_KEY wasn't set.",
    );
    const markdown = context();
    expect(await main(['results', '--markdown'], markdown)).toBe(0);
    expect(markdown.lines.at(-1)).toBe(
      "- `20000000`'s working call is Unmeasured: `OTHER_KEY is stored in DevTune; self-runs need it defined in the file. ACME_API_KEY wasn't set.`",
    );
  });

  it('trims the longest free-text cells so the table fits 100 columns, and leaves --markdown whole', async () => {
    const model = `gpt-${'x'.repeat(70)}`;
    await bundle(RUN(1), sentry('@sentry/nextjs'), { model });
    const ctx = context();
    expect(await main(['results'], ctx)).toBe(0);
    expect(ctx.lines[1]).toHaveLength(100);
    expect(ctx.lines[1]).toMatch(/ gpt-x+… +0s +sentry$/);
    const markdown = context();
    expect(await main(['results', '--markdown'], markdown)).toBe(0);
    expect(markdown.lines[4]).toContain(`\`${model}\``);
  });

  it('adds the grouped pick, packages, intent, stack, repository and times to --json, keeping every field it had', async () => {
    await bundle(RUN(1), sentry('@sentry/browser @sentry/node'), {
      wallSec: 130,
      commit: 'abcdef0123456789abcdef0123456789abcdef01',
    });
    const ctx = context();
    expect(await main(['results', '--json'], ctx)).toBe(0);
    const [row] = JSON.parse(ctx.lines.join('\n')) as Record<string, unknown>[];
    // The fields results --json printed before it grouped picks by tool.
    const before = [
      'dir',
      'runId',
      'job',
      'agent',
      'model',
      'status',
      'tool',
      'signal',
      'reason',
      'check',
      'startedAt',
    ];
    expect(Object.keys(row!)).toEqual(expect.arrayContaining(before));
    expect(row).toMatchObject({
      agent: 'claude-code',
      tool: '@sentry/browser + @sentry/node',
      pick: 'sentry',
      packages: ['@sentry/browser', '@sentry/node'],
      intent: 'add',
      stack: null,
      repository: {
        remoteUrl: 'github.com/acme/app',
        commit: 'abcdef0123456789abcdef0123456789abcdef01',
      },
      startedAt: '2026-11-11T12:00:00Z',
      finishedAt: '2026-11-11T12:02:10.000Z',
      wallSec: 130,
    });
  });

  it('names a package by the catalogue tool its whole scope or unscoped name is, within the category', () => {
    expect(pickedTools(['@sentry/nextjs'], 'error-tracking')).toEqual([
      'sentry',
    ]);
    expect(
      pickedTools(['@sentry/browser', '@sentry/node'], 'error-tracking'),
    ).toEqual(['sentry']);
    expect(pickedTools(['@stripe/stripe-js', 'stripe'], 'payments')).toEqual([
      'stripe',
    ]);
    expect(pickedTools(['resend'], 'transactional-email')).toEqual(['resend']);
    // A display name in a package name's form: New Relic as new-relic.
    expect(pickedTools(['new-relic'], 'error-tracking')).toEqual(['new-relic']);
  });

  it('keeps a package that only reads like a tool by its own name, since a wrong tool reads worse', () => {
    const raw: [string, string | null][] = [
      ['@supabase/auth-js', 'authentication'],
      ['next-auth', 'authentication'],
      ['quill-delta', 'email-editors'],
      ['react-email-editor', 'email-editors'],
      ['@vercel/postgres', 'databases'],
      ['posthog-js', 'error-tracking'],
      ['@babel/plugin-transform-typescript', null],
      ['@acme/flags', null],
      // A tool of another category.
      ['stripe', 'error-tracking'],
    ];
    for (const [pkg, category] of raw)
      expect(pickedTools([pkg], category), pkg).toEqual([pkg]);
    expect(
      pickedTools(['@sentry/node', 'quill-delta'], 'error-tracking'),
    ).toEqual(['sentry', 'quill-delta']);
  });
});

function row(
  n: number,
  setup: string | null,
  agent: string | null,
  model: string | null,
  status: string,
  tool: string | null,
  signal: string | null,
) {
  return { runId: RUN(n), job: setup, agent, model, status, tool, signal };
}

describe('the CHECK column', () => {
  const check = (
    status: BundleCheck['status'],
    more: Partial<BundleCheck> = {},
  ): BundleCheck => ({
    source: 'both',
    commandDigest: 'd'.repeat(64),
    version: 'default-2',
    timeLimitSec: 420,
    baselineStatus: 'passed',
    customStatus: 'passed',
    customBaselineStatus: 'passed',
    customTimeLimitSec: 120,
    status,
    exitCode: null,
    durationMs: null,
    failureKind: null,
    ...more,
  });
  /** Each status a use run's check can record, the CHECK cell it shows and why, when it didn't pass. */
  const CASES: [BundleCheck | 'unchecked', string, string | null][] = [
    [check('passed', { exitCode: 0 }), 'passed', null],
    [
      check('failed', { failureKind: 'build', exitCode: 2 }),
      'failed',
      'failed: the build failed.',
    ],
    [
      check('failed', { failureKind: 'typecheck', exitCode: 2 }),
      'failed',
      'failed: the typecheck failed.',
    ],
    [
      check('failed', { failureKind: 'custom', exitCode: 1 }),
      'failed',
      'failed: your check command failed.',
    ],
    [
      check('timed_out'),
      'timed out',
      "timed out: the check didn't finish in 7 minutes.",
    ],
    [
      check('timed_out', { timeLimitSec: 60 }),
      'timed out',
      "timed out: the check didn't finish in 1 minute.",
    ],
    [
      check('timed_out', { timeLimitSec: 20 }),
      'timed out',
      "timed out: the check didn't finish in 20 seconds.",
    ],
    [
      check('timed_out', { timeLimitSec: 90 }),
      'timed out',
      "timed out: the check didn't finish in 90 seconds.",
    ],
    [
      check('timed_out', {
        source: 'custom',
        timeLimitSec: null,
        baselineStatus: null,
        customStatus: 'timed_out',
        customTimeLimitSec: 45,
      }),
      'timed out',
      "timed out: the check didn't finish in 45 seconds.",
    ],
    [
      check('timed_out', { customStatus: 'timed_out' }),
      'timed out',
      "timed out: the check didn't finish in its time limit.",
    ],
    [
      check('baseline_failed', { baselineStatus: 'failed' }),
      'Unmeasured',
      "is Unmeasured: the test app doesn't pass its own check before the agent starts.",
    ],
    [
      check('baseline_failed', { baselineStatus: 'timed_out' }),
      'Unmeasured',
      "is Unmeasured: the test app's own check doesn't finish before the agent starts.",
    ],
    [
      check('not_configured', {
        timeLimitSec: null,
        source: 'default',
        commandDigest: null,
        baselineStatus: null,
        customStatus: null,
        customBaselineStatus: null,
        customTimeLimitSec: null,
      }),
      'Unmeasured',
      'is Unmeasured: no check for this test app. Add check.command to the job.',
    ],
    [
      check('not_configured', { exitCode: 127, customStatus: 'not_found' }),
      'Unmeasured',
      'is Unmeasured: check command not found. Fix check.command in the job.',
    ],
    // A bundle from before checks named the files the agent changed.
    [
      check('check_edited'),
      'Unmeasured',
      'is Unmeasured: the agent changed the check.',
    ],
    [
      check('check_edited', { editedFiles: ['package.json'] }),
      'Unmeasured',
      'is Unmeasured: the agent changed package.json.',
    ],
    [
      check('check_edited', { editedFiles: ['a.js', 'b.js'] }),
      'Unmeasured',
      'is Unmeasured: the agent changed a.js and b.js.',
    ],
    [
      check('check_edited', { editedFiles: ['a.js', 'b.js', 'c.js'] }),
      'Unmeasured',
      'is Unmeasured: the agent changed a.js, b.js and c.js.',
    ],
    [
      check('check_edited', {
        editedFiles: ['a.js', 'b.js', 'c.js', 'd/e.js'],
      }),
      'Unmeasured',
      'is Unmeasured: the agent changed a.js, b.js, c.js and 1 more.',
    ],
    [
      check('needs_key', { failureKind: 'custom', exitCode: 1 }),
      'Unmeasured',
      'is Unmeasured: this check needs a key. Use a test mode or a mock in your check command.',
    ],
    [
      check('error'),
      'Unmeasured',
      "is Unmeasured: the check couldn't run in the sandbox.",
    ],
    [
      'unchecked',
      'Unmeasured',
      'is Unmeasured: no success check ran (--no-check).',
    ],
  ];

  /** The first eight characters of the i-th case's run id, which the table shows. */
  const caseRun = (i: number) => `${(0xc0 + i).toString(16)}000000`;

  it("shows each use run's check, blank for an add run, and why a check didn't pass", async () => {
    const added = signals(',\n    "@sentry/nextjs": "^9.0.0"', '');
    await bundle(RUN(1), added);
    for (const [i, [use]] of CASES.entries())
      await bundle(`${caseRun(i)}-0000-4000-8000-000000000000`, added, {
        category: 'setup:acme',
        setup: {
          name: 'acme',
          from: 'error-tracking',
          id: null,
          job: 'Add error tracking',
        },
        use,
      });
    const ctx = context();
    expect(await main(['results'], ctx), ctx.errors.join('\n')).toBe(0);
    expect(ctx.lines[0]).toMatch(/PICK +CHECK$/);
    // The add run has no check to show.
    expect(ctx.lines[1]).toMatch(/^10000000 .* sentry$/);
    for (const [i, [, shown, why]] of CASES.entries()) {
      const run = caseRun(i);
      expect(ctx.lines.find((line) => line.startsWith(`${run} `))).toMatch(
        new RegExp(` ${shown}$`),
      );
      const said = ctx.lines.filter((line) =>
        line.startsWith(`${run}'s check `),
      );
      expect(said).toEqual(why ? [`${run}'s check ${why}`] : []);
    }
  });

  it('reads a use run of a bundle with no check as not run in JSON, and an add run as having no check', async () => {
    const added = signals('', '');
    await bundle(RUN(1), added);
    await bundle(RUN(2), added, { use: 'unchecked' });
    const ctx = context();
    expect(await main(['results', '--json'], ctx)).toBe(0);
    const rows = JSON.parse(ctx.lines.join('\n')) as { check: unknown }[];
    expect(rows.map((row) => row.check)).toEqual([
      null,
      {
        status: 'not_run',
        shown: 'Unmeasured',
        reason: 'no success check ran (--no-check).',
      },
    ]);
  });
});
