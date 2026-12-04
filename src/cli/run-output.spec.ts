/**
 * ABOUTME: What `agentpicks run` prints, driven through the CLI against a fake machine, Docker and sandbox: each
 * stage on a live status line on a terminal or as plain lines with heartbeats elsewhere, each run's end with its
 * pick and its bundle in one line (or each file with --verbose), the next commands once after the last run,
 * Docker's free space read in the Dockerfile's base image before the sandbox image is built, and `upload`'s one
 * line per bundle.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import packageJson from '../../package.json';
import type { Sandbox } from '../sandbox/provider';
import { completed, created, stubFetch, TARGET, UPLOADS } from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import { SESSION_LABEL } from './image';
import { main, type CliContext } from './main';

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
}: {
  env?: Record<string, string>;
  agent?: () => void;
  status?: boolean;
  artifacts?: Record<string, string>;
  docker?: Pick<NonNullable<CliContext['docker']>, 'run' | 'build'>;
} = {}) {
  const events: string[] = [];
  const box: Sandbox & { imageDigest(): Promise<string> } = {
    id: 'output-test',
    imageDigest: async () => `sha256:${'c'.repeat(64)}`,
    async exec(command) {
      if (command.includes('run-agent.sh')) agent();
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
    '  Starting the sandbox…',
    // A first run builds the agent's cached image.
    '  Installing Claude Code 2.1.335 into a cached image (once per version)…',
    '  Starting the sandbox…',
    '  Setting up nextjs with Claude Code 2.1.335…',
    '  Running Claude Code…',
    '  Collecting what the agent did…',
    expect.stringMatching(
      /^ {2}Finished in \d+ s\. Stopped 60 s after Claude Code made its pick\.$/,
    ),
    '  Pick: sentry (@sentry/nextjs)',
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

it("lists each bundle's files with --verbose, and names the next commands once after the last run", async () => {
  const { ctx, events } = context();
  expect(
    await main([...RUN, '--runs', '2', '--out', 'my runs', '--verbose'], ctx),
    events.join('\n'),
  ).toBe(0);
  expect(events).toContainEqual(
    expect.stringMatching(/^ {4}artifacts\/package-json\.txt +\d+ B$/),
  );
  expect(events.filter((line) => line === '  Redactions: 0')).toHaveLength(2);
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
  expect(fromFirstRun(events).slice(5, 8)).toEqual([
    '  Running Claude Code…',
    '  Running Claude Code (0:30)',
    '  Running Claude Code (1:00)',
  ]);
  const printed = events.join('\n');
  expect(printed).not.toContain('\r');
  expect(printed).not.toContain('\u001b');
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
  const build = async () => (calls.push(['build']), 0);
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
  const { ctx, events } = context({ docker: full.docker });
  expect(await main(RUN, ctx)).toBe(1);
  expect(events.at(-1)).toBe(
    "error: Docker's disk has 3 GB free, and a sandbox needs 20 GB. Run agentpicks cleanup to remove what agentpicks created, or docker system prune for unused Docker data.",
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
  expect(cold.calls.slice(probe, probe + 2).map((args) => args[0])).toEqual([
    'run',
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
  const built = {
    run: async (args: string[]) => (
      calls.push(args),
      { exitCode: 0, stdout: 'linux/amd64\n', stderr: '' }
    ),
    build: present.build,
  };
  expect(await main(RUN, context({ docker: built }).ctx)).toBe(0);
  expect(calls.some((args) => args[0] === 'run')).toBe(false);

  // fakeImageDocker's df answers no number, so the build goes ahead.
  const unread = context();
  expect(await main(RUN, unread.ctx), unread.events.join('\n')).toBe(0);
  expect(unread.events).toContain(
    `Built the sandbox image agentpicks-sandbox:${packageJson.version}.`,
  );
});

it('uploads each bundle in one line naming it on this machine, with its size and file count', async () => {
  const run = context();
  expect(await main(RUN, run.ctx)).toBe(0);
  const [runId] = readdirSync(join(cwd, 'agentpicks-runs'));
  const dir = join(cwd, 'agentpicks-runs', runId!);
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
  expect(events).toEqual([
    expect.stringMatching(
      new RegExp(
        `^ {2}Uploaded ${dir} \\(\\d+\\.\\d KB, 7 files\\) to DevTune; analysis pending\\.$`,
      ),
    ),
    `  Upload status: ${UPLOADS}/${runId}`,
  ]);
});

it('names the run id in the upload line when the bundle directory is named something else', async () => {
  expect(await main(RUN, context().ctx)).toBe(0);
  const [runId] = readdirSync(join(cwd, 'agentpicks-runs'));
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
  expect(events[0]).toMatch(
    new RegExp(
      `^ {2}Uploaded ${dir} \\(\\d+\\.\\d KB, 7 files\\) to DevTune as run ${runId}; analysis pending\\.$`,
    ),
  );
});
