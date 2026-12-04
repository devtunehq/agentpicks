/**
 * ABOUTME: Exercises init's default bundle ignore rule against temporary Git work trees.
 */
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { fakeHost } from './fake-host';
import { initFixture } from './init-test-fixture';
import { main } from './main';

const INIT = ['init', '--category', 'error-tracking', '--stack', 'express'];
const ALL_SETUP_ANSWERS = [
  '--tool',
  'none',
  '--competitors',
  'all',
  '--agent',
  'any',
  '--runs',
  '1',
  '--name',
  'error-tracking',
];
const ADDED = 'Added agentpicks-runs/ to .gitignore';

let dir: string;
let root: string;
let ignore: string;
const { write, git, context } = initFixture(() => root);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-gitignore-'));
  root = join(dir, 'repo');
  ignore = join(root, '.gitignore');
  write('README.md', '# Test repository\n');
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

it('creates .gitignore with --yes and adds nothing on the next init', async () => {
  git('init', '-q');
  const first = context(fakeHost(), null);
  expect(
    await main([...INIT, '--yes'], first.ctx),
    first.errors.join('\n'),
  ).toBe(0);
  expect(first.lines.filter((line) => line === ADDED)).toEqual([ADDED]);
  expect(readFileSync(ignore, 'utf8')).toBe('agentpicks-runs/\n');
  write('agentpicks-runs/x', 'bundle');
  git('check-ignore', '-q', 'agentpicks-runs/x');

  const second = context(fakeHost(), null);
  expect(
    await main([...INIT, '--yes', '--force'], second.ctx),
    second.errors.join('\n'),
  ).toBe(0);
  expect(second.lines).not.toContain(ADDED);
  expect(readFileSync(ignore, 'utf8')).toBe('agentpicks-runs/\n');
});

it('appends on its own line at the work tree root from a subdirectory', async () => {
  git('init', '-q');
  write('.gitignore', '/agentpicks-runs/');
  write('app/README.md', '# App\n');
  const run = context(fakeHost(), null);
  run.ctx.cwd = join(root, 'app');
  expect(await main([...INIT, '--yes'], run.ctx), run.errors.join('\n')).toBe(
    0,
  );
  expect(run.lines).toContain(ADDED);
  expect(readFileSync(ignore, 'utf8')).toBe(
    '/agentpicks-runs/\nagentpicks-runs/\n',
  );
  expect(existsSync(join(run.ctx.cwd, '.gitignore'))).toBe(false);
  write('app/agentpicks-runs/x', 'bundle');
  git('check-ignore', '-q', 'app/agentpicks-runs/x');
});

it('leaves a broader ignore pattern alone', async () => {
  git('init', '-q');
  write('.gitignore', 'agentpicks-*/\n');
  const run = context(fakeHost(), []);
  expect(await main([...INIT, ...ALL_SETUP_ANSWERS], run.ctx)).toBe(0);
  expect(run.lines).not.toContain(ADDED);
  expect(run.questions).toEqual([]);
  expect(readFileSync(ignore, 'utf8')).toBe('agentpicks-*/\n');
});

it.each([
  ['', true],
  ['no', false],
] as const)('accepts the interactive answer %j', async (answer, added) => {
  git('init', '-q');
  const run = context(fakeHost(), [answer]);
  expect(
    await main([...INIT, ...ALL_SETUP_ANSWERS], run.ctx),
    run.errors.join('\n'),
  ).toBe(0);
  expect(run.questions).toEqual([
    'Add agentpicks-runs/ to .gitignore? [Yes]: ',
  ]);
  expect(run.lines.includes(ADDED)).toBe(added);
  expect(existsSync(ignore)).toBe(added);
});

it.each([false, true])(
  'does nothing without a Git work tree or a Git executable (work tree exists: %s)',
  async (workTree) => {
    if (workTree) {
      git('init', '-q');
      vi.stubEnv('PATH', dir);
    }
    const run = context(fakeHost(), null);
    expect(await main([...INIT, '--yes'], run.ctx), run.errors.join('\n')).toBe(
      0,
    );
    expect(run.lines).not.toContain(ADDED);
    expect(existsSync(ignore)).toBe(false);
  },
);

it('keeps a symlinked .gitignore from writing outside the work tree', async () => {
  git('init', '-q');
  write('../outside', 'node_modules/\n');
  const outside = join(dir, 'outside');
  symlinkSync(outside, ignore);
  const run = context(fakeHost(), null);
  expect(await main([...INIT, '--yes'], run.ctx)).toBe(0);
  expect(run.lines).not.toContain(ADDED);
  expect(readFileSync(outside, 'utf8')).toBe('node_modules/\n');
});

it.skipIf(process.getuid?.() === 0)(
  'finishes init with a warning when .gitignore is not writable',
  async () => {
    git('init', '-q');
    write('.gitignore', 'node_modules/\n');
    chmodSync(ignore, 0o444);
    const run = context(fakeHost(), null);
    expect(await main([...INIT, '--yes'], run.ctx)).toBe(0);
    expect(run.errors).toContain(
      `Couldn't add agentpicks-runs/ to .gitignore: ${ignore} isn't writable.`,
    );
    expect(run.lines.some((line) => line.startsWith('Next:'))).toBe(true);
    expect(readFileSync(ignore, 'utf8')).toBe('node_modules/\n');
  },
);
