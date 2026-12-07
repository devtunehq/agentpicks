/**
 * ABOUTME: The `push` commands `run`, `upload` and `pull` print name the setup file they read, as `push` run from the
 * same folder finds it: by name for the agentpicks folder's file of that name, else by its path, shell-quoted. Each
 * printed command is run through `push` against a fake DevTune, or through findSetup as push resolves it, and lands on
 * that file.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { findCategoryRequests } from '../catalogue/categories';
import type { Sandbox, SandboxProvider } from '../sandbox/provider';
import { findSetup } from '../setup/files';
import {
  completed,
  created,
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
} from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import { main, type CliContext } from './main';
import { suggestedCommand } from './suggested-command';

const D = (c: string) => c.repeat(64);
const COPY_ID = '1a000000-0000-4000-8000-000000000002';
const ERRORS = findCategoryRequests('error-tracking')!;
const RUN_ID = '0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21';

/** The project's unedited copy of error-tracking, which a new error-tracking file's push would land on. */
const HELD = {
  id: COPY_ID,
  category_slug: 'error-tracking-copy',
  name: 'Error tracking',
  kind: 'copy' as const,
  source_category_slug: 'error-tracking',
  snapshot_digest: D('b'),
  requests: Object.fromEntries(
    ['add', 'recommend', 'hosted', 'improve'].map((intent) => [
      intent,
      ERRORS.prompts.find((p) => p.intent === intent)?.text ?? null,
    ]),
  ),
  tools: [
    {
      tool_key: 'sentry',
      display_name: 'Sentry',
      brand_domain: 'sentry.io',
      signals: {
        packages: {},
        configNames: [],
        importPatterns: [],
        brandDomains: [],
      },
    },
  ],
  own_tool_key: 'sentry',
  competitor_tool_keys: [],
  environments: [
    { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' },
  ],
  agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
  building_blocks: null,
  check: { default: true, command: null, timeout: null, files: [] },
};

const SETUP = `from: error-tracking
requests:
  use: Add Sentry to this app, and report its errors to Sentry.
tools: {own: sentry}
stacks: [nextjs]
agents: [claude-code]
check:
  command: npm test
  files: [package.json]
`;

/** A sandbox that completes every run. */
function fakeProvider(): SandboxProvider {
  const box: Sandbox & { imageDigest(): Promise<string> } = {
    id: 'fake-container',
    async exec(command) {
      if (command.includes('/api/public/egress-ip'))
        return { exitCode: 0, stdout: '203.0.113.7\n', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async spawn() {},
    async writeFile() {},
    async readFile(path) {
      return (
        (
          {
            'meta.json': '{"exitCode":0,"wallSec":12.5}',
            'transcript.jsonl': '{"type":"result"}\n',
            'diff.patch': '+Sentry.init()\n',
          } as Record<string, string>
        )[path.split('/').at(-1)!] ?? null
      );
    },
    async destroy() {},
    imageDigest: async () => `sha256:${D('c')}`,
  };
  return { name: 'fake', create: async () => box, get: async () => box };
}

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-push-hints-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
  mkdirSync(join(repo, 'examples'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

/** A signed-in machine with Claude Code, in `cwd` under the repository. */
function context(cwd = '') {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.322 (Claude Code)' },
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000',
        DEVTUNE_API_KEY: TARGET.apiKey,
        DEVTUNE_PROJECT_ID: TARGET.projectId,
        DEVTUNE_API_BASE_URL: TARGET.baseUrl,
      },
    }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: join(repo, cwd),
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: true,
    docker: {
      version: async () => '29.9.2',
      platform: async () => 'linux/amd64',
      ...fakeImageDocker('linux/amd64'),
      provider: () => fakeProvider(),
    },
  };
  return { ctx, lines, errors };
}

/**
 * Runs the push `argv` from `cwd` against the fake DevTune and checks it saved `file` (relative to the repository) onto
 * the held setup and linked the file to the revision DevTune answered.
 */
async function pushes(argv: string[], cwd: string, file: string) {
  const calls = stubFetch({
    [`GET ${SETUPS}`]: [setupList([HELD])],
    [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
  });
  const push = context(cwd);
  expect(await main(argv, push.ctx), push.errors.join('\n')).toBe(0);
  expect(
    calls
      .filter((call) => call.method === 'PUT')
      .map((call) => JSON.parse(call.body!)),
  ).toMatchObject([{ setup: COPY_ID, snapshot_digest: D('b') }]);
  expect(parse(readFileSync(join(repo, file), 'utf8'))).toMatchObject({
    id: COPY_ID,
    synced: { setup: D('c') },
  });
}

/** DevTune's answers to one run's upload. */
const uploadReplies = () => ({
  [`POST ${UPLOADS}`]: [created(RUN_ID, [], {})],
  [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
});

describe('run, upload and pull name the setup file push finds', () => {
  // [case, the file, the folder run is run from, the setup run is given, the setup push is given]
  it.each([
    [
      'a file outside agentpicks/, by its path',
      'examples/my errors.yaml',
      '',
      'examples/my errors.yaml',
      'examples/my errors.yaml',
    ],
    [
      'a file outside agentpicks/, from its folder',
      'examples/my errors.yaml',
      'examples',
      'my errors.yaml',
      'my errors.yaml',
    ],
    [
      'a file outside agentpicks/ named as one inside it',
      'examples/errors.yaml',
      '',
      'examples/errors.yaml',
      'examples/errors.yaml',
    ],
    [
      'a file outside agentpicks/ with no .yaml, from its folder',
      'examples/errors',
      'examples',
      './errors',
      './errors',
    ],
    [
      'a file in agentpicks/, by its path from a subfolder',
      'agentpicks/errors.yaml',
      'examples',
      '../agentpicks/errors.yaml',
      'errors',
    ],
    [
      'a file in agentpicks/ whose name has a space',
      'agentpicks/my errors.yaml',
      '',
      'my errors',
      'my errors',
    ],
  ])(
    '%s: the use run refusal and the add run History line',
    async (_case, file, cwd, given, named) => {
      writeFileSync(join(repo, file), SETUP);
      // Another file in agentpicks/ of that name, which a bare name would push instead of a file outside it.
      if (!file.startsWith('agentpicks/'))
        writeFileSync(join(repo, 'agentpicks', 'errors.yaml'), SETUP);
      stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
      const use = context(cwd);
      expect(await main(['run', given, '--only', 'use'], use.ctx)).toBe(1);
      const push = suggestedCommand(use.errors.join('\n'));
      expect(push).toEqual(['push', named, '--link']);

      stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])], ...uploadReplies() });
      const add = context(cwd);
      expect(await main(['run', given], add.ctx), add.errors.join('\n')).toBe(
        0,
      );
      expect(suggestedCommand(add.lines.join('\n'))).toEqual(push);

      await pushes(push, cwd, file);
    },
  );

  it('names a linked file outside agentpicks/ with unpushed changes by its path', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    const pulled = join(repo, 'agentpicks', 'error-tracking.yaml');
    const moved = join(repo, 'examples', 'my errors.yaml');
    renameSync(pulled, moved);
    writeFileSync(
      moved,
      readFileSync(moved, 'utf8').replace('claude-code', 'codex'),
    );

    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const run = context();
    expect(await main(['run', 'examples/my errors.yaml'], run.ctx)).toBe(1);
    const [, setup] = suggestedCommand(run.errors.join('\n'));
    expect(findSetup(setup!, repo)).toBe(moved);
  });

  it('upload names a file in agentpicks/ whose name has a space, quoted', async () => {
    writeFileSync(join(repo, 'agentpicks', 'my errors.yaml'), SETUP);
    stubFetch({});
    const kept = context();
    expect(
      await main(
        ['run', 'my errors', '--only', 'use', '--no-check', '--no-upload'],
        kept.ctx,
      ),
      kept.errors.join('\n'),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const dir = join(repo, 'agentpicks-runs', id!);

    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const upload = context();
    expect(await main(['upload', dir], upload.ctx)).toBe(1);
    await pushes(
      suggestedCommand(upload.errors.join('\n')),
      '',
      'agentpicks/my errors.yaml',
    );
  });

  it('pull names a linked file in agentpicks/ whose name has a space, quoted, to push its changes', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    const moved = join(repo, 'agentpicks', 'my errors.yaml');
    renameSync(join(repo, 'agentpicks', 'error-tracking.yaml'), moved);
    writeFileSync(
      moved,
      readFileSync(moved, 'utf8').replace('claude-code', 'codex'),
    );

    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const pull = context();
    expect(await main(['pull', 'error-tracking'], pull.ctx)).toBe(1);
    await pushes(
      suggestedCommand(pull.errors.join('\n')),
      '',
      'agentpicks/my errors.yaml',
    );
  });
});
