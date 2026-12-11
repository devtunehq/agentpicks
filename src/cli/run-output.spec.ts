/**
 * ABOUTME: What `agentpicks run` prints, driven through the CLI against a fake machine, Docker and sandbox: each
 * stage on a live status line on a terminal, with the agent's latest step and the early stop's countdown, or as plain
 * lines with heartbeats elsewhere; the agent's steps as lines with --verbose, redacted; the sandbox image build's
 * output only with --verbose or when it fails; each run's end with its pick and its bundle in one line, the next
 * commands once after the last run, or with --json one summary on standard output and every other line on standard
 * error,
 * Docker's free space read in the Dockerfile's base image before the sandbox image is built, `upload`'s one
 * line per bundle, and the `.gitignore` that keeps the default output directory out of Git.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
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
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import packageJson from '../../package.json';
import { sandboxImageContext } from '../sandbox-image/context';
import type { Sandbox } from '../sandbox/provider';
import { closableOutput } from './closed-output';
import { completed, created, stubFetch, TARGET, UPLOADS } from './fake-devtune';
import { fakeHost, fakeImageDocker, SHIPPED_DOCKERFILE } from './fake-host';
import { SESSION_LABEL } from './image';
import { main, type CliContext } from './main';
import { SECRET_FILES_COMMAND } from './run-activity';
import { RECIPE_LABEL, SANDBOX_IMAGE_FORMAT } from './sandbox-image';
import { expectNamesRun } from './suggested-command';

/** The Dockerfile the package ships, whose FROM the disk check runs in. */
const DOCKERFILE_DIR = fileURLToPath(new URL('../../docker', import.meta.url));
const BASE_IMAGE = /^FROM\s+(\S+)/m.exec(
  readFileSync(join(DOCKERFILE_DIR, 'Dockerfile'), 'utf8'),
)![1]!;

const CLEAR = '\r\x1b[2K';
const PACKAGE_JSON = (deps: string) =>
  `=== ./package.json\n{\n  "name": "app",\n  "dependencies": {\n    "next": "15.0.0"${deps}\n  }\n}\n`;

/** A run that added @sentry/nextjs and was stopped 60 s after the pick, as the early stop does. */
const PICKED = {
  'meta.json': '{"exitCode":143}',
  'package-json.txt': PACKAGE_JSON(',\n    "@sentry/nextjs": "10.0.0"'),
  'manifests.txt': '',
  'baseline-manifests.txt': PACKAGE_JSON('').replace('./', ''),
  'diff.patch': '+Sentry.init()\n',
  'earlystop.json':
    '{"reason":"install","triggerSec":55,"graceSec":60,"killed":true,"agentFound":true}',
};

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-run-output-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(cwd, { recursive: true, force: true });
});

/**
 * A CLI context whose sandbox answers every command, with `agent` run as the agent's command does, and whose
 * printed lines, errors and status writes land in one list in order. `status` makes standard output a terminal.
 */
function context({
  agent = () => {},
  status = false,
  docker = fakeImageDocker('linux/amd64'),
  artifacts = PICKED,
  env = {},
  live = { transcript: '', earlyStop: '' },
}: {
  env?: Record<string, string>;
  agent?: () => unknown;
  status?: boolean;
  artifacts?: Record<string, string>;
  docker?: Pick<NonNullable<CliContext['docker']>, 'run' | 'build'>;
  /** What the agent has written so far to its transcript and the early-stop record, read as the run watches it. */
  live?: Live;
} = {}) {
  const events: string[] = [];
  const box: Sandbox & { imageDigest(): Promise<string> } = {
    id: 'output-test',
    imageDigest: async () => `sha256:${'c'.repeat(64)}`,
    async exec(command) {
      if (command.includes('run-agent.sh')) await agent();
      // The run's watch: the transcript from a byte offset, a NUL, when the record was written and the time now, then
      // the early-stop record.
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
        return {
          exitCode: 0,
          stdout: `${live.secretFiles ?? ''}\0${live.keyFiles ?? ''}`,
          stderr: '',
        };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    spawn: async () => {},
    writeFile: async () => {},
    readFile: async (path) => artifacts[path.split('/').at(-1)!] ?? null,
    destroy: async () => {},
  };
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.335 (Claude Code)' },
      env: { ANTHROPIC_API_KEY: 'sk-ant-test-secret-value', ...env },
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
            columns: () => undefined,
          },
        }
      : {}),
    docker: {
      version: async () => '29.9.2',
      platform: async () => 'linux/amd64',
      ...docker,
      provider: () => ({
        name: 'fake',
        create: async () => box,
        get: async () => box,
      }),
    },
  };
  return { ctx, events };
}

interface Live {
  transcript: string;
  earlyStop: string;
  /** When the early stop wrote its record, in seconds by the sandbox's clock. */
  earlyStopAt?: number;
  /** The project's dotenv files after setup, as the run reads them (`SECRET_FILES_COMMAND`). */
  secretFiles?: string;
  /** The contents of the project's Rails key files, as the same read prints them after its dotenv files. */
  keyFiles?: string;
}

/** One Claude Code `stream-json` assistant line holding `block`. */
const claudeLine = (block: Record<string, unknown>) =>
  `${JSON.stringify({ type: 'assistant', message: { content: [block] } })}\n`;

/** The agent's steps, as its transcript holds them and as `inspect --transcript` prints them. */
const STEPS = [
  {
    line: claudeLine({
      type: 'text',
      text: 'I will add Sentry.\nFirst, the SDK.',
    }),
    shown: ['agent I will add Sentry.', 'First, the SDK.'],
  },
  {
    line: claudeLine({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'npm install @sentry/nextjs' },
    }),
    shown: ['$ npm install @sentry/nextjs'],
  },
  {
    line: claudeLine({
      type: 'tool_use',
      name: 'Write',
      input: { file_path: '/work/app/sentry.server.config.ts', content: 'x' },
    }),
    shown: ['edit sentry.server.config.ts'],
  },
];

/** The early stop's record once it has seen a pick, before its grace is over. */
const SEEN = '{"reason":"install","triggerSec":8,"graceSec":60}\n';

const RUN = [
  'run',
  '--category',
  'error-tracking',
  '--stack',
  'nextjs',
  '--no-upload',
];

/** Everything printed from the first run on. */
const fromFirstRun = (events: string[]) =>
  events.slice(events.indexOf('Run 1 of 1'));

it('ends an add run with what it picked and the bundle in one line, then the next commands', async () => {
  const { ctx, events } = context();
  expect(await main(RUN, ctx), events.join('\n')).toBe(0);
  expect(fromFirstRun(events)).toEqual([
    'Run 1 of 1',
    // A first run builds the agent's cached image, then starts its sandbox: one line each.
    '  Installing Claude Code 2.1.335 into a cached image (once per version)…',
    '  Starting the sandbox…',
    '  Setting up nextjs with Claude Code 2.1.335…',
    '  Running Claude Code…',
    '  Collecting what the agent did…',
    expect.stringMatching(
      /^ {2}Finished in \d+ s\. Stopped 60 s after Claude Code made its pick\.$/,
    ),
    '  Pick: sentry (@sentry/nextjs)',
    '  Tokens: Unmeasured (the bundle has no transcript.jsonl)',
    expect.stringMatching(
      new RegExp(
        `^ {2}Bundle: ${join(cwd, 'agentpicks-runs')}/[0-9a-f-]{36} \\(\\d+\\.\\d KB, 8 files, 0 redactions\\)$`,
      ),
    ),
    '',
    `1 of 1 run written to ${join(cwd, 'agentpicks-runs')}`,
    expect.stringMatching(
      /^Run agentpicks results to compare runs, or agentpicks inspect [0-9a-f]{8} to inspect the last run\.$/,
    ),
  ]);
  expect(events.join('\n')).not.toContain('artifacts/');
});

it('keeps the default output directory out of Git without init, and adds nothing to another --out directory', async () => {
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  expect(git('init', '-q').status).toBe(0);
  const run = context();
  expect(await main(RUN, run.ctx), run.events.join('\n')).toBe(0);
  const out = join(cwd, 'agentpicks-runs');
  expect(readFileSync(join(out, '.gitignore'), 'utf8')).toBe('*\n');
  const [runId] = readdirSync(out).filter((name) => !name.startsWith('.'));
  expect(
    git('check-ignore', '-q', join('agentpicks-runs', runId!, 'manifest.json'))
      .status,
  ).toBe(0);
  expect(git('status', '--porcelain', '--untracked-files=all').stdout).toBe('');

  const other = context();
  expect(
    await main([...RUN, '--out', 'my runs'], other.ctx),
    other.events.join('\n'),
  ).toBe(0);
  expect(existsSync(join(cwd, 'my runs', '.gitignore'))).toBe(false);
});

it('finishes a run, bundle and all, with its own status when standard output closes after the first line', async () => {
  let lines = 0;
  // A pipe read by `head -1`: the first line reaches it, the next write fails as a closed pipe does.
  const stdout = new Writable({
    write(_chunk, _encoding, done) {
      if (lines++ === 0) return done();
      done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    },
  });
  const exit = vi.fn();
  const write = closableOutput(stdout, 'run', exit);
  const run = context();
  run.ctx.out = (line) => write(`${line}\n`);
  expect(await main(RUN, run.ctx)).toBe(0);
  expect(exit).not.toHaveBeenCalled();
  expect(lines).toBe(2);
  expect(
    readdirSync(join(cwd, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    ),
  ).toHaveLength(1);
});

it('protects a default output directory an older agentpicks made, and writes the marker again when it is missing on a later run', async () => {
  const git = (...args: string[]) =>
    spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  expect(git('init', '-q').status).toBe(0);
  // As an older agentpicks left it: a bundle, and no .gitignore.
  mkdirSync(join(cwd, 'agentpicks-runs', 'older-run'), { recursive: true });
  writeFileSync(
    join(cwd, 'agentpicks-runs', 'older-run', 'manifest.json'),
    '{}',
  );
  // Every bundle's manifest, the older one included, is ignored.
  const ignored = () =>
    readdirSync(join(cwd, 'agentpicks-runs'))
      .filter((name) => !name.startsWith('.'))
      .map(
        (run) =>
          git(
            'check-ignore',
            '-q',
            join('agentpicks-runs', run, 'manifest.json'),
          ).status,
      );
  const first = context();
  expect(await main(RUN, first.ctx), first.events.join('\n')).toBe(0);
  expect(readFileSync(join(cwd, 'agentpicks-runs', '.gitignore'), 'utf8')).toBe(
    '*\n',
  );
  expect(ignored()).toEqual([0, 0]);
  // A marker a run couldn't write (a full disk) is missing, so the next run writes it.
  rmSync(join(cwd, 'agentpicks-runs', '.gitignore'));
  const second = context();
  expect(await main(RUN, second.ctx), second.events.join('\n')).toBe(0);
  expect(ignored()).toEqual([0, 0, 0]);
  expect(git('status', '--porcelain', '--untracked-files=all').stdout).toBe('');
});

it('never replaces a .gitignore the default output directory already has', async () => {
  mkdirSync(join(cwd, 'agentpicks-runs'));
  writeFileSync(join(cwd, 'agentpicks-runs', '.gitignore'), '*.log\n');
  const run = context();
  expect(await main(RUN, run.ctx), run.events.join('\n')).toBe(0);
  expect(readFileSync(join(cwd, 'agentpicks-runs', '.gitignore'), 'utf8')).toBe(
    '*.log\n',
  );
});

it("streams the agent's steps with --verbose while it works, lists no bundle files, and names the next commands once after the last run", async () => {
  const live = { transcript: '', earlyStop: '' };
  const { ctx, events } = context({
    live,
    // Each run's agent writes the same steps, the last one only half way.
    agent: () => {
      live.transcript = `${STEPS[0]!.line}${STEPS[1]!.line}${STEPS[2]!.line.slice(0, 30)}`;
    },
  });
  expect(
    await main([...RUN, '--runs', '2', '--out', 'my runs', '--verbose'], ctx),
    events.join('\n'),
  ).toBe(0);
  // Printed as the run reads them, before it collects what the agent did, as inspect --transcript prints them.
  const run = events.slice(events.indexOf('Run 1 of 2'));
  const running = run.indexOf('  Running Claude Code…');
  expect(run.slice(running + 1, running + 5)).toEqual([
    '    agent I will add Sentry.',
    '    First, the SDK.',
    '    $ npm install @sentry/nextjs',
    '  Collecting what the agent did…',
  ]);
  // The half-written line is never shown.
  expect(events.join('\n')).not.toContain('sentry.server.config');
  expect(events.filter((line) => line.startsWith('    agent '))).toHaveLength(
    2,
  );
  // The bundle is one line, as without --verbose.
  expect(events.join('\n')).not.toContain('artifacts/');
  expect(events.filter((line) => line.startsWith('  Bundle: '))).toHaveLength(
    2,
  );
  const next = events.filter((line) =>
    line.startsWith('Run agentpicks results'),
  );
  expect(next).toHaveLength(1);
  expect(events.at(-1)).toBe(next[0]);
  // Both commands read ./agentpicks-runs unless told, so the hint names the --out directory, quoted.
  // The run id's first eight characters, as results shows them.
  const id = /inspect (\S+) /.exec(next[0]!)![1]!;
  expect(id).toHaveLength(8);
  expect(
    readdirSync(join(cwd, 'my runs')).filter((run) => run.startsWith(id)),
  ).toHaveLength(1);
  expect(next[0]).toBe(
    `Run agentpicks results 'my runs' to compare runs, or agentpicks inspect ${id} 'my runs' to inspect the last run.`,
  );
});

it('keeps control characters the agent wrote out of the pick it prints', async () => {
  // A CI config file the agent created, its name carrying an escape code and a bidirectional control.
  const name = '.github/workflows/ci\u001b[2J\u202e.yml';
  const { ctx, events } = context({
    artifacts: {
      'meta.json': '{"exitCode":0}',
      'package-json.txt': PACKAGE_JSON(''),
      'manifests.txt': '',
      'baseline-manifests.txt': PACKAGE_JSON('').replace('./', ''),
      'diff.patch': `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1 @@\n+on: push\n`,
    },
  });
  const ci = RUN.map((arg) => (arg === 'error-tracking' ? 'ci' : arg));
  expect(await main(ci, ctx), events.join('\n')).toBe(0);
  expect(events).toContain('  Pick: config: .github/workflows/ci[2J.yml');
});

it('shows each stage on one status line on a terminal, cleared before the run ends', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const { ctx, events } = context({
    status: true,
    agent: () => vi.advanceTimersByTime(130_000),
  });
  expect(await main(RUN, ctx), events.join('\n')).toBe(0);
  const run = fromFirstRun(events);
  expect(run).toContain(`status: ${CLEAR}  Running Claude Code (2:10)`);
  // No stage prints a line of its own on a terminal, and the line is cleared before the run's end prints.
  expect(run.filter((line) => line.endsWith('…'))).toEqual([]);
  const finished = run.findIndex((line) => line.startsWith('  Finished in'));
  expect(run[finished - 1]).toBe(`status: ${CLEAR}`);
  expect(
    run.slice(finished).filter((line) => line.startsWith('status:')),
  ).toEqual([]);
});

it('prints a heartbeat every 30 s without a terminal, with no carriage return or escape code', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const { ctx, events } = context({
    agent: () => vi.advanceTimersByTime(65_000),
  });
  expect(await main(RUN, ctx), events.join('\n')).toBe(0);
  expect(fromFirstRun(events).slice(4, 7)).toEqual([
    '  Running Claude Code…',
    '  Running Claude Code (0:30)',
    '  Running Claude Code (1:00)',
  ]);
  const printed = events.join('\n');
  expect(printed).not.toContain('\r');
  expect(printed).not.toContain('\u001b');
});

/**
 * An agent that writes two steps, then half of a third, then has its pick seen by the early stop, with time passing
 * between each, so the run's watch reads the transcript as it grows.
 */
function growingAgent(live: Live) {
  return async () => {
    live.transcript += STEPS[0]!.line;
    await vi.advanceTimersByTimeAsync(2000);
    live.transcript += STEPS[1]!.line;
    await vi.advanceTimersByTimeAsync(3000);
    live.transcript += STEPS[2]!.line.slice(0, 30);
    await vi.advanceTimersByTimeAsync(3000);
    live.earlyStop = SEEN;
    live.earlyStopAt = Math.floor(Date.now() / 1000);
    await vi.advanceTimersByTimeAsync(5000);
  };
}

it("shows the agent's latest step on the status line as its transcript grows, then after the early stop's countdown", async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const live = { transcript: '', earlyStop: '' };
  const { ctx, events } = context({
    status: true,
    live,
    agent: growingAgent(live),
  });
  expect(await main(RUN, ctx), events.join('\n')).toBe(0);
  const run = fromFirstRun(events);
  // The first line of the latest step, after the stage's time.
  expect(run).toContain(
    `status: ${CLEAR}  Running Claude Code (0:01)  agent I will add Sentry.`,
  );
  expect(run).toContain(
    `status: ${CLEAR}  Running Claude Code (0:05)  $ npm install @sentry/nextjs`,
  );
  // The half-written step never shows; the last whole one stays until the early stop sees a pick.
  expect(run).toContain(
    `status: ${CLEAR}  Running Claude Code (0:08)  $ npm install @sentry/nextjs`,
  );
  expect(run.join('\n')).not.toContain('sentry.server.config');
  // The countdown, then the latest step after it, cut to the terminal's width.
  expect(run).toContain(
    `status: ${CLEAR}  Running Claude Code (0:09)  Pick seen, stopping in 0:59  $ npm install @sent…`,
  );
  expect(run).toContain(
    `status: ${CLEAR}  Running Claude Code (0:13)  Pick seen, stopping in 0:55  $ npm install @sent…`,
  );
  // A new stage drops the step and the countdown.
  expect(run).toContain(
    `status: ${CLEAR}  Collecting what the agent did (0:00)`,
  );
  // Without --verbose, no step prints a line of its own.
  expect(run.filter((line) => !line.startsWith('status:'))).not.toContainEqual(
    expect.stringContaining('npm install'),
  );
});

it('adds only the early stop seeing a pick to the plain lines without a terminal, and no step', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const live = { transcript: '', earlyStop: '' };
  const { ctx, events } = context({ live, agent: growingAgent(live) });
  expect(await main(RUN, ctx), events.join('\n')).toBe(0);
  const run = fromFirstRun(events);
  const running = run.indexOf('  Running Claude Code…');
  expect(run.slice(running, running + 3)).toEqual([
    '  Running Claude Code…',
    '  Pick seen, stopping in 0:59',
    '  Collecting what the agent did…',
  ]);
  const printed = events.join('\n');
  expect(printed).not.toContain('npm install');
  expect(printed).not.toContain('\r');
  expect(printed).not.toContain('\u001b');
});

it('redacts the steps it shows as the bundle redacts the transcript, on the status line and with --verbose', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const live = { transcript: '', earlyStop: '' };
  // The run's credential, a secret the agent wrote itself, and a URL's userinfo.
  const leak = [
    claudeLine({
      type: 'tool_use',
      name: 'Bash',
      input: {
        command:
          'curl -H "x-api-key: sk-ant-test-secret-value" https://example.com',
      },
    }),
    claudeLine({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'echo "AUTH_SECRET=q8Vh2mXrT5nLw9Zp" >> .env.local' },
    }),
    claudeLine({
      type: 'text',
      text: 'The database is postgres://app:Hunter2Hunter2@db:5432/app.',
    }),
  ].join('');
  const { ctx, events } = context({
    status: true,
    live,
    agent: async () => {
      live.transcript += leak;
      await vi.advanceTimersByTimeAsync(2000);
    },
  });
  expect(await main([...RUN, '--verbose'], ctx), events.join('\n')).toBe(0);
  const printed = events.join('\n');
  expect(printed).toContain('    $ curl -H "x-api-key: [redacted]');
  expect(printed).toContain(
    '    $ echo "AUTH_SECRET=[redacted]" >> .env.local',
  );
  expect(printed).toContain(
    '    agent The database is postgres://app:[redacted]@db:5432/app.',
  );
  expect(printed).toContain(
    `status: ${CLEAR}  Running Claude Code (0:01)  agent The database is postgres://app:[redacted]@…`,
  );
  for (const secret of [
    'sk-ant-test-secret-value',
    'q8Vh2mXrT5nLw9Zp',
    'Hunter2Hunter2',
  ])
    expect(printed).not.toContain(secret);
});

/**
 * Docker with no sandbox image yet, whose build answers `exitCode` with `output`, recording whether it streamed;
 * `onBuild`, given, runs as each build starts.
 */
function buildingDocker(exitCode = 0, output = '', onBuild = () => {}) {
  const image = fakeImageDocker('linux/amd64');
  const streams: (boolean | undefined)[] = [];
  return {
    streams,
    docker: {
      run: image.run,
      build: async (args: string[], options?: { stream?: boolean }) => {
        streams.push(options?.stream);
        onBuild();
        return exitCode === 0
          ? image.build(args)
          : { exitCode, output: options?.stream ? '' : output };
      },
    },
  };
}

it("keeps Docker's build output off the terminal while the sandbox image builds, streaming it only with --verbose", async () => {
  const quiet = buildingDocker();
  const { ctx, events } = context({ docker: quiet.docker });
  expect(await main(RUN, ctx), events.join('\n')).toBe(0);
  expect(quiet.streams).toEqual([false]);
  // A stage of its own instead, before any run.
  expect(events.slice(0, events.indexOf('Run 1 of 1'))).toContain(
    '  Building the sandbox image…',
  );
  expect(
    events.filter((line) => line === '  Starting the sandbox…'),
  ).toHaveLength(1);

  // What was printed as each build started streaming.
  const before: string[][] = [];
  const verbose = buildingDocker(0, '', () => before.push([...loud.events]));
  const loud = context({ docker: verbose.docker });
  expect(await main([...RUN, '--verbose'], loud.ctx)).toBe(0);
  // Both the sandbox image and the agent's image.
  expect(verbose.streams).toEqual([true, true]);
  // Docker's output is the progress then, with the agent's install named on a line just before its build streams.
  expect(loud.events.join('\n')).not.toContain('Building the sandbox image');
  expect(before[1]?.at(-1)).toBe(
    '  Installing Claude Code 2.1.335 into a cached image (once per version)…',
  );
  // In CI, --verbose builds as without it: the log keeps what is printed, so only a failed build shows its output.
  const ci = buildingDocker();
  const logged = context({ docker: ci.docker, env: { CI: 'true' } });
  expect(await main([...RUN, '--verbose'], logged.ctx)).toBe(0);
  expect(ci.streams).toEqual([false]);
  expect(logged.events).toContain('  Building the sandbox image…');
});

it("shows the end of Docker's output when the sandbox image build fails", async () => {
  const log = Array.from(
    { length: 100 },
    (_, i) => `#${i + 1} RUN step ${i + 1}`,
  );
  const failing = buildingDocker(1, `${log.join('\n')}\n`);
  const { ctx, events } = context({ docker: failing.docker });
  expect(await main(RUN, ctx)).toBe(1);
  const error = events.at(-1)!;
  expect(error).toBe(
    `error: Building the sandbox image agentpicks-sandbox:${packageJson.version} failed (docker build exit 1). The end of Docker's output:\n${log.slice(-40).join('\n')}`,
  );
  expect(error).not.toContain('#60 ');
});

/**
 * Docker with no sandbox image yet, whose `df` in the base image reads `freeBytes`. Without `stored` the base is
 * missing from its image store, so the `df` fails; `onProbe` runs as each `df` that answers does.
 */
function emptyDocker(
  freeBytes: number,
  { stored = false, onProbe = () => {} } = {},
) {
  const calls: string[][] = [];
  const run = async (args: string[]) => {
    calls.push(args);
    if (args[0] === 'image')
      return { exitCode: args[1] === 'ls' ? 0 : 1, stdout: '', stderr: '' };
    if (args[0] === 'run' && !stored)
      return { exitCode: 125, stdout: '', stderr: 'No such image: almalinux' };
    if (args[0] === 'run') {
      onProbe();
      return { exitCode: 0, stdout: `Avail\n${freeBytes}\n`, stderr: '' };
    }
    return { exitCode: 0, stdout: '', stderr: '' };
  };
  const build = async () => (
    calls.push(['build']),
    { exitCode: 0, output: '' }
  );
  return { calls, docker: { run, build } };
}

/** Each probe's pull policy, and each build, in order. */
const steps = (calls: string[][]) =>
  calls.flatMap((args) =>
    args[0] === 'run'
      ? [`df ${args[3]}`]
      : args[0] === 'build'
        ? ['build']
        : [],
  );

it("refuses a disk too full for a run before building the sandbox image, reading Docker's disk in the base image", async () => {
  const full = emptyDocker(3e9, { stored: true });
  const { ctx, events } = context({
    docker: full.docker,
    env: { npm_command: 'exec' },
  });
  expect(await main(RUN, ctx)).toBe(1);
  expect(events.at(-1)).toBe(
    "error: Docker's disk has 3 GB free, and a sandbox needs 20 GB. Run npx @devtune/agentpicks cleanup to remove what agentpicks created, or docker system prune for unused Docker data.",
  );
  expect(steps(full.calls)).toEqual(['df never']);
  // In the Dockerfile's digest-pinned base, never pulled, labelled with the session so an interrupt removes it.
  const probe = full.calls.at(-1)!;
  expect(BASE_IMAGE).toMatch(/@sha256:[0-9a-f]{64}$/);
  expect(probe.slice(0, 4)).toEqual(['run', '--rm', '--pull', 'never']);
  expect(probe).toContain(BASE_IMAGE);
  expect(probe[probe.indexOf('--label') + 1]).toMatch(
    new RegExp(`^${SESSION_LABEL.replaceAll('.', '\\.')}=[0-9a-f-]{36}$`),
  );

  // With room, the image builds once the space is read.
  const roomy = emptyDocker(50e9, { stored: true });
  await main(RUN, context({ docker: roomy.docker }).ctx);
  expect(steps(roomy.calls)).toEqual(['df never', 'build']);
});

it('builds with no second docker call when the base image is not in the image store', async () => {
  const cold = emptyDocker(3e9);
  await main(RUN, context({ docker: cold.docker }).ctx);
  const probe = cold.calls.findIndex((args) => args[0] === 'run');
  // Only the check for buildx comes between Docker's disk and the build.
  expect(cold.calls.slice(probe, probe + 3).map((args) => args[0])).toEqual([
    'run',
    'buildx',
    'build',
  ]);
});

it("starts no build after an interrupt that came while Docker's disk was read", async () => {
  const exited = new Promise<number>((resolve) => {
    vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
      resolve(code);
    }) as typeof process.exit);
  });
  const interrupted = emptyDocker(50e9, {
    stored: true,
    onProbe: () => void process.emit('SIGINT'),
  });
  const { ctx, events } = context({ docker: interrupted.docker });
  void main(RUN, ctx);
  expect(await exited).toBe(130);
  expect(steps(interrupted.calls)).toEqual(['df never']);
  expect(events).not.toContain('Run 1 of 1');
  vi.restoreAllMocks();
});

it('reads no free space when the sandbox image is already built, and builds when none can be read', async () => {
  const present = fakeImageDocker('linux/amd64');
  const calls: string[][] = [];
  const labels = JSON.stringify({
    [RECIPE_LABEL]: sandboxImageContext(SHIPPED_DOCKERFILE, 'x86_64').recipe,
  });
  const built = {
    run: async (args: string[]) => (
      calls.push(args),
      {
        exitCode: 0,
        stdout:
          args[3] === SANDBOX_IMAGE_FORMAT
            ? `linux/amd64 1000 [] [] ${labels}\n`
            : 'linux/amd64\n',
        stderr: '',
      }
    ),
    build: present.build,
  };
  const reused = context({ docker: built });
  expect(await main(RUN, reused.ctx), reused.events.join('\n')).toBe(0);
  expect(calls.some((args) => args[0] === 'run')).toBe(false);

  // fakeImageDocker's df answers no number, so the build goes ahead.
  const unread = context();
  expect(await main(RUN, unread.ctx), unread.events.join('\n')).toBe(0);
  expect(unread.events).toContain(
    `Built the sandbox image agentpicks-sandbox:${packageJson.version}.`,
  );
});

it('uploads each bundle in one line naming its run by its first 8 characters, with its size and file count', async () => {
  const run = context();
  expect(await main(RUN, run.ctx)).toBe(0);
  const [runId] = readdirSync(join(cwd, 'agentpicks-runs')).filter(
    (name) => !name.startsWith('.'),
  );
  stubFetch({
    [`POST ${UPLOADS}`]: [created(runId!, Object.keys(PICKED), {})],
    [`POST ${UPLOADS}/${runId}/complete`]: [completed(runId!)],
  });
  const { ctx, events } = context({
    env: {
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_PROJECT_ID: TARGET.projectId,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    },
  });
  try {
    expect(await main(['upload', 'agentpicks-runs'], ctx)).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
  // The files it sends: the manifest and each artifact.
  expect(events).toHaveLength(2);
  expectNamesRun(events[0], join(cwd, 'agentpicks-runs', runId!));
  expect(events[0]).toMatch(/\d+\.\d KB, 7 files/);
  expect(events[1]).toBe(`  Upload status: ${UPLOADS}/${runId}`);
});

it('names the run, not the bundle directory, in the upload line when the directory is named something else', async () => {
  expect(await main(RUN, context().ctx)).toBe(0);
  const [runId] = readdirSync(join(cwd, 'agentpicks-runs')).filter(
    (name) => !name.startsWith('.'),
  );
  const dir = join(cwd, 'agentpicks-runs', 'kept-run');
  renameSync(join(cwd, 'agentpicks-runs', runId!), dir);
  stubFetch({
    [`POST ${UPLOADS}`]: [created(runId!, Object.keys(PICKED), {})],
    [`POST ${UPLOADS}/${runId}/complete`]: [completed(runId!)],
  });
  const { ctx, events } = context({
    env: {
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_PROJECT_ID: TARGET.projectId,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    },
  });
  try {
    expect(await main(['upload', dir], ctx)).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
  expectNamesRun(events[0], dir, runId);
});

it('masks a secret the setup wrote to a dotenv file from the first step that shows it, on the status line and with --verbose', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const secret = 'b7Qx9LmZ2vRt8KpW4nYs';
  const live: Live = {
    transcript: '',
    earlyStop: '',
    // As the run reads it after setup: a tracked .env the setup generated.
    secretFiles: `+++ b/.env\n+AUTH_SECRET=${secret}\n+NODE_ENV=development\n`,
  };
  const { ctx, events } = context({
    status: true,
    live,
    agent: async () => {
      // The agent prints the bare value, with no name the transcript's own rules could read it by.
      live.transcript += claudeLine({
        type: 'tool_use',
        name: 'Bash',
        input: { command: `echo ${secret}` },
      });
      await vi.advanceTimersByTimeAsync(2000);
    },
  });
  expect(await main([...RUN, '--verbose'], ctx), events.join('\n')).toBe(0);
  const printed = events.join('\n');
  expect(printed).toContain('    $ echo [redacted]');
  expect(printed).toContain(
    `status: ${CLEAR}  Running Claude Code (0:01)  $ echo [redacted]`,
  );
  expect(printed).not.toContain(secret);
});

it("prints the bundle's redacted transcript after each run in CI with --verbose, and no step while the agent works", async () => {
  // What the agent wrote as it worked, which CI never shows, and the transcript the bundle collected.
  const live = {
    transcript: claudeLine({
      type: 'tool_use',
      name: 'Bash',
      input: { command: 'echo live' },
    }),
    earlyStop: '',
  };
  const transcript = [
    claudeLine({ type: 'text', text: 'Done.\n::error file=app.js::Injected' }),
    claudeLine({
      type: 'tool_use',
      name: 'Bash',
      input: {
        command: 'echo done ##[add-path]/tmp/evil sk-ant-test-secret-value',
      },
    }),
  ].join('');
  const artifacts = { ...PICKED, 'transcript.jsonl': transcript };
  const envs: Record<string, string>[] = [
    { GITHUB_ACTIONS: 'true' },
    { CI: 'true' },
  ];
  for (const env of envs) {
    const ci = context({ live, artifacts, env });
    expect(await main([...RUN, '--verbose'], ci.ctx)).toBe(0);
    const printed = ci.events.join('\n');
    expect(printed).not.toContain('echo live');
    expect(printed).not.toContain('sk-ant-test-secret-value');
    const at = ci.events.indexOf('    agent Done.');
    expect(at).toBeGreaterThan(ci.events.indexOf('Run 1 of 1'));
    // Under GitHub Actions, a workflow command anywhere in what the run prints is inert.
    expect(ci.events.slice(at + 1, at + 3)).toEqual(
      env.GITHUB_ACTIONS
        ? [
            '    : :error file=app.js::Injected',
            '    $ echo done # #[add-path]/tmp/evil [redacted]',
          ]
        : [
            '    ::error file=app.js::Injected',
            '    $ echo done ##[add-path]/tmp/evil [redacted]',
          ],
    );
  }

  // In CI without --verbose, no transcript; on a local terminal, the steps as the agent works, and none after.
  const quiet = context({ live, artifacts, env: { CI: 'true' } });
  expect(await main(RUN, quiet.ctx)).toBe(0);
  expect(quiet.events.join('\n')).not.toContain('agent Done.');
  const local = context({ live, artifacts });
  expect(await main([...RUN, '--verbose'], local.ctx)).toBe(0);
  expect(local.events).toContain('    $ echo live');
  expect(local.events.join('\n')).not.toContain('agent Done.');
});

it('masks a known secret in CI --verbose that rendering a Codex shell command puts back together', async () => {
  // In the transcript the key is split by the shell's escape, so the bundle's redaction can't see it whole.
  const key = 'Zq7$Lm2pXv9Rt4KwB8nY';
  const transcript = `${JSON.stringify({
    type: 'item.completed',
    item: {
      type: 'command_execution',
      command: `/bin/bash -lc "curl -H 'x-api-key: ${key.replace('$', '\\$')}' https://api.example.com"`,
    },
  })}\n`;
  const { ctx, events } = context({
    artifacts: { ...PICKED, 'transcript.jsonl': transcript },
    env: { CI: 'true', ANTHROPIC_API_KEY: key },
  });
  expect(await main([...RUN, '--verbose'], ctx)).toBe(0);
  expect(events.join('\n')).toContain(
    "    $ curl -H 'x-api-key: [redacted]' https://api.example.com",
  );
  expect(events.join('\n')).not.toContain(key);
});

it('masks a known key with a control character inside, which printing strips, on every path that prints steps', async () => {
  const key = 'Zq7Lm2pXv9Rt4KwB8nY0';
  const step = claudeLine({
    type: 'tool_use',
    name: 'Bash',
    input: { command: `echo ${key.slice(0, 8)}\u0001${key.slice(8)}` },
  });
  // In CI with --verbose, from the bundle's transcript after the run.
  const ci = context({
    artifacts: { ...PICKED, 'transcript.jsonl': step },
    env: { CI: 'true', ANTHROPIC_API_KEY: key },
  });
  expect(await main([...RUN, '--verbose'], ci.ctx)).toBe(0);
  expect(ci.events).toContain('    $ echo [redacted]');
  // On a terminal, on the status line and with --verbose, as the agent works.
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
  const live: Live = { transcript: '', earlyStop: '' };
  const local = context({
    status: true,
    live,
    env: { ANTHROPIC_API_KEY: key },
    agent: async () => {
      live.transcript = step;
      await vi.advanceTimersByTimeAsync(2000);
    },
  });
  expect(await main([...RUN, '--verbose'], local.ctx)).toBe(0);
  expect(local.events).toContain('    $ echo [redacted]');
  expect(local.events.join('\n')).toContain('  $ echo [redacted]');
  for (const events of [ci.events, local.events])
    expect(events.join('\n')).not.toContain(key);
});

it('makes a workflow command in an error inert under GitHub Actions', async () => {
  const actions = context({
    env: { GITHUB_ACTIONS: 'true' },
    docker: {
      ...fakeImageDocker('linux/amd64'),
      build: async () => ({
        exitCode: 1,
        output: 'Step 3\n##[error]injected\n::warning::too',
      }),
    },
  });
  expect(await main(RUN, actions.ctx)).not.toBe(0);
  const printed = actions.events.join('\n');
  expect(printed).toContain('# #[error]injected');
  expect(printed).toContain(': :warning::too');
  expect(
    actions.events.some((line) => /^\s*::/m.test(line) || line.includes('##[')),
  ).toBe(false);
});

/** The lines a run printed on standard output, and the rest, which went to standard error. */
const streams = (events: string[]) => ({
  out: events.filter((line) => !line.startsWith('error: ')),
  err: events.filter((line) => line.startsWith('error: ')),
});

it('prints one JSON summary with --json, each run as results --json reads it, and every other line on standard error', async () => {
  const { ctx, events } = context({ status: true });
  expect(await main([...RUN, '--json'], ctx), events.join('\n')).toBe(0);
  const { out, err } = streams(events);
  expect(out).toHaveLength(1);
  const runs = join(cwd, 'agentpicks-runs');
  const summary = JSON.parse(out[0]!) as Record<string, unknown>;
  expect(summary).toEqual({
    out: runs,
    total: 1,
    written: 1,
    uploaded: null,
    runs: [
      expect.objectContaining({
        dir: expect.stringMatching(new RegExp(`^${runs}/[0-9a-f-]{36}$`)),
        runId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        pick: 'sentry',
        packages: ['@sentry/nextjs'],
        check: null,
        usage: expect.objectContaining({
          totalInput: null,
          unmeasured: 'the bundle has no transcript.jsonl',
        }),
      }),
    ],
  });
  const results: string[] = [];
  expect(
    await main(['results', '--json'], {
      ...ctx,
      out: (line) => results.push(line),
    }),
  ).toBe(0);
  expect(summary.runs).toEqual(JSON.parse(results.join('\n')));
  // No status line on standard output: each stage is a plain line on standard error.
  expect(err).toContain('error: Run 1 of 1');
  expect(err).toContain('error:   Pick: sentry (@sentry/nextjs)');
  expect(err).toContain(`error: 1 of 1 run written to ${runs}`);
});

it('still prints the summary with --json when the runs fail after they start, with the exit code run gives', async () => {
  const failing = buildingDocker(1, 'boom\n');
  const { ctx, events } = context({ docker: failing.docker });
  expect(await main([...RUN, '--json'], ctx)).toBe(1);
  const { out, err } = streams(events);
  expect(out.map((line) => JSON.parse(line) as unknown)).toEqual([
    {
      out: join(cwd, 'agentpicks-runs'),
      total: 1,
      written: 0,
      uploaded: null,
      runs: [],
    },
  ]);
  expect(err.at(-1)).toMatch(/^error: Building the sandbox image .* failed/);
});

it('prints no summary with --json when run refuses before any run starts', async () => {
  const { ctx, events } = context();
  expect(await main([...RUN, '--json', '--runs', '0'], ctx)).toBe(1);
  expect(streams(events).out).toEqual([]);
});
