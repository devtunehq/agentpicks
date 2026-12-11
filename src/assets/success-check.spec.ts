/**
 * ABOUTME: Runs the real check.sh and runner.py against a scratch app on this machine: the baseline runs on a copy
 * and leaves the app untouched, the after-check sees no agent credential in its environment or under $HOME, the
 * time limit stops a step and everything it started, and stops a step that exits on SIGTERM without its 2-second
 * grace, also when the step's orphaned processes have no init above the runner that reaps them, the failing step's
 * kind is recorded, the dependency hashes follow the manifest script the check calls, and a phase runs once. The proxy is skipped (no mitmdump here). Also
 * pins which test apps have a default check and why the Rails boot loads its routes, runs the Express and FastAPI
 * defaults' own steps on scratch apps and the Next.js, Vite and Rails defaults' hashes, that a step's native fetch
 * goes through the check's proxy, and that a phase keeps only its proxy's refused hosts and statuses. The customer's
 * check command runs after the default steps whatever they did, into its own log under its own limit and with the
 * same empty environment, records exit 127 as it is, runs with the default check off, and keeps the refused requests
 * logged while it ran apart from the default steps'. A self-run's after phase reads no result written before its
 * check started: not a passing result.json behind a gate the agent made, nor a passing runner.json the agent left.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ENVIRONMENTS } from '../catalogue/environments';
import {
  type DefaultSuccessCheck,
  defaultSuccessCheck,
} from '../catalogue/success-checks';
import {
  type SuccessCheckDefinition,
  definitionLimits,
  successCheckDefinition,
  successCheckOutcome,
  successCheckParts,
} from '../run/success-check';
import type { Sandbox } from '../sandbox/provider';
import { lockedStarter } from './locked-starter';
import { runCheckPhase } from './self-run-check';
import {
  AGENT_CREDENTIAL_PATHS,
  CHECK_ROOT,
  CHECK_REFUSED_CAP,
  CHECK_RUNNER_PY,
  CHECK_SH,
  type CustomSuccessCheck,
  checkLoggerPy,
  checkSpecJson,
} from './success-check';

const hasTools = (() => {
  try {
    execFileSync('sh', [
      '-c',
      'command -v python3 && command -v bash && command -v node',
    ]);
    return process.platform === 'linux';
  } catch {
    return false;
  }
})();

/**
 * `python3 init.py <command...>`: a child subreaper that starts the command and waits only for it, so the orphans it
 * adopts stay zombies until it exits, as under the local sandbox's PID 1. Exits with the command's status.
 */
const NON_REAPING_INIT_PY = `import ctypes, os, sys
if ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:
    sys.exit("PR_SET_CHILD_SUBREAPER failed")
pid = os.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
`;

const TOKEN = 'apm1.c2VjcmV0LXRva2Vu.c2lnbmF0dXJlLXZhbHVl';

function scratch() {
  const root = mkdtempSync(join(tmpdir(), 'agent-picks-check-'));
  const checkRoot = join(root, 'check');
  const app = join(root, 'app');
  const home = join(root, 'home');
  for (const dir of [checkRoot, app, home]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(checkRoot, 'check.sh'), CHECK_SH);
  writeFileSync(join(checkRoot, 'runner.py'), CHECK_RUNNER_PY);
  writeFileSync(
    join(app, 'package.json'),
    JSON.stringify({ scripts: { build: 'echo built' }, dependencies: {} }),
  );
  return { root, checkRoot, app, home };
}

function runPhase(
  t: ReturnType<typeof scratch>,
  phase: 'baseline' | 'after',
  check: DefaultSuccessCheck,
  options: {
    limitSec?: number;
    env?: Record<string, string>;
    custom?: CustomSuccessCheck;
    launcher?: string[];
  } = {},
) {
  const dir = join(t.checkRoot, phase);
  mkdirSync(dir, { recursive: true });
  const spec = JSON.parse(checkSpecJson(check, undefined, options.custom));
  if (options.limitSec) spec.limitSec = options.limitSec;
  writeFileSync(join(dir, 'check.json'), JSON.stringify(spec));
  const [command, ...args] = [
    ...(options.launcher ?? []),
    'bash',
    join(t.checkRoot, 'check.sh'),
    phase,
  ];
  const run = spawnSync(command, args, {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: t.home,
      AGENT_PICKS_CHECK_ROOT: t.checkRoot,
      AGENT_PICKS_APP: t.app,
      AGENT_PICKS_CHECK_PYTHON: 'python3',
      AGENT_PICKS_CHECK_NO_PROXY: '1',
      ...options.env,
    },
  });
  expect(run.status).toBe(0);
  const resultPath = join(dir, 'result.json');
  return {
    result: existsSync(resultPath)
      ? JSON.parse(readFileSync(resultPath, 'utf8'))
      : null,
    output: existsSync(join(dir, 'output.log'))
      ? readFileSync(join(dir, 'output.log'), 'utf8')
      : '',
    customOutput: existsSync(join(dir, 'custom.log'))
      ? readFileSync(join(dir, 'custom.log'), 'utf8')
      : null,
    dir,
  };
}

const tree = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .map((entry) => `${entry.parentPath.slice(dir.length)}/${entry.name}`)
    .sort();

describe.skipIf(!hasTools)('check.sh and runner.py', () => {
  it('runs the baseline on a copy, leaving the app and its git status as they were', () => {
    const t = scratch();
    execFileSync('git', ['init', '-q'], { cwd: t.app });
    execFileSync('git', ['add', '-A'], { cwd: t.app });
    const before = tree(t.app);
    const status = () =>
      execFileSync('git', ['status', '--porcelain', '--ignored'], {
        cwd: t.app,
        encoding: 'utf8',
      });
    const statusBefore = status();

    const { result, dir } = runPhase(t, 'baseline', {
      steps: [
        {
          kind: 'build',
          command:
            'mkdir -p .next dist __pycache__ && touch .next/out dist/a.js next-env.d.ts && echo changed >> package.json',
        },
      ],
      dependsOn: [{ path: 'package.json', key: 'scripts.build' }],
    });

    expect(result).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(tree(t.app)).toEqual(before);
    expect(status()).toBe(statusBefore);
    // The copy is gone before the result is written.
    expect(existsSync(join(dir, 'app'))).toBe(false);
  });

  it('gives the after-check no agent credential: none in its environment, none in a file under $HOME', () => {
    const t = scratch();
    mkdirSync(join(t.home, '.claude'), { recursive: true });
    writeFileSync(join(t.home, '.claude', 'settings.json'), TOKEN);
    writeFileSync(
      join(t.home, '.claude.json'),
      JSON.stringify({ primaryApiKey: TOKEN }),
    );
    writeFileSync(join(t.home, '.claude.json.backup'), TOKEN);
    mkdirSync(join(t.home, '.codex'), { recursive: true });
    writeFileSync(
      join(t.home, '.codex', 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: TOKEN }),
    );
    writeFileSync(join(t.home, 'notes.txt'), 'nothing secret');

    const { result, output } = runPhase(
      t,
      'after',
      {
        steps: [
          {
            kind: 'other',
            // The token is split in the command, so only a copy the check can read prints it whole.
            command: `env; grep -rl -F "apm1"'.c2VjcmV0' "$HOME" && echo FOUND"-"IN-HOME; true`,
          },
        ],
        dependsOn: [],
      },
      {
        env: {
          ANTHROPIC_AUTH_TOKEN: TOKEN,
          AGENT_PICKS_MODEL_TOKEN: TOKEN,
          OPENAI_API_KEY: TOKEN,
          ANTHROPIC_API_KEY: TOKEN,
        },
      },
    );

    expect(result).toMatchObject({ status: 'passed' });
    expect(output).toContain(`HOME=${t.home}`);
    expect(output).not.toContain(TOKEN.slice(0, 12));
    expect(output).not.toContain('FOUND-IN-HOME');
    expect(output).not.toMatch(/API_KEY|AUTH_TOKEN|MODEL_TOKEN/);
    expect(existsSync(join(t.home, 'notes.txt'))).toBe(true);
  });

  it("passes a use run's test key placeholders to the after-check's steps, and none to the baseline's", () => {
    const keys = {
      ACME_API_KEY: 'sk_test_placeholder0001',
      AGENT_PICKS_CHECK_KEYS: 'ACME_API_KEY not-a-name',
    };
    const check = {
      steps: [{ kind: 'other' as const, command: 'env' }],
      dependsOn: [],
    };
    const after = runPhase(scratch(), 'after', check, { env: keys });
    const baseline = runPhase(scratch(), 'baseline', check, { env: keys });

    expect(after.output).toContain('ACME_API_KEY=sk_test_placeholder0001');
    expect(after.output).not.toContain('AGENT_PICKS_CHECK_KEYS');
    expect(baseline.output).not.toContain('ACME_API_KEY');
  });

  it('deletes every agent home the runner sets', () => {
    expect(AGENT_CREDENTIAL_PATHS).toEqual(
      expect.arrayContaining([
        '"$HOME/.claude"',
        '"$HOME/.claude.json"',
        '"$HOME/.codex"',
        '/opt/agent-picks/codex-home',
        '/opt/agent-picks/pi-home',
        '/opt/agent-picks/muse-home',
        '/opt/agent-picks/opencode-home',
      ]),
    );
  });

  it('stops a check at its limit with everything the step started, and reads timed_out', () => {
    const t = scratch();
    const marker = join(t.root, 'still-running');
    const started = Date.now();
    const { result } = runPhase(
      t,
      'after',
      {
        steps: [
          {
            kind: 'build',
            command: `(sleep 3; touch ${marker}) & sleep 30`,
          },
          { kind: 'other', command: 'true' },
        ],
        dependsOn: [],
      },
      { limitSec: 1 },
    );
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(result).toMatchObject({
      status: 'timed_out',
      exitCode: null,
      failedStep: 'build',
    });
    expect(result.steps).toHaveLength(1);
    spawnSync('sleep', ['4']);
    expect(existsSync(marker)).toBe(false);
  }, 20_000);

  it('stops a step that exits on SIGTERM without waiting out the grace for a still-running group', () => {
    const { result } = runPhase(
      scratch(),
      'after',
      { steps: [{ kind: 'build', command: 'sleep 30' }], dependsOn: [] },
      { limitSec: 1 },
    );
    expect(result).toMatchObject({ status: 'timed_out', exitCode: null });
    expect(result.steps[0].durationMs).toBeLessThan(2_500);
  });

  it('stops a step whose orphaned processes exit on SIGTERM when nothing above the runner reaps', () => {
    // Stands in for the local sandbox's PID 1, `sleep`: it adopts the step's orphans and never reaps them.
    const t = scratch();
    const init = join(t.root, 'init.py');
    writeFileSync(init, NON_REAPING_INIT_PY);
    const { result } = runPhase(
      t,
      'after',
      {
        steps: [{ kind: 'build', command: '(sleep 30 &); sleep 30' }],
        dependsOn: [],
      },
      { limitSec: 1, launcher: ['python3', '-I', init] },
    );
    expect(result).toMatchObject({ status: 'timed_out', exitCode: null });
    expect(result.steps[0].durationMs).toBeLessThan(2_500);
  });

  it('records the failing step, its exit code, and skips the steps after it', () => {
    const t = scratch();
    const { result, output } = runPhase(t, 'after', {
      steps: [
        { kind: 'build', command: 'echo compiled' },
        { kind: 'other', command: 'echo "KeyError: x" >&2; exit 3' },
        { kind: 'other', command: 'echo never' },
      ],
      dependsOn: [],
    });
    expect(result).toMatchObject({
      status: 'failed',
      exitCode: 3,
      failedStep: 'other',
    });
    expect(result.steps.map((s: { kind: string }) => s.kind)).toEqual([
      'build',
      'other',
    ]);
    expect(output).toContain('KeyError: x');
    expect(output).not.toContain('never');
    // The failing step's own output starts past its `$ command` line, after the step before it.
    expect(
      Buffer.from(output).subarray(result.failedOutputStart).toString(),
    ).toBe('KeyError: x\n');
  });

  it('hashes only the manifest script the check calls, and absent files as absent', () => {
    const check: DefaultSuccessCheck = {
      steps: [{ kind: 'build', command: 'true' }],
      dependsOn: [
        { path: 'package.json', key: 'scripts.build' },
        { path: 'tsconfig.json' },
      ],
    };
    const t = scratch();
    const first = runPhase(t, 'baseline', check).result.hashes;
    expect(first['tsconfig.json']).toBeNull();
    expect(first['package.json#scripts.build']).toMatch(/^[0-9a-f]{64}$/);

    // An added dependency leaves the hash alone; a changed build script moves it.
    const u = scratch();
    writeFileSync(
      join(u.app, 'package.json'),
      JSON.stringify({
        dependencies: { '@clerk/nextjs': '7.0.0' },
        scripts: { build: 'echo built' },
      }),
    );
    expect(
      runPhase(u, 'baseline', check).result.hashes[
        'package.json#scripts.build'
      ],
    ).toBe(first['package.json#scripts.build']);
    writeFileSync(
      join(u.app, 'package.json'),
      JSON.stringify({ scripts: { build: 'true' } }),
    );
    expect(
      runPhase(u, 'after', check).result.hashes['package.json#scripts.build'],
    ).not.toBe(first['package.json#scripts.build']);
  });

  it('runs a phase once: a repeated start leaves the first result', () => {
    const t = scratch();
    const check: DefaultSuccessCheck = {
      steps: [{ kind: 'build', command: 'date +%s%N' }],
      dependsOn: [],
    };
    const first = runPhase(t, 'after', check).result;
    const again = runPhase(t, 'after', check).result;
    expect(again).toEqual(first);
  });
});

describe.skipIf(!hasTools)('the default checks in their runner', () => {
  const express = defaultSuccessCheck('express')!;
  const fastapi = defaultSuccessCheck('fastapi')!;
  const fastapiAws = defaultSuccessCheck('fastapi-aws')!;

  function app(files: Record<string, string>, python = false) {
    const t = scratch();
    for (const [name, text] of Object.entries(files))
      writeFileSync(join(t.app, name), text);
    if (python) {
      mkdirSync(join(t.app, '.venv/bin'), { recursive: true });
      symlinkSync(
        execFileSync('sh', ['-c', 'command -v python3'], {
          encoding: 'utf8',
        }).trim(),
        join(t.app, '.venv/bin/python'),
      );
    }
    return t;
  }

  it('checks Express the same whatever scripts the agent adds to its manifest', () => {
    const t = app({
      'app.js': "module.exports = require('node:http').createServer();\n",
    });
    const baseline = runPhase(t, 'baseline', express).result;
    writeFileSync(
      join(t.app, 'package.json'),
      JSON.stringify({ scripts: { prebuild: 'exit 1', build: 'exit 1' } }),
    );
    const after = runPhase(t, 'after', express).result;
    expect(baseline).toMatchObject({ status: 'passed', hashes: {} });
    expect(after).toMatchObject({ status: 'passed', hashes: {} });
    expect(express.dependsOn).toEqual([]);
  });

  it.each([
    ['Express', express, { 'app.js': 'setInterval(() => {}, 1000);\n' }, false],
    [
      'FastAPI',
      fastapi,
      {
        'main.py':
          'import threading, time\nthreading.Thread(target=time.sleep, args=(3600,)).start()\n',
      },
      true,
    ],
    [
      'FastAPI on AWS',
      fastapiAws,
      {
        'main.py':
          'import threading, time\nthreading.Thread(target=time.sleep, args=(3600,)).start()\n',
      },
      true,
    ],
  ] as const)(
    'ends a %s import that leaves a timer or a thread running',
    (_name, check, files, python) => {
      const { result } = runPhase(app(files, python), 'after', check);
      expect(result).toMatchObject({ status: 'passed', exitCode: 0 });
      expect(result.totalMs).toBeLessThan(5_000);
    },
    20_000,
  );

  it.each([
    ['Express', express, { 'app.js': "throw new Error('boom');\n" }, false],
    ['FastAPI', fastapi, { 'main.py': "raise RuntimeError('boom')\n" }, true],
    [
      'FastAPI on AWS',
      fastapiAws,
      { 'main.py': "raise RuntimeError('boom')\n" },
      true,
    ],
  ] as const)(
    'still fails a %s import that throws',
    (_name, check, files, python) => {
      const { result, output } = runPhase(app(files, python), 'after', check);
      expect(result).toMatchObject({ status: 'failed', failedStep: 'other' });
      expect(output).toContain('boom');
    },
    20_000,
  );

  it.each(
    ['nextjs', 'tanstack', 'sveltekit'].flatMap((slug) =>
      ['prebuild', 'postbuild'].map((script) => [script, slug]),
    ),
  )(
    'hashes an npm %s script, which `npm run build` runs, as part of the %s check',
    (script, slug) => {
      // The steps are stubbed (no framework here); the files the check depends on are the default's.
      const check = {
        ...defaultSuccessCheck(slug)!,
        steps: [{ kind: 'build' as const, command: 'true' }],
      };
      const t = scratch();
      const before = runPhase(t, 'baseline', check).result.hashes;
      writeFileSync(
        join(t.app, 'package.json'),
        JSON.stringify({
          scripts: { [script]: 'node fetch-keys.js', build: 'echo built' },
        }),
      );
      const after = runPhase(t, 'after', check).result.hashes;
      expect(before[`package.json#scripts.${script}`]).toBeNull();
      expect(after[`package.json#scripts.${script}`]).toMatch(/^[0-9a-f]{64}$/);
      expect(after['package.json#scripts.build']).toBe(
        before['package.json#scripts.build'],
      );
    },
  );

  const RAILS_FILES = [
    'bin/rails',
    'config/boot.rb',
    'config/application.rb',
    'config/environment.rb',
    'config/environments/test.rb',
  ];

  it.each([
    ...['rails', 'rails-own-servers-eu'].flatMap((slug) =>
      RAILS_FILES.map((file) => [file, slug, RAILS_FILES]),
    ),
    ...['tanstack', 'sveltekit'].map((slug) => [
      'tsconfig.json',
      slug,
      ['tsconfig.json'],
    ]),
  ] as [string, string, string[]][])(
    'hashes %s as part of the %s check',
    (file, slug, files) => {
      // The steps are stubbed (no framework here); the files the check depends on are the default's.
      const check = {
        ...defaultSuccessCheck(slug)!,
        steps: [{ kind: 'other' as const, command: 'true' }],
      };
      const t = scratch();
      for (const name of files) {
        mkdirSync(join(t.app, name, '..'), { recursive: true });
        writeFileSync(join(t.app, name), `# ${name}\n`);
      }
      const before = runPhase(t, 'baseline', check).result.hashes;
      writeFileSync(join(t.app, file), `# ${file}, edited\n`);
      const after = runPhase(t, 'after', check).result.hashes;
      for (const name of files) {
        expect(before[name]).toMatch(/^[0-9a-f]{64}$/);
        if (name === file) expect(after[name]).not.toBe(before[name]);
        else expect(after[name]).toBe(before[name]);
      }
    },
  );
});

describe.skipIf(!hasTools)('the refused requests a phase keeps', () => {
  /** A step that writes `lines` to the phase's proxy log, as the check's mitmdump would. */
  const logging = (t: ReturnType<typeof scratch>, lines: object[]) => {
    const log = join(t.root, 'requests.src.jsonl');
    writeFileSync(
      log,
      lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
    );
    return `cp ${log} ${join(t.checkRoot, 'after', 'requests.jsonl')}`;
  };

  it('finds a brand 401 behind more than 200 KB of other requests', () => {
    const t = scratch();
    const traffic = Array.from({ length: 3000 }, (_, i) => ({
      t: i,
      id: `r${i}`,
      method: 'GET',
      host: 'registry.npmjs.org',
      path: `/package-${i}/-/package-${i}-1.0.0.tgz`,
      status: 200,
    }));
    const command = logging(t, [
      ...traffic,
      {
        t: 9999,
        id: 'z',
        method: 'GET',
        host: 'API.Clerk.com',
        path: '/v1/me',
        status: 401,
      },
    ]);
    expect(
      readFileSync(join(t.root, 'requests.src.jsonl')).length,
    ).toBeGreaterThan(200_000);
    const { result } = runPhase(t, 'after', {
      steps: [{ kind: 'build', command }],
      dependsOn: [],
    });
    expect(result.refused).toEqual([{ host: 'api.clerk.com', status: 401 }]);
  });

  it('keeps only the host and status of a refused request, never its path or query', () => {
    const t = scratch();
    const command = logging(t, [
      {
        t: 1,
        id: 'a',
        method: 'GET',
        host: 'api.clerk.com',
        path: `/v1/me?token=${TOKEN}`,
        status: 403,
        ua: 'node',
      },
      {
        t: 2,
        id: 'b',
        method: 'GET',
        host: 'api.clerk.com',
        path: `/v1/me?token=${TOKEN}`,
        status: 403,
      },
    ]);
    const { result, dir } = runPhase(t, 'after', {
      steps: [{ kind: 'build', command }],
      dependsOn: [],
    });
    expect(result.refused).toEqual([{ host: 'api.clerk.com', status: 403 }]);
    expect(readFileSync(join(dir, 'result.json'), 'utf8')).not.toContain(
      'token',
    );
  });

  it(`keeps at most ${CHECK_REFUSED_CAP} distinct hosts and statuses`, () => {
    const t = scratch();
    const command = logging(
      t,
      Array.from({ length: CHECK_REFUSED_CAP + 10 }, (_, i) => ({
        host: `h${i}.example.com`,
        status: 401,
      })),
    );
    const { result } = runPhase(t, 'after', {
      steps: [{ kind: 'build', command }],
      dependsOn: [],
    });
    expect(result.refused).toHaveLength(CHECK_REFUSED_CAP);
  });
});

describe.skipIf(!hasTools)('the customer’s check command', () => {
  const failingBuild: DefaultSuccessCheck = {
    steps: [{ kind: 'build', command: 'echo broken; exit 2' }],
    dependsOn: [],
  };

  it('runs after the default steps whatever they did, into its own log', () => {
    const t = scratch();
    const { result, output, customOutput } = runPhase(
      t,
      'after',
      failingBuild,
      { custom: { command: 'echo mine-ran', limitSec: 30 } },
    );
    expect(result).toMatchObject({
      status: 'failed',
      exitCode: 2,
      failedStep: 'build',
      custom: { status: 'passed', exitCode: 0 },
    });
    expect(output).toContain('broken');
    expect(output).not.toContain('mine-ran');
    expect(customOutput).toBe('$ echo mine-ran\nmine-ran\n');
    expect(result.custom.outputStart).toBe('$ echo mine-ran\n'.length);
  });

  it('records a failure and exit 127 as the command exited', () => {
    const t = scratch();
    const failed = runPhase(
      t,
      'after',
      { steps: [], dependsOn: [] },
      {
        custom: { command: 'exit 3', limitSec: 30 },
      },
    );
    expect(failed.result.custom).toMatchObject({
      status: 'failed',
      exitCode: 3,
    });
    const missing = runPhase(
      scratch(),
      'after',
      { steps: [], dependsOn: [] },
      {
        custom: { command: 'no-such-check-program --run', limitSec: 30 },
      },
    );
    expect(missing.result.custom).toMatchObject({
      status: 'failed',
      exitCode: 127,
    });
  });

  it('runs under its own limit, not what the default steps left of theirs', () => {
    const t = scratch();
    const { result } = runPhase(
      t,
      'after',
      { steps: [{ kind: 'build', command: 'sleep 0.6' }], dependsOn: [] },
      { limitSec: 1, custom: { command: 'sleep 0.8', limitSec: 5 } },
    );
    expect(result).toMatchObject({
      status: 'passed',
      custom: { status: 'passed', exitCode: 0 },
    });
    const stopped = runPhase(scratch(), 'after', failingBuild, {
      custom: { command: 'sleep 30', limitSec: 1 },
    });
    expect(stopped.result.custom).toMatchObject({
      status: 'timed_out',
      exitCode: null,
    });
    expect(stopped.result.custom.durationMs).toBeLessThan(10_000);
  });

  it('runs alone with the default check off, and records no default step', () => {
    const { result } = runPhase(
      scratch(),
      'baseline',
      { steps: [], dependsOn: [] },
      {
        custom: { command: 'true', limitSec: 30 },
      },
    );
    expect(result).toMatchObject({
      status: 'passed',
      exitCode: null,
      steps: [],
      custom: { status: 'passed', exitCode: 0 },
    });
  });

  it('gets no agent credential either', () => {
    const t = scratch();
    const { result, customOutput } = runPhase(t, 'after', failingBuild, {
      custom: { command: 'env', limitSec: 30 },
      env: { OPENAI_API_KEY: TOKEN, AGENT_PICKS_MODEL_TOKEN: TOKEN },
    });
    expect(result.custom).toMatchObject({ status: 'passed' });
    expect(customOutput).toContain(`HOME=${t.home}`);
    expect(customOutput).not.toContain(TOKEN.slice(0, 12));
    expect(customOutput).not.toMatch(/API_KEY|MODEL_TOKEN/);
  });

  it('writes nothing of its own into a check that has no command', () => {
    const { result, customOutput } = runPhase(scratch(), 'after', failingBuild);
    expect(result).not.toHaveProperty('custom');
    expect(result).not.toHaveProperty('customRequestsAt');
    expect(result).not.toHaveProperty('customRefused');
    expect(result).not.toHaveProperty('customStartedAt');
    expect(customOutput).toBeNull();
  });

  it('records when the command started, on the clock a relay’s refusals are split at', () => {
    const before = Date.now();
    const { result } = runPhase(scratch(), 'after', failingBuild, {
      custom: { command: 'true', limitSec: 30 },
    });
    expect(result.customStartedAt).toBeGreaterThanOrEqual(before);
    expect(result.customStartedAt).toBeLessThanOrEqual(Date.now());
  });

  it('keeps the refused requests logged while it ran apart from the default steps’', () => {
    const t = scratch();
    const log = join(t.checkRoot, 'after', 'requests.jsonl');
    const line = (host: string) =>
      `printf '%s\n' '${JSON.stringify({ host, status: 401 })}' >> ${log}`;
    const { result } = runPhase(
      t,
      'after',
      {
        steps: [{ kind: 'build', command: line('api.default.example') }],
        dependsOn: [],
      },
      { custom: { command: line('api.custom.example'), limitSec: 30 } },
    );
    expect(result.refused).toEqual([
      { host: 'api.default.example', status: 401 },
    ]);
    expect(result.customRefused).toEqual([
      { host: 'api.custom.example', status: 401 },
    ]);
  });
});

describe.skipIf(!hasTools)('the check’s proxy settings', () => {
  it('send a step’s native fetch through the check’s proxy', async () => {
    // A stand-in for the check's mitmdump that refuses every request, as a brand domain without a key does.
    // Node 24 tunnels even plain http through CONNECT and Node 26 sends the absolute URL, so the stand-in, like
    // mitmdump, opens the tunnel and answers the request inside it, and records each request by its host and path.
    const seen: string[] = [];
    const proxy = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://${req.headers.host}`);
      seen.push(`${req.method} ${url.host}${url.pathname}`);
      res.writeHead(401).end();
    });
    proxy.on('connect', (_req, socket: Socket, head: Buffer) => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) socket.unshift(head);
      proxy.emit('connection', socket);
    });
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const port = (proxy.address() as AddressInfo).port;
    try {
      const t = scratch();
      const dir = join(t.checkRoot, 'after');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'check.json'),
        checkSpecJson({
          steps: [
            {
              kind: 'build',
              // The steps' PATH reaches whatever Node the machine has, so the step runs the Node running this test.
              command: `${process.execPath} -e "fetch('http://api.brand.invalid/v1/me').then((r) => process.exit(r.status === 401 ? 0 : 1))"`,
            },
          ],
          dependsOn: [],
        }),
      );
      const exit = await new Promise<number | null>((resolve) =>
        spawn('bash', [join(t.checkRoot, 'check.sh'), 'after'], {
          env: {
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            HOME: t.home,
            AGENT_PICKS_CHECK_ROOT: t.checkRoot,
            AGENT_PICKS_APP: t.app,
            AGENT_PICKS_CHECK_PYTHON: 'python3',
            AGENT_PICKS_CHECK_NO_PROXY: '1',
            AGENT_PICKS_CHECK_PROXY_PORT: String(port),
          },
        }).on('exit', resolve),
      );
      expect(exit).toBe(0);
      expect(
        JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')),
      ).toMatchObject({
        status: 'passed',
      });
      expect(seen).toEqual(['GET api.brand.invalid/v1/me']);
    } finally {
      proxy.close();
    }
  }, 20_000);
});

describe('the check proxy', () => {
  it("logs each phase's requests apart from the agent's", () => {
    const logger = checkLoggerPy('after');
    expect(logger).toContain('"/opt/agent-picks/check/after/requests.jsonl"');
    expect(logger).toContain(
      '"/opt/agent-picks/check/after/requests-started.jsonl"',
    );
    expect(logger).toContain('"/opt/agent-picks/check/after/llm-usage.jsonl"');
    expect(logger).not.toContain('/opt/agent-picks/out/');
    expect(CHECK_SH).toContain('CP="${AGENT_PICKS_CHECK_PROXY_PORT:-18081}"');
    expect(CHECK_SH).not.toContain('/out/requests');
  });
});

describe('the default checks', () => {
  it('cover only the test apps whose untouched starter passes in the sandbox image', () => {
    expect(
      ENVIRONMENTS.filter((e) => defaultSuccessCheck(e.slug)).map(
        (e) => e.slug,
      ),
    ).toEqual([
      'nextjs',
      'nextjs-noinstr',
      'nextjs-github-actions',
      'tanstack',
      'sveltekit',
      'express',
      'fastapi',
      'rails',
      'fastapi-aws',
      'rails-own-servers-eu',
    ]);
  });

  const VITE_DEPENDENCIES = [
    'package.json#scripts.prebuild',
    'package.json#scripts.build',
    'package.json#scripts.postbuild',
    'vite.config.js',
    'vite.config.mjs',
    'vite.config.ts',
    'vite.config.cjs',
    'vite.config.mts',
    'vite.config.cts',
    'tsconfig.json',
  ];
  const RAILS_DEPENDENCIES = [
    'bin/rails',
    'config/boot.rb',
    'config/application.rb',
    'config/environment.rb',
    'config/environments/test.rb',
  ];

  it.each([
    [
      'tanstack',
      ['build', 'typecheck'],
      [...VITE_DEPENDENCIES, 'tsr.config.json'],
    ],
    ['sveltekit', ['build', 'typecheck'], VITE_DEPENDENCIES],
    ['rails', ['other'], RAILS_DEPENDENCIES],
    ['fastapi-aws', ['build', 'other'], []],
    ['rails-own-servers-eu', ['other'], RAILS_DEPENDENCIES],
  ])(
    'gives %s its steps and the files they run',
    (slug, kinds, dependencies) => {
      const check = defaultSuccessCheck(slug)!;
      expect(check.steps.map((step) => step.kind)).toEqual(kinds);
      expect(
        check.dependsOn.map((d) => d.path + (d.key ? `#${d.key}` : '')),
      ).toEqual(dependencies);
    },
  );

  it('boots Rails eager, routes included, because check.sh sets CI and the starter eager-loads its tests under CI', () => {
    const testRb = lockedStarter('rails').files.find(
      (file) => file.path === 'config/environments/test.rb',
    );
    expect(testRb && 'text' in testRb ? testRb.text : '').toContain(
      'config.eager_load = ENV["CI"].present?',
    );
    expect(CHECK_SH).toMatch(/ CI=1 /);
    for (const slug of ['rails', 'rails-own-servers-eu'])
      expect(defaultSuccessCheck(slug)!.steps[0]!.command).toMatch(
        /^RAILS_ENV=test bin\/rails runner /,
      );
  });
});

describe.skipIf(!hasTools)('the files a setup’s check lists', () => {
  const COMMAND = `node -e "process.exit(0)"`;

  /**
   * The status of a run of an Express setup listing `files` whose agent does `agent` to the app between the phases,
   * through the definition the run pins, the real runner and the outcome the run records. `starter` writes the app's
   * own files before the baseline.
   */
  function statusAfter(
    files: string[],
    agent: (app: string) => void,
    { command = COMMAND, starter = (_app: string) => {} } = {},
  ) {
    const t = scratch();
    starter(t.app);
    const definition = successCheckDefinition('express', {
      default: false,
      command,
      timeout: null,
      files,
    });
    if (!definition) throw new Error('the setup has a command');
    const [, custom] = definitionLimits(definition);
    const read = (phase: 'baseline' | 'after') => ({
      result: runPhase(t, phase, definition, { custom }).result,
      outputTail: '',
      missingNames: [],
    });
    const baseline = read('baseline');
    agent(t.app);
    return successCheckOutcome({
      configured: true,
      ran: successCheckParts(definition),
      baseline,
      after: read('after'),
      change: { patch: '', whole: true },
      brandDomains: [],
    }).status;
  }

  const addDependency = (app: string) =>
    writeFileSync(
      join(app, 'package.json'),
      JSON.stringify({
        scripts: { build: 'echo built' },
        dependencies: { '@acme/sdk': '1.0.0' },
      }),
    );

  it('reads check_edited when the agent edits a listed file, and the check’s own result when it doesn’t', () => {
    expect(statusAfter(['package.json'], addDependency)).toBe('check_edited');
    expect(statusAfter(['package.json'], () => {})).toBe('passed');
    expect(statusAfter([], addDependency)).toBe('passed');
  });

  it('reads check_edited when the agent deletes a listed file or creates one that wasn’t there', () => {
    expect(
      statusAfter(['package.json'], (app) => rmSync(join(app, 'package.json'))),
    ).toBe('check_edited');
    expect(
      statusAfter(['test/smoke.js'], (app) => {
        mkdirSync(join(app, 'test'));
        writeFileSync(join(app, 'test/smoke.js'), 'process.exit(0);\n');
      }),
    ).toBe('check_edited');
    expect(statusAfter(['test/smoke.js'], () => {})).toBe('passed');
  });

  it('reads check_edited when the agent deletes the listed script the command runs, and not_configured unlisted', () => {
    const smoke = {
      command: 'bash smoke.sh',
      starter: (app: string) =>
        writeFileSync(join(app, 'smoke.sh'), 'exit 0\n'),
    };
    const deleteSmoke = (app: string) => rmSync(join(app, 'smoke.sh'));
    expect(statusAfter(['smoke.sh'], deleteSmoke, smoke)).toBe('check_edited');
    expect(statusAfter([], deleteSmoke, smoke)).toBe('not_configured');
  });
});

describe.skipIf(!hasTools)('an after phase the agent prepared', () => {
  const definition: SuccessCheckDefinition = {
    steps: [{ kind: 'build', command: 'exit 1' }],
    dependsOn: [],
    commandDigest: 'digest',
    version: 'default-2',
    timeLimitSec: 30,
  };
  const forged = JSON.stringify({
    status: 'passed',
    exitCode: 0,
    durationMs: 1,
    failedStep: null,
    hashes: {},
  });

  /** The scratch check as a sandbox, its paths under CHECK_ROOT moved into it and its python3 `python`. */
  function localBox(t: ReturnType<typeof scratch>, python = 'python3') {
    const local = (text: string) => text.replaceAll(CHECK_ROOT, t.checkRoot);
    const sandbox: Sandbox = {
      id: 'local',
      async exec(command) {
        const run = spawnSync('bash', ['-c', local(command)], {
          encoding: 'utf8',
          env: {
            PATH: process.env.PATH ?? '/usr/bin:/bin',
            HOME: t.home,
            AGENT_PICKS_CHECK_ROOT: t.checkRoot,
            AGENT_PICKS_APP: t.app,
            AGENT_PICKS_CHECK_PYTHON: python,
            AGENT_PICKS_CHECK_NO_PROXY: '1',
          },
        });
        return {
          exitCode: run.status ?? 1,
          stdout: run.stdout,
          stderr: run.stderr,
        };
      },
      async spawn() {
        throw new Error('a self-run waits for its check');
      },
      async writeFile(path, content) {
        mkdirSync(join(local(path), '..'), { recursive: true });
        writeFileSync(local(path), content);
      },
      async readFile(path) {
        return existsSync(local(path))
          ? readFileSync(local(path), 'utf8')
          : null;
      },
      async destroy() {},
    };
    return sandbox;
  }

  /** The after directory as the agent left it: `files` by name, each written before the check starts. */
  function prepared(files: Record<string, string>) {
    const t = scratch();
    const dir = join(t.checkRoot, 'after');
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(files))
      if (name === '.started') mkdirSync(join(dir, name));
      else writeFileSync(join(dir, name), text);
    return t;
  }

  it('never reads a passing result.json behind a gate the agent made', async () => {
    const t = prepared({ '.started': '', 'result.json': forged });
    expect(await runCheckPhase(localBox(t), definition, 'after')).toBeNull();
  });

  it('never reads a passing runner.json the agent left, when the runner writes nothing', async () => {
    const t = prepared({ 'runner.json': forged });
    expect(
      await runCheckPhase(localBox(t, 'false'), definition, 'after'),
    ).toBeNull();
  });

  it('reads the check’s own result over a runner.json the agent left', async () => {
    const t = prepared({ 'runner.json': forged });
    expect(
      (await runCheckPhase(localBox(t), definition, 'after'))?.result,
    ).toMatchObject({ status: 'failed', exitCode: 1, failedStep: 'build' });
  });

  it('reads its own result on a clean directory', async () => {
    const t = prepared({});
    expect(
      (await runCheckPhase(localBox(t), definition, 'after'))?.result,
    ).toMatchObject({ status: 'failed', exitCode: 1 });
  });
});
