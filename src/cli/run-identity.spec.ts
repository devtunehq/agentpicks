/**
 * ABOUTME: Pins every byte `agentpicks run` prints one run at a time, on and off a terminal, for an early stop,
 * --verbose, a failed run, an upload refusal and an interrupt. The expected output was recorded from the runner
 * before runs could go several at a time, and is kept unchanged: `--concurrency 1` must print it, and one run must
 * print the same with no --concurrency, `--concurrency 1` and `--concurrency 2`. Run ids, the temporary directory,
 * the package version and bundle sizes are normalised; everything else, status-line writes included, is compared.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import packageJson from '../../package.json';
import { findCategoryRequests } from '../catalogue/categories';
import type { Sandbox } from '../sandbox/provider';
import {
  refused,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
  templateToolRows,
} from './fake-devtune';
import { fakeHost, fakeImageDocker, SHIPPED_DOCKERFILE } from './fake-host';
import { main, type CliContext } from './main';
import { PICK_MANIFESTS_COMMAND, SECRET_FILES_COMMAND } from './run-activity';

const DOCKERFILE_DIR = fileURLToPath(new URL('../../docker', import.meta.url));

const PACKAGE_JSON = (deps: string) =>
  `=== ./package.json\n{\n  "name": "app",\n  "dependencies": {\n    "next": "15.0.0"${deps}\n  }\n}\n`;

/** A run that added @sentry/nextjs and was stopped 60 s after the pick, as the early stop does. */
const PICKED: Record<string, string> = {
  'meta.json': '{"exitCode":143}',
  'package-json.txt': PACKAGE_JSON(',\n    "@sentry/nextjs": "10.0.0"'),
  'manifests.txt': '',
  'baseline-manifests.txt': PACKAGE_JSON('').replace('./', ''),
  'diff.patch': '+Sentry.init()\n',
  'earlystop.json':
    '{"reason":"install","triggerSec":55,"graceSec":60,"killed":true,"agentFound":true}',
};

/** One Claude Code `stream-json` assistant line holding `block`. */
const claudeLine = (block: Record<string, unknown>) =>
  `${JSON.stringify({ type: 'assistant', message: { content: [block] } })}\n`;

const STEPS = [
  claudeLine({ type: 'text', text: 'I will add Sentry.\nFirst, the SDK.' }),
  claudeLine({
    type: 'tool_use',
    name: 'Bash',
    input: { command: 'npm install @sentry/nextjs' },
  }),
];
const SEEN = '{"reason":"install","triggerSec":8,"graceSec":60}\n';

interface Live {
  transcript: string;
  earlyStop: string;
  earlyStopAt?: number;
}

const KEY = 'sk-ant-test-secret-value';
const DEVTUNE_ENV = {
  DEVTUNE_API_KEY: TARGET.apiKey,
  DEVTUNE_PROJECT_ID: TARGET.projectId,
  DEVTUNE_API_BASE_URL: TARGET.baseUrl,
};

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-run-identity-'));
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

/**
 * A CLI context whose sandbox answers every command, whose agent writes two steps and is seen picking, and whose
 * lines, errors and status writes land in one list in order. `setupExit` fails the setup step with that exit code.
 */
function context({
  status = false,
  env = {},
  setupExit = 0,
  onAgent = () => {},
}: {
  status?: boolean;
  env?: Record<string, string>;
  setupExit?: number;
  onAgent?: () => void;
} = {}) {
  const events: string[] = [];
  const live: Live = { transcript: '', earlyStop: '' };
  const agent = async () => {
    live.transcript = '';
    live.earlyStop = '';
    live.transcript += STEPS[0];
    await vi.advanceTimersByTimeAsync(2000);
    live.transcript += STEPS[1];
    await vi.advanceTimersByTimeAsync(31_000);
    onAgent();
    live.earlyStop = SEEN;
    live.earlyStopAt = Math.floor(Date.now() / 1000);
    await vi.advanceTimersByTimeAsync(5000);
  };
  const box: Sandbox & { imageDigest(): Promise<string> } = {
    id: 'identity-test',
    imageDigest: async () => `sha256:${'c'.repeat(64)}`,
    async exec(command) {
      if (command.includes('/setup.sh '))
        return setupExit === 0
          ? { exitCode: 0, stdout: '', stderr: '' }
          : {
              exitCode: setupExit,
              stdout: 'npm ci\n',
              stderr: 'npm error ERESOLVE\n',
            };
      if (command.includes('run-agent.sh')) await agent();
      const from = /^tail -c \+(\d+) /.exec(command);
      if (from)
        return {
          exitCode: 0,
          stdout: `${Buffer.from(live.transcript)
            .subarray(Number(from[1]) - 1)
            .toString()}\0${live.earlyStopAt ?? ''} ${Math.floor(Date.now() / 1000)}\n${live.earlyStop}`,
          stderr: '',
        };
      if (command === SECRET_FILES_COMMAND)
        return { exitCode: 0, stdout: '\0', stderr: '' };
      if (command === PICK_MANIFESTS_COMMAND)
        return {
          exitCode: 0,
          stdout: `${PICKED['package-json.txt']}\0\0${PICKED['baseline-manifests.txt']}\0`,
          stderr: '',
        };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    spawn: async () => {},
    writeFile: async () => {},
    readFile: async (path) => PICKED[path.split('/').at(-1) ?? ''] ?? null,
    destroy: async () => {},
  };
  const image = fakeImageDocker('linux/amd64');
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.335 (Claude Code)' },
      env: { ANTHROPIC_API_KEY: KEY, ...env },
      files: { [join(DOCKERFILE_DIR, 'Dockerfile')]: SHIPPED_DOCKERFILE },
    }),
    cwd,
    dockerfileDir: DOCKERFILE_DIR,
    stdinIsTerminal: false,
    out: (line) => events.push(line),
    err: (line) => events.push(`error: ${line}`),
    ...(status
      ? {
          status: {
            write: (text: string) => void events.push(`status: ${text}`),
            columns: () => 100,
          },
        }
      : {}),
    docker: {
      version: async () => '29.9.2',
      platform: async () => 'linux/amd64',
      ...image,
      provider: () => ({
        name: 'fake',
        create: async () => box,
        get: async () => box,
      }),
    },
  };
  return { ctx, events };
}

/** The printed output as one string, with what changes from one invocation to the next replaced by a name. */
function normalised(events: string[]): string {
  return events
    .join('\n')
    .replaceAll(cwd, '<cwd>')
    .replaceAll(packageJson.version, '<version>')
    .replace(
      /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g,
      '<run-id>',
    )
    .replace(/inspect [0-9a-f]{8}/g, 'inspect <id>')
    .replace(/\(\d+(\.\d+)? KB,/g, '(<size> KB,')
    .replaceAll('\r\x1b[2K', '<clear>');
}

const RUN = [
  'run',
  '--category',
  'error-tracking',
  '--stack',
  'nextjs',
  '--runs',
  '2',
];

/** `argv` with one run: room for more runs at once changes nothing about it. */
const oneRun = (argv: string[]) =>
  argv.map((arg, at) => (argv[at - 1] === '--runs' ? '1' : arg));

/**
 * Runs `argv` with `--concurrency 1` and resolves to its exit code and normalised output, once one run of `argv` has
 * printed the same with no --concurrency, `--concurrency 1` and `--concurrency 2`. `before` runs before each, for what
 * an invocation uses up.
 */
async function printed(
  argv: string[],
  options: Parameters<typeof context>[0] = {},
  before: () => void = () => {},
) {
  const run = async (args: string[]) => {
    before();
    const { ctx, events } = context(options);
    const code = await main(args, ctx);
    return { code, output: normalised(events) };
  };
  const first = await run([...argv, '--concurrency', '1']);
  const single = await run(oneRun(argv));
  expect(await run([...oneRun(argv), '--concurrency', '1'])).toEqual(single);
  expect(await run([...oneRun(argv), '--concurrency', '2'])).toEqual(single);
  return first;
}

/** The project's copy of ci, which `run ci` runs by name and uploads under. */
function ciCopy() {
  return {
    id: '1a000000-0000-4000-8000-0000000000c1',
    category_slug: 'ci-copy',
    name: 'CI/CD',
    kind: 'copy',
    source_category_slug: 'ci',
    snapshot_digest: 'b'.repeat(64),
    requests: Object.fromEntries(
      (findCategoryRequests('ci')?.prompts ?? []).map((p) => [
        p.intent,
        p.text,
      ]),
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

describe.each([
  { terminal: false, name: 'off a terminal' },
  { terminal: true, name: 'on a terminal' },
])('one run at a time, $name', ({ terminal }) => {
  it('an early stop', async () => {
    const run = await printed([...RUN, '--no-upload'], { status: terminal });
    expect(run.code).toBe(0);
    expect(run.output).toMatchSnapshot();
  });

  it('--verbose', async () => {
    const run = await printed([...RUN, '--no-upload', '--verbose'], {
      status: terminal,
    });
    expect(run.code).toBe(0);
    expect(run.output).toMatchSnapshot();
  });

  it('a failed run', async () => {
    const run = await printed([...RUN, '--no-upload'], {
      status: terminal,
      setupExit: 1,
    });
    expect(run.code).toBe(1);
    expect(run.output).toMatchSnapshot();
  });

  it('an upload refusal', async () => {
    const ci = ['run', 'ci', ...RUN.slice(3)];
    const run = await printed(ci, { status: terminal, env: DEVTUNE_ENV }, () =>
      stubFetch({
        [`GET ${SETUPS}`]: [setupList([ciCopy()]), setupList([ciCopy()])],
        [`POST ${UPLOADS}`]: [
          refused(
            403,
            'plan_excludes_uploads',
            'Uploading self-runs needs an Agent Picks Local Runner, Cloud or Enterprise plan.',
          ),
        ],
      }),
    );
    expect(run.code).toBe(1);
    expect(run.output).toMatchSnapshot();
  });

  it('an interrupt', async () => {
    const outputs = [];
    const variants = [
      [...RUN, '--concurrency', '1'],
      oneRun(RUN),
      [...oneRun(RUN), '--concurrency', '1'],
      [...oneRun(RUN), '--concurrency', '2'],
    ];
    for (const argv of variants) {
      const exited = new Promise<number>((resolve) => {
        vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
          resolve(code);
        }) as typeof process.exit);
      });
      const { ctx, events } = context({
        status: terminal,
        onAgent: () => void process.emit('SIGINT'),
      });
      void main([...argv, '--no-upload'], ctx);
      expect(await exited).toBe(130);
      outputs.push(normalised(events));
      // The interrupted run's agent is still advancing the clock; let it finish before the next invocation starts.
      await vi.advanceTimersByTimeAsync(60_000);
      vi.restoreAllMocks();
    }
    expect(outputs[2]).toBe(outputs[1]);
    expect(outputs[3]).toBe(outputs[1]);
    expect(outputs[0]).toMatchSnapshot();
  });
});
