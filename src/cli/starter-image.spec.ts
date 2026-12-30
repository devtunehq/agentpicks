/**
 * ABOUTME: Which `agentpicks run` command saves the Rails app's image, driven through the CLI against a fake machine:
 * the one whose installs, with the runs already in its output folder, first make two.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { fakeRunMachine } from './fake-run-machine';
import { main } from './main';

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-starter-image-'));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

/** Runs the command on a machine with no images; how many times it built the app's image. */
async function builds(stack: string, runs: number, out = 'runs') {
  const m = fakeRunMachine(cwd);
  const argv = ['run', '--from', 'error-tracking', '--no-upload', '--out', out];
  const code = await main(
    [...argv, '--stack', stack, '--runs', String(runs)],
    m.ctx,
  );
  expect(code, m.events.join('\n')).toBe(0);
  return m.calls.filter(
    (args) => args[0] === 'build' && /-rails-[0-9a-f]{12}$/.test(args.at(-2)!),
  ).length;
}

it('saves Rails in the first command that brings its installs to two, and in no later one', async () => {
  expect(await builds('rails', 1)).toBe(0);
  expect(await builds('rails', 1)).toBe(1);
  // The image is gone from each fake machine, as one that can't be built would be: later commands don't try again.
  expect(await builds('rails', 1)).toBe(0);
  expect(await builds('rails', 4)).toBe(0);

  expect(await builds('rails', 2, 'other')).toBe(1);
  expect(await builds('nextjs', 4, 'other')).toBe(0);
});

it('counts the runs in a folder that also holds records it cannot read', async () => {
  // `+` sorts before a run's id, and `~` after it.
  for (const [name, manifest] of [
    ['+not-json', '{'],
    ['+oversized', `{}${' '.repeat(1024 * 1024)}`],
    ['~foreign', '{"name":"an app"}'],
  ] as const) {
    mkdirSync(join(cwd, 'runs', name), { recursive: true });
    writeFileSync(join(cwd, 'runs', name, 'manifest.json'), manifest);
  }
  expect(await builds('rails', 1)).toBe(0);
  expect(await builds('rails', 1)).toBe(1);
  expect(await builds('rails', 1)).toBe(0);
});
