/**
 * ABOUTME: Each DevTune credential state against each command that reads it: no login at all, a
 * DEVTUNE_API_KEY alone (whose project DevTune names), a key with its own project id, a key with
 * another project's id, and a saved sign-in, for run, upload, push, list and whoami; logout; and the page
 * upload prints for a run.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findCategoryRequests } from '../catalogue/categories';
import type { Sandbox, SandboxProvider } from '../sandbox/provider';
import { NO_PROJECT_HINT } from './devtune-login';
import {
  completed,
  created,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
  templateToolRows,
} from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import {
  CONNECTION,
  connection as sessionConnection,
  savedSession,
} from './fake-oauth';
import type { HostIo } from './host';
import { main, type CliContext } from './main';

const OTHER = '99999999-2222-4333-8444-555555555555';
const RUN_ID = '0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21';
const AGENT_ENV = { ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000' };

/** The credential states of the States table, as a machine's environment and whether a sign-in is saved. */
const STATES = {
  none: { env: {} },
  'key only': {
    env: {
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    },
  },
  'key + matching project id': {
    env: {
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_PROJECT_ID: TARGET.projectId,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    },
  },
  'key + different project id': {
    env: {
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_PROJECT_ID: OTHER,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    },
  },
  'saved sign-in': { env: { DEVTUNE_API_BASE_URL: TARGET.baseUrl } },
} satisfies Record<string, { env: Record<string, string> }>;
type State = keyof typeof STATES;

const MISMATCH = `DEVTUNE_API_KEY belongs to project Test project (${TARGET.projectId}), and DEVTUNE_PROJECT_ID names project ${OTHER}. Unset DEVTUNE_PROJECT_ID to use the API key's project, or set an API key for ${OTHER}.`;

/** A sandbox whose agent run completes and writes a bundle. */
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
    imageDigest: async () => `sha256:${'c'.repeat(64)}`,
  };
  return { name: 'fake', create: async () => box, get: async () => box };
}

function context(io: HostIo) {
  const lines: string[] = [];
  const errors: string[] = [];
  const dockerCalls: string[] = [];
  const ctx: CliContext = {
    io,
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: true,
    docker: {
      version: async () => (dockerCalls.push('version'), '29.9.2'),
      platform: async () => 'linux/amd64',
      ...fakeImageDocker('linux/amd64'),
      provider: () => fakeProvider(),
    },
  };
  return { ctx, lines, errors, dockerCalls };
}

/**
 * A machine in `state`, whose login lives on disk under the test's own config directory, since a
 * saved sign-in is read and renewed there.
 */
function host(state: State, env: Record<string, string> = {}): HostIo {
  if (state === 'saved sign-in') {
    mkdirSync(dirname(saved()), { recursive: true, mode: 0o700 });
    writeFileSync(
      saved(),
      JSON.stringify(savedSession(Date.now() + 3_600_000)),
      { mode: 0o600 },
    );
  }
  const io = fakeHost({
    commands: { claude: '2.1.322 (Claude Code)' },
    env: {
      ...AGENT_ENV,
      XDG_CONFIG_HOME: config,
      ...STATES[state].env,
      ...env,
    },
  });
  return {
    ...io,
    readFile: (path) => {
      try {
        return readFileSync(path, 'utf8');
      } catch {
        return io.readFile(path);
      }
    },
  };
}

/** The project's unedited copy of ci, which push and list read. */
function ciCopy() {
  return {
    id: '1a000000-0000-4000-8000-0000000000c1',
    category_slug: 'ci-copy',
    name: 'CI/CD',
    kind: 'copy',
    source_category_slug: 'ci',
    snapshot_digest: 'b'.repeat(64),
    requests: Object.fromEntries(
      findCategoryRequests('ci')!.prompts.map((p) => [p.intent, p.text]),
    ),
    tools: templateToolRows('ci'),
    own_tool_key: null,
    competitor_tool_keys: [],
    environments: [
      { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' },
    ],
    agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
    building_blocks: null,
  };
}

/** Every answer a command may read, and in `state` a sign-in's /connection, which a key's is answered without. */
function devtune(state: State = 'none') {
  return stubFetch({
    ...(state === 'saved sign-in'
      ? { [`GET ${CONNECTION}`]: [sessionConnection(), sessionConnection()] }
      : {}),
    [`GET ${SETUPS}`]: [setupList([ciCopy()]), setupList([ciCopy()])],
    [`POST ${UPLOADS}`]: [created(RUN_ID, [], {})],
    [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
  });
}

/** Writes a bundle with a run that keeps it on this machine, and resolves to its directory. */
async function localBundle() {
  const { ctx } = context(host('none'));
  expect(await main(['run', 'errors', '--no-upload'], ctx)).toBe(0);
  const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
    (name) => !name.startsWith('.'),
  );
  return join(repo, 'agentpicks-runs', id!);
}

let repo: string;
let config: string;
const saved = () => join(config, 'agentpicks', 'credentials.json');
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-states-'));
  config = mkdtempSync(join(tmpdir(), 'agentpicks-config-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
  writeFileSync(
    join(repo, 'agentpicks', 'errors.yaml'),
    'from: error-tracking\nstacks: [nextjs]\n',
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
  rmSync(config, { recursive: true, force: true });
});

describe('run', () => {
  it('signed out with the upload required, refuses before Docker, naming what is missing and --no-upload', async () => {
    const calls = devtune();
    const run = context(host('none', { AGENTPICKS_REQUIRE_UPLOAD: '1' }));
    expect(await main(['run', 'errors'], run.ctx)).toBe(1);
    expect(run.errors).toEqual([
      "Uploading runs needs a DevTune sign-in or project API key: DEVTUNE_API_KEY isn't set, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key. Pass --no-upload to keep bundles on this machine.",
    ]);
    expect(run.dockerCalls).toEqual([]);
    expect(calls).toEqual([]);
  });

  it.each(['key only', 'key + matching project id', 'saved sign-in'] as const)(
    'with %s, uploads to the project',
    async (state) => {
      const calls = devtune(state);
      const run = context(host(state));
      expect(
        await main(['run', 'errors'], run.ctx),
        run.errors.join('\n'),
      ).toBe(0);
      expect(run.lines).toContain(
        `Uploads each bundle to DevTune project ${TARGET.projectId} once written.`,
      );
      expect(
        calls.filter((c) => c.method === 'POST').map((c) => c.url),
      ).toEqual([UPLOADS, `${UPLOADS}/${RUN_ID}/complete`]);
    },
  );

  it('with a key and another project id, refuses before Docker, naming both', async () => {
    devtune();
    const run = context(host('key + different project id'));
    expect(await main(['run', 'errors'], run.ctx)).toBe(1);
    expect(run.errors).toEqual([MISMATCH]);
    expect(run.dockerCalls).toEqual([]);
  });
});

describe('upload', () => {
  it("with a key and its project id, uploads when DevTune can't say the key's project", async () => {
    const bundle = await localBundle();
    const calls = stubFetch({
      [`GET ${CONNECTION}`]: [{ status: 503, body: {} }],
      [`POST ${UPLOADS}`]: [created(RUN_ID, [], {})],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    const upload = context(host('key + matching project id'));
    expect(
      await main(['upload', bundle], upload.ctx),
      upload.errors.join('\n'),
    ).toBe(0);
    expect(
      calls
        .filter((c) => c.method === 'POST')
        .map((c) => `${c.method} ${c.url}`),
    ).toEqual([`POST ${UPLOADS}`, `POST ${UPLOADS}/${RUN_ID}/complete`]);
  });

  it('names the key DevTune refused for a scope it lacks', async () => {
    const bundle = await localBundle();
    stubFetch({
      [`POST ${UPLOADS}`]: [
        {
          status: 403,
          body: {
            error: 'forbidden',
            message:
              'API key scope does not allow access to "agent_picks.run" endpoints',
          },
        },
      ],
    });
    const upload = context(host('key only'));
    expect(await main(['upload', bundle], upload.ctx)).toBe(1);
    expect(upload.errors.join('\n')).toContain(
      'API key scope does not allow access to "agent_picks.run" endpoints (the API key in DEVTUNE_API_KEY).',
    );
  });

  it('refuses a sign-in without agent_picks.run, without offering --no-upload, a run flag', async () => {
    const bundle = await localBundle();
    stubFetch({
      [`GET ${CONNECTION}`]: [
        sessionConnection(['project.read', 'visibility.read']),
      ],
    });
    const upload = context(host('saved sign-in'));
    expect(await main(['upload', bundle], upload.ctx)).toBe(1);
    expect(upload.errors).toEqual([
      "This sign-in can't upload runs to Acme now: it lacks the agent_picks.run scope. Your role on the project doesn't allow it, the project is paused, or it was unselected when you signed in. Run agentpicks login again once it can be granted, or ask an account owner for access.",
    ]);
  });
});

describe('push', () => {
  /** Pulls the project's copy of ci, then pushes it: it is in sync, so nothing is sent. */

  it('signed out, refuses naming what is missing', async () => {
    const calls = devtune();
    const push = context(host('none'));
    expect(await main(['push', 'errors'], push.ctx)).toBe(1);
    expect(push.errors).toEqual([
      "Pushing or pulling setups needs a DevTune sign-in or project API key: DEVTUNE_API_KEY isn't set, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.",
    ]);
    expect(calls).toEqual([]);
  });
});

describe('list', () => {
  it('prints the files and DevTune setups as JSON with --json, agents by their --agent names', async () => {
    devtune('key only');
    const list = context(host('key only'));
    expect(await main(['list', '--json'], list.ctx)).toBe(0);
    expect(list.errors).toEqual([]);
    expect(JSON.parse(list.lines.join('\n'))).toEqual({
      devtune: true,
      problem: null,
      setups: [
        {
          name: 'errors',
          where: 'local',
          sync: null,
          job: expect.any(String),
          from: 'error-tracking',
          stacks: ['nextjs'],
          repo: null,
          agents: null,
          runs: 1,
          problem: null,
        },
        expect.objectContaining({
          name: 'ci',
          where: 'devtune',
          sync: null,
          from: 'ci',
          agents: ['claude-code'],
        }),
      ],
    });
  });
});

/** How each launcher sets the environment agentpicks reads, and the command its hints then name. */

describe('whoami', () => {
  it('signed out, prints JSON saying so with --json and exits 1', async () => {
    const whoami = context(host('none'));
    expect(await main(['whoami', '--json'], whoami.ctx)).toBe(1);
    expect(whoami.errors).toEqual([]);
    expect(JSON.parse(whoami.lines.join('\n'))).toEqual({
      signedIn: false,
      devtune: null,
      project: null,
      from: null,
      path: null,
      problem:
        'Not signed in to DevTune. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    });
  });

  it('prints the API, the project and where the login came from as JSON with --json, never the key', async () => {
    devtune('saved sign-in');
    const whoami = context(host('saved sign-in'));
    expect(await main(['whoami', '--json'], whoami.ctx)).toBe(0);
    expect(JSON.parse(whoami.lines.join('\n'))).toEqual({
      signedIn: true,
      devtune: TARGET.baseUrl,
      project: { id: TARGET.projectId, name: 'Acme' },
      from: 'saved sign-in',
      path: saved(),
      problem: null,
    });
  });

  it('says what DevTune refused about a key, naming where it came from, never the key', async () => {
    stubFetch({
      [`GET ${CONNECTION}`]: [
        {
          status: 401,
          body: { error: 'unauthorized', message: 'Invalid API key' },
        },
      ],
    });
    const whoami = context(host('key only'));
    expect(await main(['whoami'], whoami.ctx)).toBe(1);
    expect(whoami.errors).toEqual([
      'DevTune refused the API key in DEVTUNE_API_KEY: Invalid API key. Copy the API key again from API Keys in DevTune, or unset DEVTUNE_API_KEY and run agentpicks login.',
    ]);
    // What is configured, then the refusal: no line says the key works.
    expect(whoami.lines).toEqual([
      `DevTune:  ${TARGET.baseUrl}`,
      'Project:  unknown',
      'From:     DEVTUNE_API_KEY',
    ]);
  });

  it.each([
    ['key only', 'fetch failed', 'unknown', 1],
    ['key + matching project id', 'fetch failed', TARGET.projectId, 0],
    ['key + matching project id', 503, TARGET.projectId, 0],
    // An answer that isn't a refusal, such as a 404, doesn't stop run either.
    ['key + matching project id', 404, TARGET.projectId, 0],
  ] as const)(
    "with %s and DevTune out of reach (%s), says what it knows and that the name couldn't be read",
    async (state, failure, project, exit) => {
      stubFetch({
        [`GET ${CONNECTION}`]: [
          typeof failure === 'number'
            ? {
                status: failure,
                body: { error: 'unavailable', message: 'Try later' },
              }
            : new TypeError(failure),
        ],
      });
      const whoami = context(host(state));
      expect(await main(['whoami'], whoami.ctx)).toBe(exit);
      expect(whoami.lines).toEqual([
        `DevTune:  ${TARGET.baseUrl}`,
        `Project:  ${project}`,
        'From:     DEVTUNE_API_KEY',
      ]);
      const reason =
        typeof failure === 'number'
          ? 'Try later'
          : `Couldn't reach DevTune at ${TARGET.baseUrl} (TypeError). Check the connection and try again.`;
      expect(whoami.errors).toEqual([
        `DevTune couldn't say the project's name: ${reason}${exit ? ` ${NO_PROJECT_HINT}` : ''}`,
      ]);
    },
  );
});

describe('values never echoed', () => {
  it.each([['whoami'], ['logout'], ['list']])(
    '%s names a stray argument without printing it',
    async (command) => {
      devtune();
      const run = context(host('key only'));
      expect(await main([command, TARGET.apiKey], run.ctx)).toBe(1);
      expect(run.errors[0]).toBe(
        command === 'logout'
          ? 'agentpicks logout takes no arguments.'
          : `agentpicks ${command} takes no arguments except --json.`,
      );
      expect([...run.lines, ...run.errors].join('\n')).not.toContain(
        TARGET.apiKey,
      );
    },
  );

  it('names a DEVTUNE_PROJECT_ID that is no project id without printing it', async () => {
    devtune();
    const whoami = context(
      host('key only', { DEVTUNE_PROJECT_ID: TARGET.apiKey }),
    );
    expect(await main(['whoami'], whoami.ctx)).toBe(1);
    expect(whoami.errors).toEqual([
      "DEVTUNE_PROJECT_ID isn't a project id. Unset it, or set it to your DevTune project's id.",
    ]);
    expect(whoami.lines).toEqual([]);

    const json = context(
      host('key only', { DEVTUNE_PROJECT_ID: TARGET.apiKey }),
    );
    expect(await main(['whoami', '--json'], json.ctx)).toBe(1);
    expect(json.errors).toEqual([]);
    expect(json.lines.join('\n')).not.toContain(TARGET.apiKey);
    expect(JSON.parse(json.lines.join('\n'))).toEqual({
      signedIn: false,
      devtune: null,
      project: null,
      from: null,
      path: null,
      problem:
        "DEVTUNE_PROJECT_ID isn't a project id. Unset it, or set it to your DevTune project's id.",
    });
  });
});

describe('logout', () => {
  it('removes a saved sign-in, keeping the lock file', async () => {
    const logout = context(host('saved sign-in'));
    expect(await main(['logout'], logout.ctx)).toBe(0);
    expect(logout.lines).toEqual([
      `Removed the saved sign-in from ${saved()}.`,
    ]);
    expect(existsSync(saved())).toBe(false);
    expect(existsSync(`${saved()}.lock`)).toBe(true);
  });

  it('removes a file that does not read, and says an environment key stays in effect', async () => {
    mkdirSync(dirname(saved()), { mode: 0o700 });
    writeFileSync(saved(), 'not json', { mode: 0o600 });
    const logout = context(host('key only'));
    expect(await main(['logout'], logout.ctx)).toBe(0);
    expect(logout.lines).toEqual([
      `Removed the saved sign-in from ${saved()}.`,
      'DEVTUNE_API_KEY is still set in your environment, so agentpicks keeps using it. Unset DEVTUNE_API_KEY to sign out.',
    ]);
    expect(existsSync(saved())).toBe(false);
  });
});
