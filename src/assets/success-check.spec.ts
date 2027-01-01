/**
 * ABOUTME: Runs real check.sh and runner.py on scratch apps: baseline copy isolation, credential stripping,
 * timeout/process-group reaping, failure boundaries, manifest hashing, default checks, proxy refusals,
 * custom check commands, proxy fetch routing, listed files, and agent-tampered phase nonces.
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
import { createRequire } from 'node:module';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ENVIRONMENTS } from '../catalogue/environments';
import {
  type DefaultSuccessCheck,
  defaultSuccessCheck,
} from '../catalogue/success-checks';
import { readSuccessCheck, successCheckOutcome } from '../run/success-check';
import {
  type SuccessCheckDefinition,
  definitionLimits,
  successCheckDefinition,
  successCheckParts,
} from '../run/success-check-definition';
import type { Sandbox } from '../sandbox/provider';
import { lockedStarter } from './locked-starter';
import { runCheckPhase } from './self-run-check';
import {
  AGENT_CREDENTIAL_PATHS,
  CHECK_REFUSED_CAP,
  CHECK_ROOT,
  CHECK_SH,
  type CustomSuccessCheck,
  checkLoggerPy,
  checkSpecJson,
} from './success-check';
import { CHECK_RUNNER_PY } from './success-check-runner';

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

const baseEnv = (
  t: ReturnType<typeof scratch>,
  extra: Record<string, string> = {},
) => ({
  PATH: process.env.PATH ?? '/usr/bin:/bin',
  HOME: t.home,
  AGENT_PICKS_CHECK_ROOT: t.checkRoot,
  AGENT_PICKS_APP: t.app,
  AGENT_PICKS_CHECK_PYTHON: 'python3',
  AGENT_PICKS_CHECK_NO_PROXY: '1',
  ...extra,
});

function localSandbox(
  t: ReturnType<typeof scratch>,
  python = 'python3',
): Sandbox {
  const local = (s: string) => s.replaceAll(CHECK_ROOT, t.checkRoot);
  return {
    id: 'local',
    async exec(c) {
      const r = spawnSync('bash', ['-c', local(c)], {
        encoding: 'utf8',
        env: baseEnv(t, { AGENT_PICKS_CHECK_PYTHON: python }),
      });
      return {
        exitCode: r.status ?? 1,
        stdout: r.stdout,
        stderr: r.stderr,
      };
    },
    spawn: async () => {
      throw new Error('sync');
    },
    writeFile: async (p, c) => {
      mkdirSync(join(local(p), '..'), { recursive: true });
      writeFileSync(local(p), c);
    },
    readFile: async (p) =>
      existsSync(local(p)) ? readFileSync(local(p), 'utf8') : null,
    destroy: async () => {},
  };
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
  const run = spawnSync(command!, args, {
    encoding: 'utf8',
    env: baseEnv(t, options.env),
  });
  expect(run.status).toBe(0);
  const read = (name: string) =>
    existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : null;
  const raw = read('result.json');
  return {
    result: raw ? JSON.parse(raw) : null,
    output: read('output.log') ?? '',
    customOutput: read('custom.log'),
    dir,
  };
}

const tree = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true, recursive: true })
    .map((e) => `${e.parentPath.slice(dir.length)}/${e.name}`)
    .sort();

describe.skipIf(!hasTools)('check.sh and runner.py', () => {
  it('takes an edit that switches nothing of the check off as ordinary, and any other as an edited check', () => {
    const NEXT = `import type { NextConfig } from 'next';
const nextConfig: NextConfig = {
  typescript: { ignoreBuildErrors: false },
};
export default nextConfig;
`;
    // The pattern holds what opens a comment.
    const PATTERNED = `const base = (process.env.BASE ?? '').replace(/\\/*$/, '');
export default {
  basePath: base,
};
`;
    const next = (lines: string) => ({
      file: 'next.config.ts',
      was: NEXT,
      now: NEXT.replace('};\n', `${lines}\n};\n`),
    });
    const OPTIONS = { strict: true, paths: { '@/*': ['./src/*'] } };
    const TSCONFIG = {
      compilerOptions: OPTIONS,
      include: ['src'],
      exclude: ['node_modules'],
    };
    const tsconfig = (now: object | null) => ({
      file: 'tsconfig.json',
      was: `// The app's own\n${JSON.stringify(TSCONFIG)}`,
      now: now && JSON.stringify({ ...TSCONFIG, ...now }),
    });
    // The rules come from the config it extends.
    const extended = (now: object) => ({
      file: 'tsconfig.json',
      was: JSON.stringify({ extends: './base.json' }),
      now: JSON.stringify(now),
    });
    const options = (more: object) =>
      tsconfig({ compilerOptions: { ...OPTIONS, ...more } });
    const build = (script?: string) => ({
      file: 'package.json',
      key: 'scripts.build',
      was: JSON.stringify({ scripts: { build: 'next build' } }),
      now: JSON.stringify({ scripts: { build: script } }),
    });
    // Listed by the setup beside its command.
    const SCRIPTS = {
      test: 'node smoke.js',
      dev: 'next',
      start: 'node ./bin/www',
    };
    const listed = (scripts: object, more: object = {}) => ({
      file: 'package.json',
      listed: true,
      was: JSON.stringify({ scripts: SCRIPTS }),
      now: JSON.stringify({ scripts: { ...SCRIPTS, ...scripts }, ...more }),
    });
    const VITE = `import { defineConfig } from 'vite';
import { framework } from '@acme/framework/vite';
export default defineConfig({ plugins: [framework()] });
`;
    const vite = (plugins: string, more = '') => ({
      file: 'vite.config.ts',
      was: VITE,
      now: VITE.replace(
        'plugins: [framework()]',
        `plugins: [${plugins}]${more}`,
      ),
    });
    const RAILS = `module App
  class Application < Rails::Application
    config.load_defaults 8.1
    config.eager_load = ENV['CI'].present?
  end
end
`;
    const rails = (file: string, line: string) => ({
      file,
      was: RAILS,
      now: RAILS.replace('  end\n', `${line}\n  end\n`),
    });
    const ordinary = [
      rails(
        'config/application.rb',
        '    config.active_job.queue_adapter = :acme\n    config.active_storage.service = :uploads',
      ),
      next("  serverExternalPackages: ['@acme/sdk-external-node'],"),
      next('  turbopack: { root: __dirname }, // skips ignoreBuildErrors'),
      vite('acme({ key: true }), framework()'),
      next(
        "  pageExtensions: [\n    'js',\n    'jsx',\n    'mdx',\n    'ts',\n    'tsx',\n  ],",
      ),
      options({ resolveJsonModule: true }),
      options({ allowImportingTsExtensions: true }),
      extended({ extends: './base.json', compilerOptions: { strict: true } }),
      tsconfig({ include: ['src', '.acme'] }),
      build('acme generate && next build'),
      build('ACME_ENV=ci acme generate --out=lib && next build'),
      listed({ sync: 'acme sync' }, { dependencies: { acme: '1' } }),
      listed({}, { allowScripts: { 'acme@1.0.0': true } }),
      // The same program runs, after what the integration loads first.
      listed({ start: 'node --env-file-if-exists=.env ./bin/www' }),
      listed({
        start: 'node --import ./instrument.mjs --enable-source-maps ./bin/www',
      }),
      {
        file: 'next.config.ts',
        was: PATTERNED,
        now: PATTERNED.replace(
          '};',
          "  images: { domains: ['acme.com'] },\n};",
        ),
      },
    ];
    const edits = [
      ...ordinary,
      rails('config/environments/test.rb', '    config.eager_load = false'),
      {
        file: 'config/environment.rb',
        was: RAILS,
        now: RAILS.replace(/ {4}config\.eager_load.*\n/, ''),
      },
      vite('', ", build: { rollupOptions: { input: 'demo.ts' } }"),
      vite('framework()', ", build: { rollupOptions: { input: 'demo.ts' } }"),
      vite('/* framework() */'),
      next("  pageExtensions: ['page.tsx', 'page.ts', 'page.jsx', 'page.js'],"),
      next('  typescript: { ignoreBuildErrors: true },'),
      {
        file: 'next.config.ts',
        was: PATTERNED,
        now: PATTERNED.replace(
          '};',
          '  typescript: { ignoreBuildErrors: true },\n};',
        ),
      },
      next('  typescript: {\n    ignoreBuildErrors:\n      true,\n  },'),
      // Signs that each look like the start of a pattern, which would take minutes to read to the end of their line.
      next(
        `  typescript: { ignoreBuildErrors: true },\n  env: ${'(/['.repeat(60_000)}`,
      ),
      next("  typescript: { tsconfigPath: 'tsconfig.loose.json' },"),
      next("  pageExtensions: ['tsx', 'jsx'],"),
      extended({ extends: './base.json', compilerOptions: { strict: false } }),
      extended({}),
      options({ outDir: 'src/acme' }),
      {
        file: 'tsconfig.json',
        was: JSON.stringify({ files: ['extra.ts'], include: ['app'] }),
        now: JSON.stringify({ include: ['app'] }),
      },
      {
        file: 'tsconfig.json',
        was: JSON.stringify({ compilerOptions: { skipLibCheck: false } }),
        now: JSON.stringify({ compilerOptions: {} }),
      },
      options({ allowJs: false }),
      options({ strict: undefined }),
      options({ strict: false }),
      options({ strictNullChecks: false }),
      options({ skipLibCheck: true }),
      tsconfig({ exclude: ['node_modules', 'src/acme'] }),
      tsconfig({ include: ['src/ok'] }),
      tsconfig({ extends: './loose.json' }),
      tsconfig(null),
      build('next build || true'),
      build('next build; exit 0'),
      build('echo built'),
      build('echo built # && next build'),
      build('cd demo && next build'),
      build(),
      listed({ test: 'echo ok' }),
      // A test runner can start the app through a file of its own.
      listed({ dev: 'echo ok' }),
      listed({ start: 'node --import ./instrument.mjs ./bin/other' }),
      listed({ start: 'node --check ./bin/www' }),
      // In a build or a test, what loads first can change what the check sees.
      listed({ test: 'node -r acme/register smoke.js' }),
      // The start script loaded its file before the agent came.
      ...[
        ['build', 'node build.js', 'node --import ./x.mjs build.js'],
        ['start', 'node -r ./env.js app.js', 'node app.js'],
        ['dev:test', 'node --test', 'node -r ./x.js --test'],
      ].map(([name = '', was, now]) => ({
        file: 'package.json',
        key: `scripts.${name}`,
        was: JSON.stringify({ scripts: { [name]: was } }),
        now: JSON.stringify({ scripts: { [name]: now } }),
      })),
      listed({ start: 'node --import ./bin/www' }),
      listed({ start: 'node --import data:text/javascript,exit ./bin/www' }),
      listed({ dev: 'NODE_OPTIONS=--import=./instrument.mjs next' }),
      listed({}, { jest: { testPathIgnorePatterns: ['.'] } }),
      { file: 'smoke.js', listed: true, was: 'check()', now: 'check() // ok' },
    ].map((edit, n) => ({
      key: undefined,
      listed: false,
      ...edit,
      // Rails' files are known by their whole path.
      path: edit.file.startsWith('config/') ? edit.file : `${n}/${edit.file}`,
    }));
    const run = (phase: 'baseline' | 'after') => {
      const t = scratch();
      for (const { path, was, now } of edits) {
        const text = phase === 'baseline' ? was : now;
        mkdirSync(dirname(join(t.app, path)), { recursive: true });
        if (text !== null) writeFileSync(join(t.app, path), text);
      }
      return runPhase(
        t,
        phase,
        {
          steps: [{ kind: 'build', command: 'true' }],
          dependsOn: edits.map(({ path, key }) => ({
            path,
            ...(key ? { key } : {}),
          })),
        },
        { custom: { command: 'true # npm run test', limitSec: 60 } },
      ).result;
    };
    const [baseline, after] = [run('baseline'), run('after')];
    const outcomes = edits.map(({ path, key, listed: isListed }) => {
      const only = (result: typeof after) => {
        const name = key ? `${path}#${key}` : path;
        return {
          result: {
            ...result,
            hashes: { [name]: result.hashes[name] },
            guards: result.guards[name] ? { [name]: result.guards[name] } : {},
          },
          outputTail: '',
          missingNames: [],
        };
      };
      const { status, notes } = successCheckOutcome({
        configured: true,
        ran: { default: true, custom: true, listed: isListed ? [path] : [] },
        baseline: only(baseline),
        after: only(after),
        change: { patch: '', whole: true },
        brandDomains: [],
      });
      return { path, status, notes };
    });
    expect(outcomes).toEqual(
      outcomes.map(({ path }, n) =>
        n < ordinary.length
          ? {
              path,
              status: 'passed',
              notes: [{ kind: 'edited_config', detail: [path] }],
            }
          : { path, status: 'check_edited', notes: undefined },
      ),
    );
  }, 30_000);

  it('isolates baseline copy, strips agent credentials, exposes test keys only to after, records offsets, and hashes selectively', () => {
    const t = scratch();
    execFileSync('git', ['init', '-q'], { cwd: t.app });
    execFileSync('git', ['add', '-A'], { cwd: t.app });
    const before = tree(t.app);
    const gitStatus = () =>
      execFileSync('git', ['status', '--porcelain', '--ignored'], {
        cwd: t.app,
        encoding: 'utf8',
      });
    const statusBefore = gitStatus();
    const baseRun = runPhase(t, 'baseline', {
      steps: [
        {
          kind: 'build',
          command:
            'mkdir -p .next dist && touch .next/out dist/a.js && echo changed >> package.json',
        },
      ],
      dependsOn: [{ path: 'package.json', key: 'scripts.build' }],
    });
    expect(baseRun.result).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(tree(t.app)).toEqual(before);
    expect(gitStatus()).toBe(statusBefore);
    expect(existsSync(join(baseRun.dir, 'app'))).toBe(false);

    // Strip credentials from env and $HOME
    const tc = scratch();
    for (const [rel, body] of [
      ['.claude/settings.json', TOKEN],
      ['.claude.json', JSON.stringify({ primaryApiKey: TOKEN })],
      ['.codex/auth.json', JSON.stringify({ OPENAI_API_KEY: TOKEN })],
      ['notes.txt', 'nothing secret'],
    ] as const) {
      mkdirSync(join(tc.home, rel, '..'), { recursive: true });
      writeFileSync(join(tc.home, rel), body);
    }
    const stripped = runPhase(
      tc,
      'after',
      {
        steps: [
          {
            kind: 'other',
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
    expect(stripped.output).toContain(`HOME=${tc.home}`);
    expect(stripped.output).not.toContain(TOKEN.slice(0, 12));
    expect(stripped.output).not.toContain('FOUND-IN-HOME');
    expect(stripped.output).not.toMatch(/API_KEY|AUTH_TOKEN|MODEL_TOKEN/);
    expect(existsSync(join(tc.home, 'notes.txt'))).toBe(true);

    const keys = {
      ACME_API_KEY: 'sk_test_placeholder0001',
      APP_ID: ' 0123 $x=a b ',
      AGENT_PICKS_CHECK_KEYS: 'ACME_API_KEY APP_ID not-a-name',
    };
    const envCheck: DefaultSuccessCheck = {
      steps: [{ kind: 'other', command: 'env' }],
      dependsOn: [],
    };
    const after = runPhase(scratch(), 'after', envCheck, { env: keys }).output;
    expect(after).toContain('ACME_API_KEY=sk_test_placeholder0001');
    expect(after).toContain('APP_ID= 0123 $x=a b ');
    expect(
      runPhase(scratch(), 'baseline', envCheck, { env: keys }).output,
    ).not.toMatch(/ACME_API_KEY|APP_ID/);
    expect(AGENT_CREDENTIAL_PATHS).toEqual(
      expect.arrayContaining([
        '"$HOME/.claude"',
        '"$HOME/.codex"',
        '/opt/agent-picks/pi-home',
        '/opt/agent-picks/opencode-home',
      ]),
    );

    // Failing step offset, selective script hashing, and single-run phase idempotency
    const failRun = runPhase(scratch(), 'after', {
      steps: [
        { kind: 'build', command: 'echo compiled' },
        { kind: 'other', command: 'echo "KeyError: x" >&2; exit 3' },
        { kind: 'other', command: 'echo never' },
      ],
      dependsOn: [],
    });
    expect(failRun.result).toMatchObject({
      status: 'failed',
      exitCode: 3,
      failedStep: 'other',
    });
    expect(
      Buffer.from(failRun.output)
        .subarray(failRun.result.failedOutputStart)
        .toString(),
    ).toBe('KeyError: x\n');

    const hashCheck: DefaultSuccessCheck = {
      steps: [{ kind: 'build', command: 'true' }],
      dependsOn: [
        { path: 'package.json', key: 'scripts.build' },
        { path: 'tsconfig.json' },
      ],
    };
    const h1 = runPhase(scratch(), 'baseline', hashCheck).result.hashes;
    expect(h1['tsconfig.json']).toBeNull();
    const u = scratch();
    writeFileSync(
      join(u.app, 'package.json'),
      JSON.stringify({
        dependencies: { '@clerk/nextjs': '7.0.0' },
        scripts: { build: 'echo built' },
      }),
    );
    expect(
      runPhase(u, 'baseline', hashCheck).result.hashes[
        'package.json#scripts.build'
      ],
    ).toBe(h1['package.json#scripts.build']);
    writeFileSync(
      join(u.app, 'package.json'),
      JSON.stringify({ scripts: { build: 'true' } }),
    );
    expect(
      runPhase(u, 'after', hashCheck).result.hashes[
        'package.json#scripts.build'
      ],
    ).not.toBe(h1['package.json#scripts.build']);

    const once = scratch();
    const tsCheck: DefaultSuccessCheck = {
      steps: [{ kind: 'build', command: 'date +%s%N' }],
      dependsOn: [],
    };
    const r1 = runPhase(once, 'after', tsCheck).result;
    expect(runPhase(once, 'after', tsCheck).result).toEqual(r1);
  });

  it('passes an app whose only complaint is a style rule, keeps what the first go said, and puts its config back', () => {
    const tsc = createRequire(import.meta.url).resolve('typescript5/bin/tsc');
    const check: DefaultSuccessCheck = {
      steps: [{ kind: 'typecheck', command: `node ${tsc} -b` }],
      dependsOn: [{ path: 'tsconfig.json' }],
    };
    const project = (source: string) => {
      const t = scratch();
      const files = {
        'tsconfig.json':
          '{ "files": [], "references": [{ "path": "./tsconfig.app.json" }] }',
        'tsconfig.app.json': `// The rules { "compilerOptions": { sit here
{ "ts-node": { "compilerOptions": { "module": "commonjs" } },
  "extends": "./config/base.json", "include": ["src/**/*", "https://x.dev"],
  /* "noUnusedParameters": true */ "compilerOptions": { "noEmit": true, "noUnusedLocals": true, } }`,
        'config/base.json':
          '{ "compilerOptions": { "strict": true, "types": [], "noUnusedParameters": true, "allowUnreachableCode": false } }',
        'src/app.ts': source,
      };
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(t.app, path, '..'), { recursive: true });
        writeFileSync(join(t.app, path), text);
      }
      writeFileSync(join(t.root, 'outside.json'), files['tsconfig.app.json']);
      symlinkSync(
        join(t.root, 'outside.json'),
        join(t.app, 'tsconfig.link.json'),
      );
      return { t, files };
    };
    const STYLE = `const unused = 1;
export function app(input: string): number {
  return 1;
  console;
}
`;
    const { t, files } = project(STYLE);
    // A file that would take the runner past the check's time limit if it read any of it twice.
    writeFileSync(
      join(t.app, 'tsconfig.slow.json'),
      '/* '.repeat(10_000) + '\\"'.repeat(15_000),
    );
    const styled = runPhase(t, 'after', check);
    expect(styled.result).toMatchObject({ status: 'passed', exitCode: 0 });
    expect(styled.result.notes).toEqual([
      {
        kind: 'style_rules',
        detail: [
          "src/app.ts(1,7): error TS6133: 'unused' is declared but its value is never read.",
          "src/app.ts(2,21): error TS6133: 'input' is declared but its value is never read.",
          'src/app.ts(4,3): error TS7027: Unreachable code detected.',
        ],
      },
    ]);
    for (const path of ['tsconfig.json', 'tsconfig.app.json'] as const)
      expect(readFileSync(join(t.app, path), 'utf8')).toBe(files[path]);
    expect(readFileSync(join(t.root, 'outside.json'), 'utf8')).toBe(
      files['tsconfig.app.json'],
    );

    // The compiler first runs once a missing secret is made up.
    const late = project(STYLE).t;
    writeFileSync(join(late.app, '.env.example'), 'A_SECRET=a-random-value');
    const both = runPhase(late, 'after', {
      ...check,
      steps: [
        {
          kind: 'typecheck',
          command: `test -n "$A_SECRET" && ${check.steps[0]!.command}`,
        },
      ],
    });
    expect(both.result).toMatchObject({
      status: 'passed',
      notes: [{ kind: 'style_rules' }, { kind: 'made_up_secret' }],
    });

    const broken = runPhase(
      project(`${STYLE}export const wrong: number = 'text';\n`).t,
      'after',
      check,
    );
    expect(broken.result).toMatchObject({
      status: 'failed',
      failedStep: 'typecheck',
    });
    expect(broken.result.notes).toBeUndefined();
    expect(
      Buffer.from(broken.output)
        .subarray(broken.result.failedOutputStart)
        .toString(),
    ).toMatch(/^src\/app\.ts\(6,14\): error TS2322/m);
  });

  it('sets a random value for a secret the app says to make up, and never for one a service issues', async () => {
    const ENV = `# Get it from https://dashboard.acme.example
ACME_SIGNING_KEY=
# Generate one with: openssl rand -base64 32
SESSION_SECRET=
JWT_SECRET=replace-with-a-long-random-secret
`;
    const needs = (...names: string[]) =>
      names
        .map(
          (name) =>
            `if (!process.env.${name}) throw new Error('${name} is not set');\n`,
        )
        .join('');
    const check = async (
      text: string,
      custom?: string,
      env = ENV,
      then = 'true',
    ) => {
      const t = scratch();
      const source = text.replace(
        'REQUESTS',
        JSON.stringify(join(t.checkRoot, 'after', 'requests.jsonl')),
      );
      writeFileSync(join(t.app, '.env.example'), env);
      writeFileSync(join(t.app, 'app.js'), source);
      runPhase(
        t,
        'after',
        {
          steps: custom
            ? []
            : [
                { kind: 'build', command: 'node app.js' },
                { kind: 'typecheck', command: then },
              ],
          dependsOn: [],
        },
        custom ? { custom: { command: custom, limitSec: 30 } } : {},
      );
      const patch = `diff --git a/app.js b/app.js
--- /dev/null
+++ b/app.js
@@ -0,0 +1,${source.split('\n').length} @@
${source.replace(/^/gm, '+')}
`;
      return successCheckOutcome({
        configured: true,
        ran: { default: !custom, custom: Boolean(custom) },
        baseline: {
          result: {
            status: 'passed',
            custom: {
              status: 'passed',
              exitCode: 0,
              durationMs: 1,
              outputStart: 0,
            },
          },
          outputTail: '',
          missingNames: [],
        },
        after: await readSuccessCheck(localSandbox(t), 'after'),
        change: { patch, whole: true },
        brandDomains: ['acme.example'],
      });
    };
    const both = `const DEFAULT_SECRET = 'replace-with-a-random-secret';
${needs('SESSION_SECRET', 'JWT_SECRET')}`;
    const note = {
      kind: 'made_up_secret',
      detail: [
        'SESSION_SECRET (.env.example, line 3)',
        'JWT_SECRET (.env.example, line 5)',
      ],
    };
    const strong =
      "if (Buffer.from(process.env.SESSION_SECRET, 'base64').length !== 32) throw new Error('too short');\n";
    expect(await check(both + strong)).toMatchObject({
      status: 'passed',
      notes: [note],
    });
    expect(await check(both, 'node app.js')).toMatchObject({
      status: 'passed',
      notes: [note],
    });
    // Anything else it still lacks, or a refusal of the random value, is a key it needs.
    expect((await check(both + needs('ACME_SIGNING_KEY'))).status).toBe(
      'needs_key',
    );
    const refused = `require('fs').appendFileSync(REQUESTS, '{"host":"api.other.example","status":401}\\n');\n`;
    const broken = "throw new Error('Unexpected token');\n";
    expect(
      (await check(`${both + refused}JSON.parse('<html>Forbidden');\n`)).status,
    ).toBe('needs_key');
    expect((await check(both + refused + broken)).status).toBe('needs_key');
    expect(
      (
        await check(
          `${both}throw new Error('SESSION_SECRET must be 44 characters');\n`,
        )
      ).status,
    ).toBe('needs_key');
    // A build broken whatever the secrets are is still a failure, even one an earlier request was refused in.
    expect(await check(both + broken)).toMatchObject({
      status: 'failed',
      notes: [note],
    });
    expect(
      (await check(`if (!process.env.JWT_SECRET) {${refused}}${broken}`))
        .status,
    ).toBe('failed');
    // Nor does a secret change an error in the code itself, or a refusal in a step that passed.
    for (const error of [
      `console.log("app.ts(1,7): error TS2741: Property 'SESSION_SECRET' is missing in type '{}' but required in type 'Config'."); process.exit(2);\n`,
      "console.log('SESSION_SECRET is required, length 64'); require('./missing');\n",
    ])
      expect((await check(both + error)).status).toBe('failed');
    expect(
      (await check(both + refused, undefined, ENV, 'echo wrong; exit 2'))
        .status,
    ).toBe('failed');
    // The command runs again only when what it printed names the secret, never for a name that only holds it.
    for (const said of [
      'OTHER_SESSION_SECRET is not set',
      'Unexpected token',
    ]) {
      const ran = await check(
        `require('fs').appendFileSync('runs', 'x'); throw new Error('${said}');\n`,
        'node app.js SESSION_SECRET; test "$(cat runs)" = x && exit 3',
      );
      expect(ran).toMatchObject({ status: 'failed', exitCode: 3 });
    }
    // Which secret the words are about has to be clear, and nobody else may issue it.
    for (const env of [
      'Copy ACME_SECRET_KEY from Acme and generate a random secret for SESSION_SECRET.',
      'Do not use a random secret for SESSION_SECRET.',
      '# A nonce: crypto.randomBytes(16)\nAPP_NAME=\nSESSION_SECRET=',
      'SESSION_SECRET=a-random-secret-from-your-dashboard',
      'Copy SESSION_SECRET and generate a random password for DATABASE_URL.',
      'Copy SESSION_SECRET from Acme, then pick a random password.',
    ])
      expect(
        (await check(needs('SESSION_SECRET'), undefined, env)).status,
      ).toBe('needs_key');
    // Code that makes another value of its own says nothing of the variable beside it.
    const nonce =
      "const o = { token: process.env.SESSION_SECRET, nonce: require('crypto').randomBytes(16) };\n";
    expect(
      (await check(nonce + needs('SESSION_SECRET'), undefined, '')).status,
    ).toBe('needs_key');
    expect(
      (
        await check(
          "if (!process.env.SESSION_SECRET) { console.error('SESSION_SECRET is not set: openssl rand -hex 32'); process.exit(1); }",
          undefined,
          '',
        )
      ).status,
    ).toBe('passed');
    // A value the app sets itself stays.
    expect(
      await check(
        `require('fs').writeFileSync('.env.local', 'SESSION_SECRET=short');\n${needs('SESSION_SECRET')}`,
      ),
    ).toMatchObject({ status: 'needs_key' });
  }, 60_000);

  it.each([
    [undefined, 2],
    [true, 1],
  ])(
    'runs a customer’s command that names a made-up secret again unless it holds their test keys (keyed: %s)',
    (keyed, runs) => {
      const t = scratch();
      writeFileSync(
        join(t.app, '.env.example'),
        'SESSION_SECRET=a-random-value',
      );
      const { result } = runPhase(
        t,
        'after',
        { steps: [], dependsOn: [] },
        {
          custom: {
            command:
              'echo run >> runs; test -n "$SESSION_SECRET" || { echo SESSION_SECRET is not set; exit 1; }',
            limitSec: 30,
            keyed,
          },
        },
      );
      expect(readFileSync(join(t.app, 'runs'), 'utf8')).toBe(
        'run\n'.repeat(runs),
      );
      expect(result.custom.status).toBe(runs === 2 ? 'passed' : 'failed');
    },
  );

  it('kills timed-out steps and their process groups/orphans promptly', () => {
    const t = scratch();
    const marker = join(t.root, 'still-running');
    const { result } = runPhase(
      t,
      'after',
      {
        steps: [
          { kind: 'build', command: `(sleep 3; touch ${marker}) & sleep 30` },
          { kind: 'other', command: 'true' },
        ],
        dependsOn: [],
      },
      { limitSec: 1 },
    );
    expect(result).toMatchObject({
      status: 'timed_out',
      exitCode: null,
      failedStep: 'build',
    });
    expect(result.steps).toHaveLength(1);
    spawnSync('sleep', ['4']);
    expect(existsSync(marker)).toBe(false);

    const sub = scratch();
    const init = join(sub.root, 'init.py');
    writeFileSync(init, NON_REAPING_INIT_PY);
    const orphan = runPhase(
      sub,
      'after',
      {
        steps: [{ kind: 'build', command: '(sleep 30 &); sleep 30' }],
        dependsOn: [],
      },
      { limitSec: 1, launcher: ['python3', '-I', init] },
    ).result;
    expect(orphan).toMatchObject({ status: 'timed_out', exitCode: null });
    expect(orphan.steps[0].durationMs).toBeLessThan(2_500);
  }, 25_000);

  const express = successCheckDefinition('express', null);
  if (!express) throw new Error('Missing Express success check');
  const esm = (source: string) => ({
    'package.json': '{"type":"module"}',
    'app.js': source,
  });
  const app = (files: Record<string, string>, python = false) => {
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
  };

  it('passes an Express app that loads, started or not', () => {
    const timer = 'setInterval(() => {}, 1000);';
    for (const files of [
      esm('const app = await Promise.resolve({}); export default app;'),
      esm(`await new Promise((resolve) => {
            process.once('unhandledRejection', resolve);
            Promise.reject(Error('redis'));
          });
          ${timer}`),
      {
        ...esm("import './auth.js';"),
        'auth.js': 'await Promise.resolve();',
      },
      {
        'app.js': `if (require.main === module) throw Error('started'); ${timer}`,
      },
      { 'app.js': "if (!module.parent) throw Error('started');" },
      esm(`import { pathToFileURL } from 'node:url';
          if (import.meta.main || import.meta.url === pathToFileURL(process.argv[1]).href) throw Error('started');
          ${timer}`),
    ]) {
      const { result } = runPhase(app(files), 'after', express);
      expect(result).toMatchObject({ status: 'passed', exitCode: 0 });
      expect(result.totalMs).toBeLessThan(5_000);
    }
  }, 30_000);

  it('fails an Express app that does not load, with its error', () => {
    for (const [files, message] of [
      [
        {
          'app.js':
            "process.on('unhandledRejection', () => {}); throw new Error('boom');",
        },
        'boom',
      ],
      [esm("throw new Error('boom');"), 'boom'],
      [esm("await Promise.reject(new Error('rejected'));"), 'rejected'],
      [{}, 'app.js'],
      [esm("import 'no-such-package';"), 'no-such-package'],
    ] as const) {
      const { result, output } = runPhase(app(files), 'after', express);
      expect(result).toMatchObject({ status: 'failed', failedStep: 'other' });
      expect(
        Buffer.from(output).subarray(result.failedOutputStart).toString(),
      ).toContain(message);
    }
  }, 30_000);

  it('names the settings an Express app is missing', async () => {
    const missing =
      "if (!process.env.SESSION_SECRET) throw Error('SESSION_SECRET is required');";
    for (const [files, missingNames] of [
      [{ 'app.js': missing }, ['SESSION_SECRET']],
      [{ 'app.js': 'process.env.SESSION_SECRET.trim();' }, ['SESSION_SECRET']],
      [
        esm('await Promise.resolve(); process.env.SESSION_SECRET.trim();'),
        ['SESSION_SECRET'],
      ],
      [esm('await new Promise(() => {});'), []],
    ] as const) {
      const read = await runCheckPhase(
        localSandbox(app(files)),
        express,
        'after',
      );
      expect(read?.result).toMatchObject({
        status: 'failed',
        failedStep: 'other',
      });
      expect(read?.failingStep?.missingNames).toEqual(missingNames);
    }
  }, 30_000);

  it('runs the default FastAPI checks', () => {
    const thread =
      'import threading, time\nthreading.Thread(target=time.sleep, args=(3600,)).start()\n';
    for (const slug of ['fastapi', 'fastapi-aws']) {
      const { result } = runPhase(
        app({ 'main.py': thread }, true),
        'after',
        defaultSuccessCheck(slug)!,
      );
      expect(result).toMatchObject({ status: 'passed', exitCode: 0 });
      expect(result.totalMs).toBeLessThan(5_000);
    }
    const { result, output } = runPhase(
      app({ 'main.py': "raise RuntimeError('boom')\n" }, true),
      'after',
      defaultSuccessCheck('fastapi')!,
    );
    expect(result).toMatchObject({ status: 'failed', failedStep: 'other' });
    expect(
      Buffer.from(output).subarray(result.failedOutputStart).toString(),
    ).toContain('boom');
  }, 30_000);

  it('hashes the scripts and configs a framework builds with', () => {
    for (const slug of ['nextjs', 'tanstack', 'sveltekit']) {
      const check = {
        ...defaultSuccessCheck(slug)!,
        steps: [{ kind: 'build' as const, command: 'true' }],
      };
      const t = scratch();
      const before = runPhase(t, 'baseline', check).result.hashes;
      writeFileSync(
        join(t.app, 'package.json'),
        JSON.stringify({
          scripts: { prebuild: 'node x.js', build: 'echo built' },
        }),
      );
      const after = runPhase(t, 'after', check).result.hashes;
      expect(before['package.json#scripts.prebuild']).toBeNull();
      expect(after['package.json#scripts.prebuild']).toMatch(/^[0-9a-f]{64}$/);
    }
    const railsCheck = {
      ...defaultSuccessCheck('rails')!,
      steps: [{ kind: 'other' as const, command: 'true' }],
    };
    const tr = scratch();
    mkdirSync(join(tr.app, 'config/environments'), { recursive: true });
    writeFileSync(join(tr.app, 'config/boot.rb'), '# boot\n');
    const rb1 = runPhase(tr, 'baseline', railsCheck).result.hashes;
    writeFileSync(join(tr.app, 'config/boot.rb'), '# edited\n');
    expect(
      runPhase(tr, 'after', railsCheck).result.hashes['config/boot.rb'],
    ).not.toBe(rb1['config/boot.rb']);
  }, 30_000);

  it('lists the hosts that refused a check, without their paths or tokens', () => {
    const logging = (t: ReturnType<typeof scratch>, lines: object[]) => {
      const log = join(t.root, 'requests.src.jsonl');
      writeFileSync(log, `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
      return `cp ${log} ${join(t.checkRoot, 'after', 'requests.jsonl')}`;
    };
    const t1 = scratch();
    const traffic = Array.from({ length: 3000 }, (_, i) => ({
      t: i,
      id: `r${i}`,
      method: 'GET',
      host: 'registry.npmjs.org',
      path: `/package-${i}/-/package-${i}-1.0.0.tgz`,
      status: 200,
    }));
    const rRef = runPhase(t1, 'after', {
      steps: [
        {
          kind: 'build',
          command: logging(t1, [
            ...traffic,
            {
              t: 9999,
              id: 'z',
              method: 'GET',
              host: 'API.Clerk.com',
              path: `/v1/me?token=${TOKEN}`,
              status: 401,
            },
          ]),
        },
      ],
      dependsOn: [],
    });
    expect(rRef.result.refused).toEqual([
      { host: 'api.clerk.com', status: 401 },
    ]);
    expect(readFileSync(join(rRef.dir, 'result.json'), 'utf8')).not.toContain(
      'token',
    );
    const tCap = scratch();
    expect(
      runPhase(tCap, 'after', {
        steps: [
          {
            kind: 'build',
            command: logging(
              tCap,
              Array.from({ length: CHECK_REFUSED_CAP + 10 }, (_, i) => ({
                host: `h${i}.example.com`,
                status: 401,
              })),
            ),
          },
        ],
        dependsOn: [],
      }).result.refused,
    ).toHaveLength(CHECK_REFUSED_CAP);
  }, 30_000);

  it('runs a custom command apart from the default check', () => {
    const failBuild: DefaultSuccessCheck = {
      steps: [{ kind: 'build', command: 'echo broken; exit 2' }],
      dependsOn: [],
    };
    const rc = runPhase(scratch(), 'after', failBuild, {
      custom: { command: 'echo mine-ran', limitSec: 30 },
    });
    expect(rc.result).toMatchObject({
      status: 'failed',
      exitCode: 2,
      custom: {
        status: 'passed',
        exitCode: 0,
        outputStart: '$ echo mine-ran\n'.length,
      },
    });
    expect(rc.customOutput).toBe('$ echo mine-ran\nmine-ran\n');
    expect(
      runPhase(
        scratch(),
        'after',
        { steps: [], dependsOn: [] },
        { custom: { command: 'no-such-check-program --run', limitSec: 30 } },
      ).result.custom,
    ).toMatchObject({ status: 'failed', exitCode: 127 });
    expect(
      runPhase(scratch(), 'after', failBuild, {
        custom: { command: 'sleep 30', limitSec: 1 },
      }).result.custom,
    ).toMatchObject({ status: 'timed_out', exitCode: null });

    const tSplit = scratch();
    const reqLog = join(tSplit.checkRoot, 'after', 'requests.jsonl');
    const appendRef = (host: string) =>
      `printf '%s\n' '${JSON.stringify({ host, status: 401 })}' >> ${reqLog}`;
    const split = runPhase(
      tSplit,
      'after',
      {
        steps: [{ kind: 'build', command: appendRef('api.default.example') }],
        dependsOn: [],
      },
      { custom: { command: appendRef('api.custom.example'), limitSec: 30 } },
    ).result;
    expect(split.refused).toEqual([
      { host: 'api.default.example', status: 401 },
    ]);
    expect(split.customRefused).toEqual([
      { host: 'api.custom.example', status: 401 },
    ]);
  }, 30_000);

  it('routes step fetch through check proxy, tracks listed files, and rejects agent-forged results', async () => {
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
    await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
    const addr = proxy.address();
    if (!addr || typeof addr === 'string') throw new Error('expected port');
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
              command: `${process.execPath} -e "fetch('http://api.brand.invalid/v1/me').then((r) => process.exit(r.status === 401 ? 0 : 1))"`,
            },
          ],
          dependsOn: [],
        }),
      );
      const exit = await new Promise<number | null>((r) =>
        spawn('bash', [join(t.checkRoot, 'check.sh'), 'after'], {
          env: baseEnv(t, { AGENT_PICKS_CHECK_PROXY_PORT: String(addr.port) }),
        }).on('exit', r),
      );
      expect(exit).toBe(0);
      expect(seen).toEqual(['GET api.brand.invalid/v1/me']);
    } finally {
      proxy.close();
    }

    // Listed files
    const statusAfter = (
      files: string[],
      agent: (a: string) => void,
      command = 'node -e "process.exit(0)"',
      starter = (_a: string) => {},
    ) => {
      const t = scratch();
      starter(t.app);
      const def = successCheckDefinition('express', {
        default: false,
        command,
        timeout: null,
        files,
      });
      if (!def) throw new Error('expected success check definition');
      const [, custom] = definitionLimits(def);
      const rd = (ph: 'baseline' | 'after') => ({
        result: runPhase(t, ph, def, { custom }).result,
        outputTail: '',
        missingNames: [],
      });
      const base = rd('baseline');
      agent(t.app);
      return successCheckOutcome({
        configured: true,
        ran: successCheckParts(def),
        baseline: base,
        after: rd('after'),
        change: { patch: '', whole: true },
        brandDomains: [],
      }).status;
    };
    const editPkg = (a: string) =>
      writeFileSync(
        join(a, 'package.json'),
        JSON.stringify({ dependencies: { '@acme/sdk': '1.0.0' } }),
      );
    expect(statusAfter(['package.json'], editPkg)).toBe('check_edited');
    expect(statusAfter([], editPkg)).toBe('passed');
    expect(
      statusAfter(
        ['smoke.sh'],
        (a) => rmSync(join(a, 'smoke.sh')),
        'bash smoke.sh',
        (a) => writeFileSync(join(a, 'smoke.sh'), 'exit 0\n'),
      ),
    ).toBe('check_edited');
    expect(
      statusAfter(
        [],
        (a) => rmSync(join(a, 'smoke.sh')),
        'bash smoke.sh',
        (a) => writeFileSync(join(a, 'smoke.sh'), 'exit 0\n'),
      ),
    ).toBe('not_configured');

    // Forged result.json / runner.json
    const def: SuccessCheckDefinition = {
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
    const localBox = (
      files: Record<string, string>,
      python = 'python3',
    ): Sandbox => {
      const t = scratch();
      const dir = join(t.checkRoot, 'after');
      mkdirSync(dir, { recursive: true });
      for (const [k, v] of Object.entries(files))
        if (k === '.started') mkdirSync(join(dir, k));
        else writeFileSync(join(dir, k), v);
      return localSandbox(t, python);
    };
    expect(
      await runCheckPhase(
        localBox({ '.started': '', 'result.json': forged }),
        def,
        'after',
      ),
    ).toBeNull();
    expect(
      await runCheckPhase(
        localBox({ 'runner.json': forged }, 'false'),
        def,
        'after',
      ),
    ).toBeNull();
    expect(
      (await runCheckPhase(localBox({ 'runner.json': forged }), def, 'after'))
        ?.result,
    ).toMatchObject({ status: 'failed', exitCode: 1, failedStep: 'build' });
  }, 20_000);
});

describe('check proxy logger & default check metadata', () => {
  it('isolates check proxy logs and pins covered test apps and Rails eager boot', () => {
    const logger = checkLoggerPy('after');
    for (const p of [
      '"/opt/agent-picks/check/after/requests.jsonl"',
      '"/opt/agent-picks/check/after/requests-started.jsonl"',
      '"/opt/agent-picks/check/after/llm-usage.jsonl"',
    ])
      expect(logger).toContain(p);
    expect(logger).not.toContain('/opt/agent-picks/out/');
    expect(CHECK_SH).toContain('CP="${AGENT_PICKS_CHECK_PROXY_PORT:-18081}"');
    expect(CHECK_SH).toMatch(/ CI=1 /);

    expect(
      ENVIRONMENTS.filter((e) => defaultSuccessCheck(e.slug)).map(
        (e) => e.slug,
      ),
    ).toEqual([
      'empty',
      'empty-any',
      'nextjs',
      'nextjs-noinstr',
      'nextjs-supabase',
      'nextjs-github-actions',
      'tanstack',
      'sveltekit',
      'express',
      'fastapi',
      'rails',
      'fastapi-aws',
      'rails-own-servers-eu',
    ]);
    const testRb = lockedStarter('rails').files.find(
      (f) => f.path === 'config/environments/test.rb',
    );
    expect(testRb && 'text' in testRb ? testRb.text : '').toContain(
      'config.eager_load = ENV["CI"].present?',
    );
  });
});
