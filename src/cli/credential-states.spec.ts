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
  keyConnectionReply,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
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
    name: 'CI',
    kind: 'copy',
    source_category_slug: 'ci',
    snapshot_digest: 'b'.repeat(64),
    requests: Object.fromEntries(
      findCategoryRequests('ci')!.prompts.map((p) => [p.intent, p.text]),
    ),
    tools: [],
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
  it('signed out, keeps the bundle on this machine, saying so before the first container', async () => {
    const calls = devtune();
    const run = context(host('none'));
    expect(await main(['run', 'errors'], run.ctx)).toBe(0);
    const notice = run.lines.indexOf(
      'Not signed in to DevTune: bundles stay on this machine. Run agentpicks login, then agentpicks upload ./agentpicks-runs to upload them later.',
    );
    expect(notice).toBeGreaterThan(-1);
    expect(notice).toBeLessThan(run.lines.indexOf('Run 1 of 1'));
    expect(run.lines).toContain(
      `1 of 1 run written to ${join(repo, 'agentpicks-runs')}`,
    );
    expect(run.errors).toEqual([]);
    expect(calls).toEqual([]);
  });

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

  it('with only DEVTUNE_PROJECT_ID, which is no credential, keeps the bundle on this machine', async () => {
    const calls = devtune();
    const run = context(host('none', { DEVTUNE_PROJECT_ID: TARGET.projectId }));
    expect(await main(['run', 'errors'], run.ctx)).toBe(0);
    expect(run.lines).toContain(
      'Not signed in to DevTune: bundles stay on this machine. Run agentpicks login, then agentpicks upload ./agentpicks-runs to upload them later.',
    );
    expect(calls).toEqual([]);
  });

  it('with only DEVTUNE_PROJECT_ID and the upload required, refuses before Docker, naming the missing key', async () => {
    const run = context(
      host('none', {
        DEVTUNE_PROJECT_ID: TARGET.projectId,
        AGENTPICKS_REQUIRE_UPLOAD: '1',
      }),
    );
    expect(await main(['run', 'errors'], run.ctx)).toBe(1);
    expect(run.errors).toEqual([
      "Uploading runs needs a DevTune sign-in or project API key: DEVTUNE_PROJECT_ID is set, but DEVTUNE_API_KEY isn't, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key. Pass --no-upload to keep bundles on this machine.",
    ]);
    expect(run.dockerCalls).toEqual([]);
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
  it('signed out, refuses without suggesting --no-upload', async () => {
    const bundle = await localBundle();
    const calls = devtune();
    const upload = context(host('none'));
    expect(await main(['upload', bundle], upload.ctx)).toBe(1);
    expect(upload.errors).toEqual([
      "Uploading needs a DevTune sign-in or project API key: DEVTUNE_API_KEY isn't set, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.",
    ]);
    expect(calls).toEqual([]);
  });

  it('with only DEVTUNE_PROJECT_ID, says the key is missing rather than keep the bundle here', async () => {
    const bundle = await localBundle();
    const upload = context(
      host('none', { DEVTUNE_PROJECT_ID: TARGET.projectId }),
    );
    expect(await main(['upload', bundle], upload.ctx)).toBe(1);
    expect(upload.errors).toEqual([
      "Uploading needs a DevTune sign-in or project API key: DEVTUNE_PROJECT_ID is set, but DEVTUNE_API_KEY isn't, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.",
    ]);
  });

  it.each(['key only', 'key + matching project id', 'saved sign-in'] as const)(
    'with %s, uploads to the project',
    async (state) => {
      const bundle = await localBundle();
      const calls = devtune(state);
      const upload = context(host(state));
      expect(
        await main(['upload', bundle], upload.ctx),
        upload.errors.join('\n'),
      ).toBe(0);
      expect(
        calls.filter((c) => c.method === 'POST').map((c) => c.url),
      ).toEqual([UPLOADS, `${UPLOADS}/${RUN_ID}/complete`]);
    },
  );

  it('with a key and another project id, refuses naming both', async () => {
    const bundle = await localBundle();
    const calls = devtune();
    const upload = context(host('key + different project id'));
    expect(await main(['upload', bundle], upload.ctx)).toBe(1);
    expect(upload.errors).toEqual([MISMATCH]);
    expect(calls).toEqual([]);
  });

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
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${CONNECTION}`,
      `POST ${UPLOADS}`,
      `POST ${UPLOADS}/${RUN_ID}/complete`,
    ]);
  });

  it("with a key alone and DevTune out of reach, says to try again or ask for the project's id", async () => {
    const bundle = await localBundle();
    stubFetch({ [`GET ${CONNECTION}`]: [new TypeError('fetch failed')] });
    const upload = context(host('key only'));
    expect(await main(['upload', bundle], upload.ctx)).toBe(1);
    expect(upload.errors).toEqual([
      `DEVTUNE_API_KEY is set and DEVTUNE_PROJECT_ID isn't, and DevTune couldn't say which project the API key belongs to: Couldn't reach DevTune at ${TARGET.baseUrl} (TypeError). Check the connection and try again. Try again, or ask the project's admin for its id and set DEVTUNE_PROJECT_ID to it.`,
    ]);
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

  it("prints the run's page in DevTune where complete names one, and the API address where it doesn't", async () => {
    const bundle = await localBundle();
    const page = `https://devtune.test/home/team/projects/demo/agent-picks/runs/t/${RUN_ID}`;
    const done = completed(RUN_ID);
    stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, [], {}), created(RUN_ID, [], {})],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [
        {
          ...done,
          body: { ...done.body, data: { ...done.body.data, web_url: page } },
        },
        completed(RUN_ID),
      ],
    });
    const current = context(host('key only'));
    expect(await main(['upload', bundle], current.ctx)).toBe(0);
    expect(current.lines).toContain(`  View in DevTune: ${page}`);
    expect(current.lines.join('\n')).not.toContain('Upload status');
    // A deployment from before complete named the page.
    const older = context(host('key only'));
    expect(await main(['upload', bundle], older.ctx)).toBe(0);
    expect(older.lines).toContain(`  Upload status: ${UPLOADS}/${RUN_ID}`);
  });
});

describe('push', () => {
  /** Pulls the project's copy of ci, then pushes it: it is in sync, so nothing is sent. */
  async function pullThenPush(state: State) {
    const calls = devtune(state);
    const pull = context(host(state));
    expect(await main(['pull', 'ci'], pull.ctx), pull.errors.join('\n')).toBe(
      0,
    );
    const push = context(host(state));
    const status = await main(['push', 'ci'], push.ctx);
    return { status, push, calls };
  }

  it('signed out, refuses naming what is missing', async () => {
    const calls = devtune();
    const push = context(host('none'));
    expect(await main(['push', 'errors'], push.ctx)).toBe(1);
    expect(push.errors).toEqual([
      "Pushing or pulling setups needs a DevTune sign-in or project API key: DEVTUNE_API_KEY isn't set, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.",
    ]);
    expect(calls).toEqual([]);
  });

  it.each(['key only', 'key + matching project id', 'saved sign-in'] as const)(
    "with %s, reads the project's setups",
    async (state) => {
      const { status, push, calls } = await pullThenPush(state);
      expect(status, push.errors.join('\n')).toBe(0);
      expect(push.lines).toEqual([
        'agentpicks/ci.yaml is in sync with DevTune; nothing to push.',
      ]);
      expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        `GET ${SETUPS}`,
        `GET ${SETUPS}`,
      ]);
    },
  );

  it('with a key and another project id, refuses naming both', async () => {
    devtune();
    const push = context(host('key + different project id'));
    expect(await main(['push', 'errors'], push.ctx)).toBe(1);
    expect(push.errors).toEqual([MISMATCH]);
  });
});

describe('list', () => {
  it('signed out, lists the files and says how to see DevTune setups', async () => {
    const calls = devtune();
    const list = context(host('none'));
    expect(await main(['list'], list.ctx)).toBe(0);
    expect(list.lines[0]).toMatch(/^NAME {4}JOB/);
    expect(list.errors).toEqual([
      'To list your DevTune setups here too, run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    ]);
    expect(calls).toEqual([]);
  });

  it('with only DEVTUNE_PROJECT_ID, which is no credential, lists the files and says how to sign in', async () => {
    const list = context(
      host('none', { DEVTUNE_PROJECT_ID: TARGET.projectId }),
    );
    expect(await main(['list'], list.ctx)).toBe(0);
    expect(list.errors).toEqual([
      'To list your DevTune setups here too, run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    ]);
  });

  it.each(['key only', 'key + matching project id', 'saved sign-in'] as const)(
    "with %s, lists the project's setups too",
    async (state) => {
      const calls = devtune(state);
      const list = context(host(state));
      expect(await main(['list'], list.ctx)).toBe(0);
      expect(list.errors).toEqual([]);
      expect(list.lines[0]).toMatch(/^NAME +WHERE/);
      expect(list.lines.some((line) => line.startsWith('ci '))).toBe(true);
      expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
        `GET ${SETUPS}`,
      ]);
    },
  );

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

  it('signed out, prints the files as JSON with --json, the problem of one that fails its checks, and how to sign in on standard error', async () => {
    writeFileSync(join(repo, 'agentpicks', 'broken.yaml'), 'from: nope\n');
    const list = context(host('none'));
    expect(await main(['list', '--json'], list.ctx)).toBe(0);
    expect(list.errors).toEqual([
      'To list your DevTune setups here too, run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    ]);
    const printed = JSON.parse(list.lines.join('\n')) as {
      devtune: boolean;
      setups: { name: string; job: string | null; problem: string | null }[];
    };
    expect(printed.devtune).toBe(false);
    expect(
      printed.setups.map(({ name, job, problem }) => [
        name,
        job === null,
        problem !== null,
      ]),
    ).toEqual([
      ['broken', true, true],
      ['errors', false, false],
    ]);
  });

  it('with a key and another project id, refuses naming both', async () => {
    devtune();
    const list = context(host('key + different project id'));
    expect(await main(['list'], list.ctx)).toBe(1);
    expect(list.errors).toEqual([MISMATCH]);
  });

  it('with a key and another project id, prints the refusal as JSON with --json and exits 1', async () => {
    devtune();
    const list = context(host('key + different project id'));
    expect(await main(['list', '--json'], list.ctx)).toBe(1);
    expect(list.errors).toEqual([]);
    expect(JSON.parse(list.lines.join('\n'))).toEqual({
      devtune: false,
      setups: null,
      problem: MISMATCH,
    });
  });

  it.each([
    [
      'a project id that is not one',
      { DEVTUNE_PROJECT_ID: 'not-a-project' },
      null,
    ],
    [
      'a key DevTune refuses',
      {},
      {
        status: 401,
        body: { error: 'unauthorized', message: 'Invalid API key' },
      },
    ],
  ] as const)(
    'with %s, lists the files with --json and says why DevTune setups are missing, as standard error does',
    async (_state, env, reply) => {
      stubFetch(reply ? { [`GET ${SETUPS}`]: [reply] } : {});
      const list = context(host('key only', env));
      expect(await main(['list', '--json'], list.ctx)).toBe(0);
      expect(list.errors).toHaveLength(1);
      const printed = JSON.parse(list.lines.join('\n')) as {
        devtune: boolean;
        setups: { name: string }[];
        problem: string | null;
      };
      expect(printed.devtune).toBe(false);
      expect(printed.setups.map((setup) => setup.name)).toEqual(['errors']);
      expect(printed.problem).toBe(list.errors[0]);
    },
  );
});

/** How each launcher sets the environment agentpicks reads, and the command its hints then name. */
const LAUNCHES = [
  ['a global install', {}, 'agentpicks'],
  [
    'npx',
    {
      npm_command: 'exec',
      npm_config_user_agent: 'npm/11.19.1 node/v24.22.1 linux x64',
    },
    'npx @devtune/agentpicks',
  ],
  [
    'pnpm exec',
    {
      npm_command: 'exec',
      npm_config_user_agent: 'pnpm/12.21.0 npm/? node/? linux x64',
    },
    'pnpm exec agentpicks',
  ],
] as const;

describe.each(LAUNCHES)(
  'signed-out hints from %s',
  (_launch, env, invocation) => {
    const signIn = `Run ${invocation} login, or set DEVTUNE_API_KEY to a project API key.`;

    it('whoami names the launcher in its lines and --json', async () => {
      const lines = context(host('none', env));
      expect(await main(['whoami'], lines.ctx)).toBe(1);
      expect(lines.errors).toEqual([`Not signed in to DevTune. ${signIn}`]);
      const json = context(host('none', env));
      expect(await main(['whoami', '--json'], json.ctx)).toBe(1);
      expect(
        (JSON.parse(json.lines.join('\n')) as { problem: string }).problem,
      ).toBe(`Not signed in to DevTune. ${signIn}`);
    });

    it('list names the launcher', async () => {
      const list = context(host('none', env));
      expect(await main(['list'], list.ctx)).toBe(0);
      expect(list.errors).toEqual([
        `To list your DevTune setups here too, run ${invocation} login, or set DEVTUNE_API_KEY to a project API key.`,
      ]);
    });
  },
);

describe('whoami', () => {
  it('signed out, exits 1 with how to sign in', async () => {
    const calls = devtune();
    const whoami = context(host('none'));
    expect(await main(['whoami'], whoami.ctx)).toBe(1);
    expect(whoami.lines).toEqual([]);
    expect(whoami.errors).toEqual([
      'Not signed in to DevTune. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    ]);
    expect(calls).toEqual([]);
  });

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

  it.each([
    ['key only', 'Test project', 'DEVTUNE_API_KEY'],
    ['key + matching project id', 'Test project', 'DEVTUNE_API_KEY'],
    ['saved sign-in', 'Acme', 'saved sign-in in'],
  ] as const)(
    'with %s, names the API, the project and where the login came from',
    async (state, name, from) => {
      devtune(state);
      const whoami = context(host(state));
      expect(await main(['whoami'], whoami.ctx)).toBe(0);
      expect(whoami.lines).toEqual([
        `DevTune:  ${TARGET.baseUrl}`,
        `Project:  ${name} (${TARGET.projectId})`,
        `From:     ${from === 'saved sign-in in' ? `${from} ${saved()}` : from}`,
      ]);
      expect(whoami.lines.join('\n')).not.toContain(TARGET.apiKey);
    },
  );

  it('names a saved API key and where it is saved', async () => {
    const io = host('none', { DEVTUNE_API_BASE_URL: TARGET.baseUrl });
    mkdirSync(dirname(saved()), { recursive: true, mode: 0o700 });
    writeFileSync(
      saved(),
      JSON.stringify({ projectId: TARGET.projectId, apiKey: TARGET.apiKey }),
      { mode: 0o600 },
    );
    devtune();
    const whoami = context(io);
    expect(await main(['whoami'], whoami.ctx)).toBe(0);
    expect(whoami.lines.at(-1)).toBe(`From:     saved API key in ${saved()}`);
  });

  it('with a key and another project id, refuses naming both', async () => {
    devtune();
    const whoami = context(host('key + different project id'));
    expect(await main(['whoami'], whoami.ctx)).toBe(1);
    expect(whoami.errors).toEqual([MISMATCH]);
    expect(whoami.lines).toEqual([]);
  });

  it('with a key and another project id, prints the refusal as JSON with --json and exits 1', async () => {
    devtune();
    const whoami = context(host('key + different project id'));
    expect(await main(['whoami', '--json'], whoami.ctx)).toBe(1);
    expect(whoami.errors).toEqual([]);
    expect(JSON.parse(whoami.lines.join('\n'))).toEqual({
      signedIn: false,
      devtune: TARGET.baseUrl,
      project: null,
      from: 'DEVTUNE_API_KEY',
      path: null,
      problem: MISMATCH,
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

  it('prints what DevTune refused about a key as JSON with --json, exiting 1', async () => {
    stubFetch({
      [`GET ${CONNECTION}`]: [
        {
          status: 401,
          body: { error: 'unauthorized', message: 'Invalid API key' },
        },
      ],
    });
    const whoami = context(host('key only'));
    expect(await main(['whoami', '--json'], whoami.ctx)).toBe(1);
    expect(whoami.errors).toEqual([]);
    const printed = JSON.stringify(JSON.parse(whoami.lines.join('\n')));
    expect(JSON.parse(printed)).toMatchObject({
      signedIn: false,
      from: 'DEVTUNE_API_KEY',
      path: null,
      problem: expect.stringContaining(
        'DevTune refused the API key in DEVTUNE_API_KEY',
      ),
    });
    expect(printed).not.toContain(TARGET.apiKey);
  });

  it("asks DevTune once for the key's project and its name", async () => {
    const calls = stubFetch({
      [`GET ${CONNECTION}`]: [keyConnectionReply()],
    });
    const whoami = context(host('key only'));
    expect(await main(['whoami'], whoami.ctx)).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${CONNECTION}`,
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

  it.each([
    [
      401,
      'Invalid API key',
      'DevTune refused the API key in DEVTUNE_API_KEY: Invalid API key. Copy the API key again from API Keys in DevTune, or unset DEVTUNE_API_KEY and run agentpicks login.',
    ],
    [403, 'API key is revoked', 'API key is revoked'],
  ] as const)(
    'with a key and its project id that DevTune refuses (%s), says what is configured and exits 1',
    async (status, message, error) => {
      stubFetch({
        [`GET ${CONNECTION}`]: [
          { status, body: { error: 'refused', message } },
        ],
      });
      const whoami = context(host('key + matching project id'));
      expect(await main(['whoami'], whoami.ctx)).toBe(1);
      expect(whoami.lines).toEqual([
        `DevTune:  ${TARGET.baseUrl}`,
        `Project:  ${TARGET.projectId}`,
        'From:     DEVTUNE_API_KEY',
      ]);
      expect(whoami.errors).toEqual([error]);
      expect([...whoami.lines, ...whoami.errors].join('\n')).not.toContain(
        TARGET.apiKey,
      );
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

  it('says when nothing is saved, without making the directory', async () => {
    const logout = context(host('none'));
    expect(await main(['logout'], logout.ctx)).toBe(0);
    expect(logout.lines).toEqual([`No sign-in is saved in ${saved()}.`]);
    expect(existsSync(dirname(saved()))).toBe(false);
  });
});
