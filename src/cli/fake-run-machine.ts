/**
 * ABOUTME: A fake machine for driving `agentpicks run` through the CLI several runs at a time: Docker that reports its
 * CPUs, memory and free disk space, sandboxes the spec holds and releases, and the printed output normalised for
 * comparison.
 */
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import packageJson from '../../package.json';
import type { Sandbox } from '../sandbox/provider';
import { fakeHost, fakeImageDocker, SHIPPED_DOCKERFILE } from './fake-host';
import type { CliContext } from './main';
import { SECRET_FILES_COMMAND } from './run-activity';

const DOCKERFILE_DIR = fileURLToPath(new URL('../../docker', import.meta.url));
export const KEY = 'sk-ant-test-secret-value';
const PACKAGE_JSON = (deps: string) =>
  `=== ./package.json\n{\n  "name": "app",\n  "dependencies": {\n    "next": "15.0.0"${deps}\n  }\n}\n`;
const PICKED: Record<string, string> = {
  'meta.json': '{"exitCode":143}',
  'package-json.txt': PACKAGE_JSON(',\n    "@sentry/nextjs": "10.0.0"'),
  'manifests.txt': '',
  'baseline-manifests.txt': PACKAGE_JSON('').replace('./', ''),
  'diff.patch': '+Sentry.init()\n',
  'earlystop.json':
    '{"reason":"install","triggerSec":55,"graceSec":60,"killed":true,"agentFound":true}',
};

/**
 * Resolves once `ready()` holds, checking every 5 ms for up to about 4 s. It waits on timers, not on turns of the event
 * loop: a bundle's file writes finish on libuv's thread pool, which a loaded machine can hold past any fixed count of
 * turns. The specs fake only `setInterval` and `Date`, so `setTimeout` here is real.
 */
export async function until(ready: () => boolean): Promise<void> {
  for (let checks = 0; !ready(); checks++) {
    if (checks > 800) throw new Error('never became ready');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * In `cwd`, a machine whose Docker reports `info` (`NCPU MemTotal`) and `free` bytes, and whose sandboxes are numbered in the
 * order they are created. With `hold`, sandbox i's agent waits for `release(i)`; `agentError` fails every agent with
 * that error output. `build`, given, holds each agent image build until it resolves.
 */
export function fakeRunMachine(
  cwd: string,
  {
    status = false,
    env = {},
    commands = { claude: '2.1.335 (Claude Code)' },
    info = '16 34359738368',
    free = '50000000000',
    hold = false,
    agentError,
    build,
    transcript = '',
    createError,
    setupFails = false,
    destroyEnds = false,
  }: {
    status?: boolean;
    env?: Record<string, string>;
    /** The agents on PATH, by command, with their `--version` output; Claude Code alone unless given. */
    commands?: Record<string, string>;
    info?: string;
    free?: string;
    hold?: boolean;
    agentError?: string;
    build?: Promise<void>;
    /** What every agent's transcript holds while it runs. */
    transcript?: string;
    /** Fails every sandbox's creation with this error. */
    createError?: string;
    /** Fails every run's setup step. */
    setupFails?: boolean;
    /** Removing a sandbox ends its agent's command with exit 137, as `docker rm -f` does. */
    destroyEnds?: boolean;
  } = {},
) {
  const events: string[] = [];
  const calls: string[][] = [];
  const alive = new Set<number>();
  const destroyed: number[] = [];
  const killed = new Set<number>();
  let created = 0;
  let most = 0;
  const gates = Array.from({ length: 8 }, () => ({
    started: Promise.withResolvers<void>(),
    release: Promise.withResolvers<void>(),
  }));
  const image = fakeImageDocker('linux/amd64');
  const docker: NonNullable<CliContext['docker']> = {
    version: async () => '29.9.2',
    platform: async () => 'linux/amd64',
    run: async (args) => {
      calls.push(args);
      if (args[0] === 'info' && args[2] === '{{.NCPU}} {{.MemTotal}}')
        return { exitCode: 0, stdout: `${info}\n`, stderr: '' };
      if (args[0] === 'run' && args.includes('--entrypoint'))
        return { exitCode: 0, stdout: `Avail\n${free}\n`, stderr: '' };
      if (args[0] === 'context')
        return { exitCode: 0, stdout: 'default\n', stderr: '' };
      if (args[0] === 'buildx')
        return { exitCode: 0, stdout: 'Driver: docker\n', stderr: '' };
      if (args[0] === 'build' && build) await build;
      return image.run(args);
    },
    build: image.build,
    provider: () => ({
      name: 'fake',
      create: async () => {
        if (createError) throw new Error(createError);
        const index = created++;
        alive.add(index);
        most = Math.max(most, alive.size);
        return sandbox(index);
      },
      get: async () => null,
    }),
  };
  const sandbox = (
    index: number,
  ): Sandbox & { imageDigest(): Promise<string> } => ({
    id: `box-${index}`,
    imageDigest: async () => `sha256:${'c'.repeat(64)}`,
    async exec(command) {
      if (setupFails && command.includes('/setup.sh '))
        return { exitCode: 1, stdout: '', stderr: 'npm error ERESOLVE\n' };
      if (command.includes('run-agent.sh')) {
        gates[index]?.started.resolve();
        if (hold) await gates[index]?.release.promise;
        if (killed.has(index)) return { exitCode: 137, stdout: '', stderr: '' };
        if (agentError) return { exitCode: 1, stdout: '', stderr: agentError };
      }
      const from = /^tail -c \+(\d+) /.exec(command);
      if (from)
        return {
          exitCode: 0,
          stdout: `${Buffer.from(transcript)
            .subarray(Number(from[1]) - 1)
            .toString()}\0 ${Math.floor(Date.now() / 1000)}\n`,
          stderr: '',
        };
      if (command === SECRET_FILES_COMMAND)
        return { exitCode: 0, stdout: '\0', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    spawn: async () => {},
    writeFile: async () => {},
    readFile: async (path) => {
      const name = path.split('/').at(-1) ?? '';
      if (agentError && name === 'agent.err') return agentError;
      if (agentError && name === 'meta.json') return '{"exitCode":1}';
      return PICKED[name] ?? null;
    },
    destroy: async () => {
      alive.delete(index);
      destroyed.push(index);
      if (destroyEnds) {
        killed.add(index);
        gates[index]?.release.resolve();
      }
    },
  });
  const ctx: CliContext = {
    io: fakeHost({
      commands,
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
    docker,
  };
  return {
    ctx,
    docker,
    events,
    calls,
    destroyed,
    alive: () => alive.size,
    most: () => most,
    created: () => created,
    started: (index: number) => gates[index]?.started.promise,
    release: (index: number) => gates[index]?.release.resolve(),
  };
}

/** `events` as one string, with what changes from one invocation to the next in `cwd` replaced by a name; escape codes shown by name. */
export function normalisedRun(events: string[], cwd: string): string {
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
    .replace(/Finished in \d+ s/g, 'Finished in <n> s')
    .replaceAll('\r\x1b[2K', '<clear>')
    .replaceAll('\x1b[1A\x1b[2K', '<up>');
}
