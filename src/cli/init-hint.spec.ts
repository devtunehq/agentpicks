/**
 * ABOUTME: Pins the line `agentpicks init` ends with, which says how to run the setup it wrote:
 * as it is when signed out, since bundles then stay on this machine; with --no-upload where a key
 * here can't upload or AGENTPICKS_REQUIRE_UPLOAD makes a signed-out run refuse; signed in, with how
 * to check the sign-in; and that uploads need a git remote when the repository has none.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { TARGET } from './fake-devtune';
import { fakeHost } from './fake-host';
import { main } from './main';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-hint-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function git(...args: string[]) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  expect(r.status, r.stderr).toBe(0);
}

/** A committed Next.js app with Claude Code signed in, and a remote unless `remote` is false. */
function repository({ remote }: { remote: boolean }) {
  writeFileSync(
    join(dir, 'package.json'),
    JSON.stringify({ name: 'shop', dependencies: { next: '16.0.0' } }),
  );
  writeFileSync(join(dir, 'package-lock.json'), '{"lockfileVersion":3}');
  git('init', '-q');
  if (remote)
    git('remote', 'add', 'origin', 'https://github.com/acme/shop.git');
  git('add', '.');
  git(
    ...['-c', 'user.name=hint', '-c', 'user.email=hint@example.com'],
    ...['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'first'],
  );
}

/** The last two lines `init --category error-tracking --repo . --yes` prints, with `env` set. */
async function lastLines(env: Record<string, string>) {
  const lines: string[] = [];
  const errors: string[] = [];
  const io = fakeHost({
    commands: { claude: '2.1.322 (Claude Code)' },
    env: { ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000', ...env },
  });
  const code = await main(
    ['init', '--category', 'error-tracking', '--repo', '.', '--yes'],
    {
      io,
      out: (line) => lines.push(line),
      err: (line) => errors.push(line),
      cwd: dir,
      dockerfileDir: '/pkg/docker',
      stdinIsTerminal: false,
      interactive: false,
      ask: () => Promise.reject(new Error('init asked a question')),
    },
  );
  expect(code, errors.join('\n')).toBe(0);
  return lines.slice(-2);
}

const RUN = 'Next: agentpicks run error-tracking';
const SIGNED_OUT = 'Not signed in to DevTune: bundles stay on this machine.';
const LOGIN = 'To upload runs, run agentpicks login.';
const REQUIRED = `AGENTPICKS_REQUIRE_UPLOAD is set, so agentpicks run requires a DevTune sign-in. ${LOGIN}`;
const KEY = { DEVTUNE_API_KEY: TARGET.apiKey };
const PROJECT = { DEVTUNE_PROJECT_ID: TARGET.projectId };
const REQUIRE = { AGENTPICKS_REQUIRE_UPLOAD: '1' };

it.each([
  ['signed out', {}, [RUN, `${SIGNED_OUT} ${LOGIN}`]],
  ['a project id alone', PROJECT, [RUN, `${SIGNED_OUT} ${LOGIN}`]],
  ['signed out, upload required', REQUIRE, [`${RUN} --no-upload`, REQUIRED]],
  [
    'a project id alone, upload required',
    { ...PROJECT, ...REQUIRE },
    [`${RUN} --no-upload`, REQUIRED],
  ],
  [
    'a key with an unusable API address',
    { ...KEY, DEVTUNE_API_BASE_URL: 'x' },
    [
      `${RUN} --no-upload`,
      "The DevTune sign-in here can't upload. Run agentpicks whoami to check it before uploading.",
    ],
  ],
  [
    'a key',
    { ...KEY, DEVTUNE_API_BASE_URL: TARGET.baseUrl },
    [
      RUN,
      'Runs upload to DevTune. Run agentpicks whoami to check the sign-in first.',
    ],
  ],
  ['AGENTPICKS_NO_UPLOAD', { AGENTPICKS_NO_UPLOAD: '1', ...REQUIRE }, [RUN]],
] as const)('ends, with %s, with how to run it', async (_, env, expected) => {
  repository({ remote: true });
  expect((await lastLines(env)).slice(-expected.length)).toEqual(expected);
});

it('says uploads need a remote when signed out in a repository without one', async () => {
  repository({ remote: false });
  expect(await lastLines({})).toEqual([
    RUN,
    `${SIGNED_OUT} Uploads also require a git remote with a network address.`,
  ]);
});
