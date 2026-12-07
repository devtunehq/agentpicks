/**
 * ABOUTME: `agentpicks push --json` against a fake DevTune: one object listing each setup file with what push did, the
 * DevTune setup it is linked to and the snapshot digest it records, a refused file's reason in place of standard
 * error, push's exit code unchanged, and the files pushed before a later push throws still listed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import {
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
} from './fake-devtune';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';

const D = (c: string) => c.repeat(64);
const COPY_ID = '1a000000-0000-4000-8000-000000000002';

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-push-json-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

function context() {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({
      env: {
        DEVTUNE_API_KEY: TARGET.apiKey,
        DEVTUNE_PROJECT_ID: TARGET.projectId,
        DEVTUNE_API_BASE_URL: TARGET.baseUrl,
      },
    }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
  };
  return { ctx, lines, errors };
}

const write = (name: string, text: string) =>
  writeFileSync(join(repo, 'agentpicks', `${name}.yaml`), text);

/** Whatever route a category file's save takes, DevTune answers with the copy it saved. */
const saves = (...replies: Parameters<typeof stubFetch>[0][string]) => ({
  [`PUT ${SETUPS}`]: [...replies],
  [`PUT ${SETUPS.replace(/setup$/, 'job')}`]: [...replies],
});

it('lists each file with what push did and its link, and a refused one with why, exiting as push does', async () => {
  write(
    'errors',
    'from: error-tracking\nstacks: [nextjs]\nagents: [claude-code, muse-code]\n',
  );
  write('broken', 'from: error-tracking\nstacks: [nextjs]\nruns: 0\n');
  stubFetch({
    [`GET ${SETUPS}`]: [setupList([], ['muse_code'])],
    ...saves(savedSetup(COPY_ID, 'error-tracking-copy', D('b'))),
  });
  const push = context();
  expect(await main(['push', '--json'], push.ctx)).toBe(1);
  expect(push.errors).toEqual([]);
  expect(push.lines).toHaveLength(1);
  const { setups } = JSON.parse(push.lines[0]!) as {
    setups: Record<string, unknown>[];
  };
  expect(setups).toEqual([
    {
      name: 'broken',
      path: 'agentpicks/broken.yaml',
      id: null,
      snapshotDigest: null,
      result: 'refused',
      localOnly: [],
      checkSaved: null,
      changed: [],
      problem: expect.stringMatching(/^agentpicks\/broken\.yaml: runs: /),
    },
    {
      name: 'errors',
      path: 'agentpicks/errors.yaml',
      id: COPY_ID,
      snapshotDigest: D('b'),
      result: 'pushed',
      localOnly: ['muse-code'],
      checkSaved: null,
      changed: [],
      problem: null,
    },
  ]);

  // Pushed again, the file is in sync and sends nothing.
  stubFetch({
    [`GET ${SETUPS}`]: [
      setupList(
        [
          {
            id: COPY_ID,
            category_slug: 'error-tracking-copy',
            name: 'Error tracking',
            kind: 'copy',
            source_category_slug: 'error-tracking',
            snapshot_digest: D('b'),
            requests: {},
            tools: [],
            own_tool_key: null,
            competitor_tool_keys: [],
            environments: [],
            agent_models: [],
            building_blocks: null,
          },
        ],
        ['muse_code'],
      ),
    ],
  });
  const again = context();
  await main(['push', 'errors', '--json'], again.ctx);
  expect(
    (JSON.parse(again.lines.join('\n')) as { setups: { result: string }[] })
      .setups,
  ).toMatchObject([
    {
      name: 'errors',
      result: 'in_sync',
      id: COPY_ID,
      snapshotDigest: D('b'),
      checkSaved: null,
      problem: null,
    },
  ]);
});

it('still lists the files pushed before a later push throws', async () => {
  write(
    'a-errors',
    'from: error-tracking\nstacks: [nextjs]\nagents: [codex]\n',
  );
  write(
    'b-errors',
    'from: error-tracking\nstacks: [express]\nagents: [codex]\n',
  );
  stubFetch({
    [`GET ${SETUPS}`]: [setupList([])],
    ...saves(
      savedSetup(COPY_ID, 'error-tracking-copy', D('b')),
      new TypeError('fetch failed'),
    ),
  });
  const push = context();
  expect(await main(['push', '--json'], push.ctx)).toBe(1);
  expect(push.errors).toHaveLength(1);
  expect(
    (JSON.parse(push.lines.join('\n')) as { setups: { name: string }[] })
      .setups,
  ).toMatchObject([{ name: 'a-errors', result: 'pushed', id: COPY_ID }]);
});
