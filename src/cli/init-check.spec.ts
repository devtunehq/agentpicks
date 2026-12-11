/**
 * ABOUTME: `agentpicks init`'s warning when --check-files lists a file agents often edit: it still writes the setup
 * file, and wraps the warning to 80 columns as its other prose.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { initFixture, MACHINE } from './init-test-fixture';
import { main } from './main';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-check-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const { nextApp, context, setup } = initFixture(() => dir);

it('warns, and still writes, when --check-files lists a file agents often edit', async () => {
  nextApp();
  const { ctx, errors } = context(MACHINE(), null);
  const argv = ['--check', 'node smoke.js', '--check-files'];
  expect(
    await main(['init', ...argv, 'smoke.js,package.json', '--yes'], ctx),
  ).toBe(0);
  expect(setup('error-tracking').check?.files).toEqual([
    'smoke.js',
    'package.json',
  ]);
  const warning = errors.join(' ');
  expect(warning).toContain('package.json');
  expect(warning).not.toContain('smoke.js');
  expect(errors.every((line) => line.length <= 80)).toBe(true);
  const quiet = context(MACHINE(), null);
  const name = ['--name', 'quiet', '--yes'];
  expect(await main(['init', ...argv, 'smoke.js', ...name], quiet.ctx)).toBe(0);
  expect(quiet.errors).toEqual([]);
});
