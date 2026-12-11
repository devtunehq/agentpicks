/**
 * ABOUTME: The `push` commands `run`, `upload` and `pull` print name the setup file they read, as `push` run from the
 * same folder finds it: by name for the agentpicks folder's file of that name, else by its path, shell-quoted. Each
 * printed command is run through `push` against a fake DevTune, or through findSetup as push resolves it, and lands on
 * that file, with --link where DevTune already holds a setup of its job or category. The `pull` push's setup_changed
 * refusal and run's DevTune-changed refusal print (with --force when the file changed too) name the file the same
 * way, and run as printed it updates that file;
 * pull by path refuses a linked folder between the file and the repository root, and reports a file it can't read;
 * push refuses a file under one before it saves, plain and with --link. A
 * kept bundle uploads from the file it recorded, with or without .yaml, and from the agentpicks folder by name when
 * that path leaves the repository or the bundle recorded none; a kept use run is replaced by the push and use run upload
 * names. A signed-out run of an unlinked file names its push before upload, and its kept add run then files under the
 * setup, refused while the file holds changes not pushed.
 */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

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
  templateToolRows,
} from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import { main, type CliContext } from './main';
import { expectNamesRun, suggestedCommand } from './suggested-command';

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
    ...templateToolRows('error-tracking', ['sentry']),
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
function context(cwd = '', signedIn = true) {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.322 (Claude Code)' },
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000',
        ...(signedIn
          ? {
              DEVTUNE_API_KEY: TARGET.apiKey,
              DEVTUNE_PROJECT_ID: TARGET.projectId,
              DEVTUNE_API_BASE_URL: TARGET.baseUrl,
            }
          : {}),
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
 * the held setup, or as a new setup when DevTune holds none (`held` false), and linked the file to the revision
 * DevTune answered.
 */
async function pushes(argv: string[], cwd: string, file: string, held = true) {
  const calls = stubFetch({
    [`GET ${SETUPS}`]: [setupList(held ? [HELD] : [])],
    [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
  });
  const push = context(cwd);
  expect(await main(argv, push.ctx), push.errors.join('\n')).toBe(0);
  expect(
    calls
      .filter((call) => call.method === 'PUT')
      .map((call) => JSON.parse(call.body!)),
  ).toMatchObject(
    held ? [{ setup: COPY_ID, snapshot_digest: D('b') }] : [expect.any(Object)],
  );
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
      expect(push).toEqual(['push', named, '--link', '--setup', COPY_ID]);

      stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])], ...uploadReplies() });
      const add = context(cwd);
      expect(await main(['run', given], add.ctx), add.errors.join('\n')).toBe(
        0,
      );
      expect(suggestedCommand(add.lines.join('\n'))).toEqual(push);

      await pushes(push, cwd, file);
    },
  );

  it('a signed-out run of an unlinked file names its push before upload; its kept add run files under the setup once pushed, and is refused while the file holds changes not pushed', async () => {
    const path = join(repo, 'agentpicks', 'errors.yaml');
    writeFileSync(path, SETUP);
    stubFetch({});
    const run = context('', false);
    expect(await main(['run', 'errors'], run.ctx), run.errors.join('\n')).toBe(
      0,
    );
    expect(suggestedCommand(run.lines.join('\n'))).toEqual(['push', 'errors']);
    await pushes(['push', 'errors'], '', 'agentpicks/errors.yaml', false);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const bundle = join(repo, 'agentpicks-runs', id!);
    const linked = setupList([{ ...HELD, snapshot_digest: D('c') }]);

    const pushed = readFileSync(path, 'utf8');
    writeFileSync(path, pushed.replace('nextjs', 'express'));
    stubFetch({ [`GET ${SETUPS}`]: [linked] });
    const held = context();
    expect(await main(['upload', bundle], held.ctx)).toBe(1);
    expect(suggestedCommand(held.errors.join('\n'))).toEqual([
      'push',
      'errors',
    ]);

    writeFileSync(path, pushed);
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [linked],
      ...uploadReplies(),
    });
    const upload = context();
    expect(
      await main(['upload', bundle], upload.ctx),
      upload.errors.join('\n'),
    ).toBe(0);
    const sent = calls.find((call) => call.method === 'POST')!;
    expect(JSON.parse(sent.body!).request.category).toBe('error-tracking-copy');
  });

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

  /** Runs the use request of `file` (relative to the repository) with --no-upload; its bundle's folder. */
  async function kept(file: string) {
    stubFetch({});
    const run = context();
    expect(
      await main(
        ['run', file, '--only', 'use', '--no-check', '--no-upload'],
        run.ctx,
      ),
      run.errors.join('\n'),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    return join(repo, 'agentpicks-runs', id!);
  }

  it.each([
    ['alone', 'examples/errors.yaml', false],
    ['beside another agentpicks/errors.yaml', 'examples/errors.yaml', true],
    ['run by a path without .yaml', 'examples/errors', false],
  ])(
    'upload names a kept bundle’s file outside agentpicks/ by its path, and uploads under it once pushed, %s',
    async (_case, file, beside) => {
      writeFileSync(join(repo, file), SETUP);
      if (beside)
        writeFileSync(
          join(repo, 'agentpicks', 'errors.yaml'),
          SETUP.replace('claude-code', 'codex'),
        );
      const dir = await kept(file);
      expect(
        JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).setup,
      ).toMatchObject({ name: 'errors', path: file });

      stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
      const early = context();
      expect(await main(['upload', dir], early.ctx)).toBe(1);
      const push = suggestedCommand(early.errors.join('\n'));
      expect(push).toEqual(['push', file, '--link', '--setup', COPY_ID]);
      await pushes(push, '', file);

      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([{ ...HELD, snapshot_digest: D('c') }])],
        ...uploadReplies(),
      });
      const upload = context();
      expect(
        await main(['upload', dir], upload.ctx),
        upload.errors.join('\n'),
      ).toBe(0);
      expect(
        calls
          .filter((call) => call.method === 'POST' && call.url === UPLOADS)
          .map((call) => JSON.parse(call.body!).request.category),
      ).toEqual(['error-tracking-copy']);
    },
  );

  it('upload names a use run to replace a kept use run DevTune no longer holds, which runs as a use run', async () => {
    const file = 'examples/errors.yaml';
    const useRequest = (text: string) =>
      writeFileSync(
        join(repo, file),
        readFileSync(join(repo, file), 'utf8').replace(
          /report \w+ errors?/,
          text,
        ),
      );
    writeFileSync(join(repo, file), SETUP);
    await pushes(['push', file, '--link'], '', file);
    // A use run kept with changes not pushed, then other changes pushed: DevTune never holds what it asked.
    useRequest('report each error');
    const dir = await kept(file);
    useRequest('report every error');
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...HELD, snapshot_digest: D('c') }])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('e'))],
    });
    const push = context();
    expect(await main(['push', file], push.ctx), push.errors.join('\n')).toBe(
      0,
    );

    const moved = () => setupList([{ ...HELD, snapshot_digest: D('e') }]);
    stubFetch({ [`GET ${SETUPS}`]: [moved(), moved()] });
    const upload = context();
    expect(await main(['upload', dir], upload.ctx)).toBe(1);
    const run = suggestedCommand(upload.errors.join('\n'), 'run');
    expect(run).toEqual(['run', file, '--only', 'use']);

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [moved(), moved()],
      ...uploadReplies(),
    });
    const again = context();
    expect(await main(run, again.ctx), again.errors.join('\n')).toBe(0);
    expect(
      calls
        .filter((call) => call.method === 'POST' && call.url === UPLOADS)
        .map((call) => JSON.parse(call.body!).request),
    ).toMatchObject([{ category: 'error-tracking-copy', intent: 'use' }]);
  });

  it('upload names the push and then the use run that replace a kept use run of edits the file no longer holds, not yet pushed', async () => {
    const file = 'examples/errors.yaml';
    const useRequest = (text: string) =>
      writeFileSync(
        join(repo, file),
        readFileSync(join(repo, file), 'utf8').replace(
          /report \w+ errors?/,
          text,
        ),
      );
    writeFileSync(join(repo, file), SETUP);
    await pushes(['push', file, '--link'], '', file);
    useRequest('report each error');
    const dir = await kept(file);
    useRequest('report every error');

    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const upload = context();
    expect(await main(['upload', dir], upload.ctx)).toBe(1);
    const refusal = upload.errors.join('\n');
    const push = suggestedCommand(refusal);
    const run = suggestedCommand(refusal, 'run');
    expect([push, run]).toEqual([
      ['push', file],
      ['run', file, '--only', 'use'],
    ]);

    stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...HELD, snapshot_digest: D('c') }])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('e'))],
    });
    const pushed = context();
    expect(await main(push, pushed.ctx), pushed.errors.join('\n')).toBe(0);
    const moved = () => setupList([{ ...HELD, snapshot_digest: D('e') }]);
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [moved(), moved()],
      ...uploadReplies(),
    });
    const again = context();
    expect(await main(run, again.ctx), again.errors.join('\n')).toBe(0);
    expect(
      calls
        .filter((call) => call.method === 'POST' && call.url === UPLOADS)
        .map((call) => JSON.parse(call.body!).request.intent),
    ).toEqual(['use']);
  });

  it('upload reads the agentpicks folder by name, as for a bundle with no path, when the recorded path leaves the repository', async () => {
    writeFileSync(join(repo, 'examples', 'errors.yaml'), SETUP);
    const dir = await kept('examples/errors.yaml');
    const manifestPath = join(dir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    // The same file outside the repository: by a path above it, and through a link in it to a folder outside.
    const outside = mkdtempSync(join(tmpdir(), 'agentpicks-outside-'));
    try {
      writeFileSync(join(outside, 'errors.yaml'), SETUP);
      symlinkSync(outside, join(repo, 'linked'));
      const above = relative(repo, join(outside, 'errors.yaml'));
      const upload = async (path?: string) => {
        writeFileSync(
          manifestPath,
          JSON.stringify({ ...manifest, setup: { ...manifest.setup, path } }),
        );
        stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
        const ctx = context();
        expect(await main(['upload', dir], ctx.ctx)).toBe(1);
        return ctx.errors;
      };
      for (const path of [above, 'linked/errors.yaml']) {
        const refused = await upload(path);
        expect(refused).toHaveLength(1);
        expectNamesRun(refused[0], dir);
        expect(refused[0]).toContain(path);
      }
      // A bundle from agentpicks 0.13.0 or earlier records no path.
      const unrecorded = await upload();
      expect(unrecorded).toHaveLength(1);
      expectNamesRun(unrecorded[0], dir);
      expect(unrecorded[0]).toContain('errors');
      writeFileSync(join(repo, 'agentpicks', 'errors.yaml'), SETUP);
      for (const path of [above, 'linked/errors.yaml', undefined])
        expect(suggestedCommand((await upload(path)).join('\n'))).toEqual([
          'push',
          'errors',
          '--link',
          '--setup',
          COPY_ID,
        ]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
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

  it.each([
    ['DevTune changed', false, []],
    ['both changed', true, ['--force']],
  ])(
    'push names a linked file outside agentpicks/ by its path to pull, which updates that file: %s',
    async (_case, edited, flags) => {
      stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
      expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
      const moved = join(repo, 'examples', 'errors.yaml');
      renameSync(join(repo, 'agentpicks', 'error-tracking.yaml'), moved);
      if (edited)
        writeFileSync(
          moved,
          readFileSync(moved, 'utf8').replace('claude-code', 'codex'),
        );
      // Another file in agentpicks/ of that name, which a bare name would pull instead.
      writeFileSync(join(repo, 'agentpicks', 'errors.yaml'), SETUP);
      const changed = { ...HELD, snapshot_digest: D('d') };

      stubFetch({ [`GET ${SETUPS}`]: [setupList([changed])] });
      const push = context();
      expect(await main(['push', 'examples/errors.yaml'], push.ctx)).toBe(1);
      const pull = suggestedCommand(push.errors.join('\n'), 'pull');
      expect(pull).toEqual(['pull', 'examples/errors.yaml', ...flags]);

      stubFetch({ [`GET ${SETUPS}`]: [setupList([changed])] });
      const pulled = context();
      expect(await main(pull, pulled.ctx), pulled.errors.join('\n')).toBe(0);
      expect(parse(readFileSync(moved, 'utf8'))).toMatchObject({
        id: COPY_ID,
        synced: { setup: D('d') },
        agents: ['claude-code'],
      });
      expect(
        readFileSync(join(repo, 'agentpicks', 'errors.yaml'), 'utf8'),
      ).toBe(SETUP);
      expect(readdirSync(join(repo, 'agentpicks'))).toEqual(['errors.yaml']);
    },
  );

  it.each([
    ['DevTune alone changed', false, []],
    ['both changed', true, ['--force']],
  ])(
    'run names a linked file outside agentpicks/ whose DevTune setup changed by its path to pull, which updates that file: %s',
    async (_case, edited, flags) => {
      stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
      expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
      const moved = join(repo, 'examples', 'my errors.yaml');
      renameSync(join(repo, 'agentpicks', 'error-tracking.yaml'), moved);
      if (edited)
        writeFileSync(
          moved,
          readFileSync(moved, 'utf8').replace('claude-code', 'codex'),
        );
      const changed = () => setupList([{ ...HELD, snapshot_digest: D('d') }]);

      stubFetch({ [`GET ${SETUPS}`]: [changed()] });
      const run = context();
      expect(await main(['run', 'examples/my errors.yaml'], run.ctx)).toBe(1);
      const pull = suggestedCommand(run.errors.join('\n'), 'pull');
      expect(pull).toEqual(['pull', 'examples/my errors.yaml', ...flags]);

      stubFetch({ [`GET ${SETUPS}`]: [changed()] });
      const pulled = context();
      expect(await main(pull, pulled.ctx), pulled.errors.join('\n')).toBe(0);
      expect(parse(readFileSync(moved, 'utf8'))).toMatchObject({
        id: COPY_ID,
        synced: { setup: D('d') },
        agents: ['claude-code'],
      });
      expect(readdirSync(join(repo, 'agentpicks'))).toEqual([]);
    },
  );

  it('pull by path refuses to write through a linked folder above the file’s own folder, leaving the file it leads to', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    const pulled = join(repo, 'agentpicks', 'error-tracking.yaml');
    const linked = readFileSync(pulled, 'utf8');
    rmSync(pulled);
    const outside = mkdtempSync(join(tmpdir(), 'agentpicks-outside-'));
    try {
      mkdirSync(join(outside, 'sub'));
      writeFileSync(join(outside, 'sub', 'errors.yaml'), linked);
      symlinkSync(outside, join(repo, 'linked'));

      stubFetch({
        [`GET ${SETUPS}`]: [setupList([{ ...HELD, snapshot_digest: D('d') }])],
      });
      const pull = context();
      expect(await main(['pull', 'linked/sub/errors.yaml'], pull.ctx)).toBe(1);
      expect(pull.errors.join('\n')).toContain('linked is a symbolic link');
      expect(readFileSync(join(outside, 'sub', 'errors.yaml'), 'utf8')).toBe(
        linked,
      );
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it.each([
    [
      'DevTune holds a setup of its category',
      true,
      ['--link', '--setup', COPY_ID],
    ],
    ['DevTune holds none', false, []],
  ])(
    'pull refuses a setup file path that is not linked, naming the push that saves it, which does: %s',
    async (_case, held, flags) => {
      const file = 'examples/errors.yaml';
      writeFileSync(join(repo, file), SETUP);
      stubFetch({ [`GET ${SETUPS}`]: [setupList(held ? [HELD] : [])] });
      const pull = context();
      expect(await main(['pull', file], pull.ctx)).toBe(1);
      const push = suggestedCommand(pull.errors.join('\n'));
      expect(push).toEqual(['push', file, ...flags]);
      await pushes(push, '', file, held);
    },
  );

  it('pull reports why a setup file path does not read, rather than calling it unlinked', async () => {
    writeFileSync(join(repo, 'examples', 'errors.yaml'), 'from: [\n');
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const pull = context();
    expect(await main(['pull', 'examples/errors.yaml'], pull.ctx)).toBe(1);
    expect(pull.errors).toHaveLength(1);
    expect(pull.errors[0]).toMatch(/^examples\/errors\.yaml: /);
    expect(pull.errors[0]).not.toContain('linked');
  });
});

describe('push saves onto the exact setup a hint names', () => {
  const YOUNGER_ID = '1a000000-0000-4000-8000-000000000003';
  /** A second copy of error-tracking, younger than HELD, which DevTune lists after it. */
  const YOUNGER = {
    ...HELD,
    id: YOUNGER_ID,
    category_slug: 'error-tracking-copy-2',
    snapshot_digest: D('d'),
  };
  const puts = (calls: ReturnType<typeof stubFetch>) =>
    calls.filter((call) => call.method === 'PUT');

  it("pull's hint for the younger of two copies saves onto that copy only", async () => {
    // The younger copy pulls to agentpicks/error-tracking-2.yaml, where an unlinked file of its category is in the way.
    const file = 'agentpicks/error-tracking-2.yaml';
    writeFileSync(join(repo, file), SETUP);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])] });
    const pull = context();
    expect(await main(['pull', 'error-tracking-2'], pull.ctx)).toBe(1);
    const push = suggestedCommand(pull.errors.join('\n'));

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])],
      [`PUT ${SETUPS}`]: [
        savedSetup(YOUNGER_ID, 'error-tracking-copy-2', D('e')),
      ],
    });
    const pushed = context();
    expect(await main(push, pushed.ctx), pushed.errors.join('\n')).toBe(0);
    expect(puts(calls).map((call) => JSON.parse(call.body!))).toMatchObject([
      { setup: YOUNGER_ID, snapshot_digest: D('d') },
    ]);
    expect(parse(readFileSync(join(repo, file), 'utf8'))).toMatchObject({
      id: YOUNGER_ID,
      synced: { setup: D('e') },
    });
  });

  it('refuses to pick one of two copies, with or without --link, and saves nothing', async () => {
    writeFileSync(join(repo, 'agentpicks', 'errors.yaml'), SETUP);
    for (const argv of [
      ['push', 'errors'],
      ['push', 'errors', '--link'],
    ]) {
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])],
      });
      const push = context();
      expect(await main(argv, push.ctx)).toBe(1);
      expect(push.errors.join('\n')).toContain(YOUNGER_ID);
      expect(puts(calls)).toEqual([]);
    }
    expect(
      parse(readFileSync(join(repo, 'agentpicks', 'errors.yaml'), 'utf8')).id,
    ).toBeUndefined();
  });

  it('takes --setup by id only, saving nothing for a setup named by its name', async () => {
    writeFileSync(join(repo, 'agentpicks', 'errors.yaml'), SETUP);
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])],
    });
    expect(
      await main(
        ['push', 'errors', '--link', '--setup', 'error-tracking-2'],
        context().ctx,
      ),
    ).toBe(1);
    expect(puts(calls)).toEqual([]);
  });

  it('refuses --link onto a setup another setup file is linked to, naming it, and saves nothing', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    writeFileSync(join(repo, 'agentpicks', 'other.yaml'), SETUP);

    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const push = context();
    expect(await main(['push', 'other', '--link'], push.ctx)).toBe(1);
    expect(push.errors.join('\n')).toContain('agentpicks/error-tracking.yaml');
    expect(puts(calls)).toEqual([]);
    expect(
      parse(readFileSync(join(repo, 'agentpicks', 'other.yaml'), 'utf8')).id,
    ).toBeUndefined();
  });

  it("every file's push names a file whose name has a space as one argument", async () => {
    writeFileSync(join(repo, 'agentpicks', 'my setup.yaml'), SETUP);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const all = context();
    expect(await main(['push'], all.ctx)).toBe(1);
    await pushes(
      suggestedCommand(all.errors.join('\n')),
      '',
      'agentpicks/my setup.yaml',
    );
  });
});

describe('push refuses a setup file under a linked folder above its own folder before it saves', () => {
  let outside: string;
  beforeEach(() => {
    outside = mkdtempSync(join(tmpdir(), 'agentpicks-outside-'));
    mkdirSync(join(outside, 'sub'));
    writeFileSync(join(outside, 'sub', 'errors.yaml'), SETUP);
    symlinkSync(outside, join(repo, 'linked'));
  });
  afterEach(() => rmSync(outside, { recursive: true, force: true }));

  /** Pushes the file through the link, checking push exits 1, sends no PUT and leaves the file as it was. */
  async function refused(argv: string[], setups: unknown[]) {
    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList(setups)] });
    const push = context();
    expect(
      await main(['push', 'linked/sub/errors.yaml', ...argv], push.ctx),
    ).toBe(1);
    expect(calls.filter((call) => call.method === 'PUT')).toEqual([]);
    expect(readFileSync(join(outside, 'sub', 'errors.yaml'), 'utf8')).toBe(
      SETUP,
    );
    return push;
  }

  it('a new file, and --json lists it as refused with why', async () => {
    const plain = await refused([], []);
    expect(plain.lines).toEqual([]);
    expect(plain.errors).toEqual([
      'linked is a symbolic link, and agentpicks writes setup files only to a real file in a real directory. Remove the link and run the command again.',
    ]);

    const json = await refused(['--json'], []);
    expect(json.errors).toEqual([]);
    expect(JSON.parse(json.lines[0]!).setups).toEqual([
      expect.objectContaining({
        path: 'linked/sub/errors.yaml',
        result: 'refused',
        problem: plain.errors[0],
      }),
    ]);
  });

  it('--link onto the setup of its category, before it says what the save changes', async () => {
    // The file's request and check differ from HELD's, so without the refusal push would first name the fields it changes.
    const link = await refused(['--link'], [HELD]);
    expect(link.lines).toEqual([]);
    expect(link.errors.join('\n')).toContain('linked is a symbolic link');
  });
});

describe('run, upload and pull hints never pick a setup push would guess at', () => {
  const YOUNGER_ID = '1a000000-0000-4000-8000-000000000003';
  const YOUNGER = {
    ...HELD,
    id: YOUNGER_ID,
    category_slug: 'error-tracking-copy-2',
    snapshot_digest: D('d'),
  };
  const puts = (calls: ReturnType<typeof stubFetch>) =>
    calls.filter((call) => call.method === 'PUT');

  it('run names no setup of two copies, and the push it names saves nothing', async () => {
    writeFileSync(join(repo, 'agentpicks', 'errors.yaml'), SETUP);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])] });
    const use = context();
    expect(await main(['run', 'errors', '--only', 'use'], use.ctx)).toBe(1);
    const push = suggestedCommand(use.errors.join('\n'));
    expect(push).toEqual(['push', 'errors']);

    stubFetch({
      [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])],
      ...uploadReplies(),
    });
    const add = context();
    expect(await main(['run', 'errors'], add.ctx), add.errors.join('\n')).toBe(
      0,
    );
    expect(suggestedCommand(add.lines.join('\n'))).toEqual(push);

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([HELD, YOUNGER])],
    });
    expect(await main(push, context().ctx)).toBe(1);
    expect(puts(calls)).toEqual([]);
  });

  it("pull's hint, followed once its setup is replaced by another copy, saves nothing", async () => {
    writeFileSync(join(repo, 'agentpicks', 'error-tracking.yaml'), SETUP);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const pull = context();
    expect(await main(['pull', 'error-tracking'], pull.ctx)).toBe(1);
    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([YOUNGER])] });
    expect(
      await main(suggestedCommand(pull.errors.join('\n')), context().ctx),
    ).toBe(1);
    expect(puts(calls)).toEqual([]);
  });

  it('refuses --link of an edited copy of a linked file, and saves nothing', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    const pulled = readFileSync(
      join(repo, 'agentpicks', 'error-tracking.yaml'),
      'utf8',
    );
    writeFileSync(
      join(repo, 'agentpicks', 'copy.yaml'),
      pulled.replace('claude-code', 'codex'),
    );
    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const push = context();
    expect(await main(['push', 'copy', '--link'], push.ctx)).toBe(1);
    expect(push.errors.join('\n')).toContain('agentpicks/error-tracking.yaml');
    expect(puts(calls)).toEqual([]);
  });

  it('refuses --link onto a setup a file that fails its checks is linked to, and saves nothing', async () => {
    writeFileSync(
      join(repo, 'agentpicks', 'error-tracking.yaml'),
      `id: ${COPY_ID}\n${SETUP.replace('agents: [claude-code]', 'agents: claude-code')}`,
    );
    writeFileSync(join(repo, 'agentpicks', 'other.yaml'), SETUP);
    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const push = context();
    expect(await main(['push', 'other', '--link'], push.ctx)).toBe(1);
    expect(push.errors.join('\n')).toContain('agentpicks/error-tracking.yaml');
    expect(puts(calls)).toEqual([]);
  });

  it('refuses --link onto a setup a file links by a YAML alias, and saves nothing', async () => {
    writeFileSync(
      join(repo, 'agentpicks', 'error-tracking.yaml'),
      `x-id: &link ${COPY_ID}\nid: *link\n${SETUP}`,
    );
    writeFileSync(join(repo, 'agentpicks', 'other.yaml'), SETUP);
    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const push = context();
    expect(await main(['push', 'other', '--link'], push.ctx)).toBe(1);
    expect(push.errors.join('\n')).toContain('agentpicks/error-tracking.yaml');
    expect(puts(calls)).toEqual([]);
  });

  // Root reads a file whatever its mode.
  it.skipIf(process.getuid?.() === 0)(
    'refuses --link while another setup file can’t be read, naming it, and saves nothing',
    async () => {
      const locked = join(repo, 'agentpicks', 'error-tracking.yaml');
      writeFileSync(locked, `id: ${COPY_ID}\n${SETUP}`);
      chmodSync(locked, 0o000);
      writeFileSync(join(repo, 'agentpicks', 'other.yaml'), SETUP);
      const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
      const push = context();
      try {
        expect(await main(['push', 'other', '--link'], push.ctx)).toBe(1);
      } finally {
        chmodSync(locked, 0o644);
      }
      expect(push.errors.join('\n')).toContain(
        'agentpicks/error-tracking.yaml',
      );
      expect(puts(calls)).toEqual([]);
    },
  );

  it('run of a new file whose only setup another file links names push --new, which adds a setup', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    writeFileSync(join(repo, 'agentpicks', 'errors-2.yaml'), SETUP);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const use = context();
    expect(await main(['run', 'errors-2', '--only', 'use'], use.ctx)).toBe(1);
    const push = suggestedCommand(use.errors.join('\n'));
    expect(push).toEqual(['push', 'errors-2', '--new']);

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([HELD])],
      [`PUT ${SETUPS}`]: [
        savedSetup(YOUNGER_ID, 'error-tracking-copy-2', D('e')),
      ],
    });
    const added = context();
    expect(await main(push, added.ctx), added.errors.join('\n')).toBe(0);
    expect(puts(calls).map((call) => JSON.parse(call.body!))).toMatchObject([
      { new_setup: true, snapshot_digest: null },
    ]);
  });

  it('upload of a use run whose setup is gone names a new use run', async () => {
    const withUse = {
      ...HELD,
      requests: { ...HELD.requests, use: 'Add Sentry to this app.' },
    };
    stubFetch({ [`GET ${SETUPS}`]: [setupList([withUse])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    stubFetch({});
    const kept = context();
    expect(
      await main(
        ['run', 'error-tracking', '--only', 'use', '--no-check', '--no-upload'],
        kept.ctx,
      ),
      kept.errors.join('\n'),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );

    stubFetch({ [`GET ${SETUPS}`]: [setupList([YOUNGER])] });
    const upload = context();
    expect(
      await main(['upload', join(repo, 'agentpicks-runs', id!)], upload.ctx),
    ).toBe(1);
    expect(suggestedCommand(upload.errors.join('\n'), 'run')).toEqual([
      'run',
      'error-tracking',
      '--only',
      'use',
    ]);
  });

  it('upload of a run whose setup is gone names the push --new and the new run that uploads', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([HELD])] });
    const kept = context();
    expect(
      await main(['run', 'error-tracking', '--no-upload'], kept.ctx),
      kept.errors.join('\n'),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );

    stubFetch({ [`GET ${SETUPS}`]: [setupList([YOUNGER])] });
    const upload = context();
    expect(
      await main(['upload', join(repo, 'agentpicks-runs', id!)], upload.ctx),
    ).toBe(1);
    const said = upload.errors.join('\n');
    expect(suggestedCommand(said)).toEqual(['push', 'error-tracking', '--new']);
    expect(suggestedCommand(said, 'run')).toEqual(['run', 'error-tracking']);
  });
});
