/**
 * ABOUTME: `agentpicks run --concurrency <n>` driven through the CLI against a fake machine, Docker and sandboxes whose
 * agents finish when the spec says: runs start in queue order with at most n sandboxes alive, an interrupt removes
 * every running sandbox and the session's networks, an upload refusal stops new runs and uploads while running ones
 * keep their bundles, a credential that can't be read again fails its run alone, Docker's capacity refuses before any
 * run (naming a value it couldn't read), one agent image build serves every run waiting on it, a run that fails with
 * Docker gone ends the invocation, an interrupt that ends the running agents prints nothing after it, the Test line
 * says how many go at once, the rate-limit hint shows only on a plain marker, and what the terminal and a log show at
 * n = 2.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import packageJson from '../../package.json';
import { findCategoryRequests } from '../catalogue/categories';
import { DOCKER_SANDBOX_LABEL, DockerRequiredError } from '../sandbox/docker';
import {
  refused,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
  templateToolRows,
} from './fake-devtune';
import { fakeRunMachine, KEY, normalisedRun, until } from './fake-run-machine';
import { AGENT_IMAGE_LABEL_VALUE, SESSION_LABEL } from './image';
import { main } from './main';

const DEVTUNE_ENV = {
  DEVTUNE_API_KEY: TARGET.apiKey,
  DEVTUNE_PROJECT_ID: TARGET.projectId,
  DEVTUNE_API_BASE_URL: TARGET.baseUrl,
};
const REFUSAL =
  'Uploading self-runs needs an Agent Picks Local Runner, Cloud or Enterprise plan.';

const run = (runs: number, concurrency: number) => [
  'run',
  '--category',
  'error-tracking',
  '--stack',
  'nextjs',
  '--runs',
  String(runs),
  '--concurrency',
  String(concurrency),
];

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-run-concurrency-'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

/** The fake machine in this spec's directory. */
const machine = (options: Parameters<typeof fakeRunMachine>[1] = {}) =>
  fakeRunMachine(cwd, options);
const normalised = (events: string[]) => normalisedRun(events, cwd);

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

describe('agentpicks run --concurrency', () => {
  it('starts runs in queue order, with at most n sandboxes alive at once', async () => {
    const m = machine({ hold: true });
    const done = main(run(4, 2), m.ctx);
    await m.started(0);
    await m.started(1);
    expect(m.created()).toBe(2);
    // The second run ending frees its worker for the third, while the first still runs.
    m.release(1);
    await m.started(2);
    expect(m.alive()).toBe(2);
    m.release(0);
    await m.started(3);
    m.release(2);
    m.release(3);
    expect(await done, m.events.join('\n')).toBe(0);
    expect(m.most()).toBe(2);
    expect(m.alive()).toBe(0);
    expect(m.events.filter((line) => / Run \d of 4$/.test(line))).toEqual([
      '[1/4] Run 1 of 4',
      '[2/4] Run 2 of 4',
      '[3/4] Run 3 of 4',
      '[4/4] Run 4 of 4',
    ]);
    expect(m.events).toContain(
      'Test: error-tracking (add request) on nextjs, 4 runs, 2 at a time',
    );
    expect(m.events).toContain(
      `4 of 4 runs written to ${join(cwd, 'agentpicks-runs')}`,
    );
  });

  it('says how many go at once when fewer runs than --concurrency', async () => {
    const m = machine();
    expect(await main(run(2, 4), m.ctx), m.events.join('\n')).toBe(0);
    expect(m.events).toContain(
      'Test: error-tracking (add request) on nextjs, 2 runs, 2 at a time',
    );
  });

  it('removes every running sandbox and the session networks on an interrupt, and starts no further run', async () => {
    const exited = new Promise<number>((resolve) => {
      vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
        resolve(code);
      }) as typeof process.exit);
    });
    const m = machine({ hold: true });
    void main(run(4, 2), m.ctx);
    await m.started(0);
    await m.started(1);
    process.emit('SIGINT');
    expect(await exited).toBe(130);
    expect(m.destroyed.toSorted()).toEqual([0, 1]);
    expect(m.alive()).toBe(0);
    const session = m.calls
      .flatMap((args) => args)
      .find((arg) => arg.startsWith(`${SESSION_LABEL}=`));
    expect(m.calls).toContainEqual(
      expect.arrayContaining(['ps', '--all', `label=${session}`]),
    );
    expect(m.calls).toContainEqual(
      expect.arrayContaining(['network', 'ls', `label=${session}`]),
    );
    expect(m.events).toContain(
      "error: Stopping: removing the runs' sandboxes. No bundle written for a run still going.",
    );
    expect(m.events.join('\n')).not.toContain('Run 3 of 4');
    m.release(0);
    m.release(1);
  });

  it('prints nothing after Stopping when removing the sandboxes ends the running agents', async () => {
    const exited = new Promise<number>((resolve) => {
      vi.spyOn(process, 'exit').mockImplementation(((code: number) => {
        resolve(code);
      }) as typeof process.exit);
    });
    const m = machine({ hold: true, destroyEnds: true });
    void main([...run(2, 2), '--no-upload'], m.ctx);
    await m.started(0);
    await m.started(1);
    process.emit('SIGINT');
    expect(await exited).toBe(130);
    // Both agents' commands ended with 137 as their sandboxes went: give their runs every chance to print.
    for (let turns = 0; turns < 500; turns++)
      await new Promise((resolve) => setImmediate(resolve));
    const stopping = m.events.findIndex((line) =>
      line.startsWith('error: Stopping:'),
    );
    expect(new Set(m.destroyed)).toEqual(new Set([0, 1]));
    expect(m.events.slice(stopping + 1)).toEqual([]);
  });

  it('stops new runs and uploads after a refusal, and keeps the bundles of runs still going', async () => {
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([ciCopy()]), setupList([ciCopy()])],
      [`POST ${UPLOADS}`]: [refused(403, 'plan_excludes_uploads', REFUSAL)],
    });
    const m = machine({ hold: true, env: DEVTUNE_ENV });
    const done = main(['run', 'ci', ...run(3, 2).slice(3)], m.ctx);
    await m.started(0);
    await m.started(1);
    m.release(0);
    await until(() => m.events.includes(`error: [1/3] ${REFUSAL}`));
    m.release(1);
    expect(await done).toBe(1);
    const bundles = readdirSync(join(cwd, 'agentpicks-runs'))
      .filter((name) => !name.startsWith('.'))
      .map((name) => join(cwd, 'agentpicks-runs', name));
    expect(bundles).toHaveLength(2);
    const kept = m.events.filter((line) => line.includes('Bundle kept in'));
    expect(kept).toHaveLength(2);
    expect(m.events).toContain(
      `Uploads each bundle to DevTune project ${TARGET.projectId} in run order.`,
    );
    for (const dir of bundles)
      expect(kept.some((line) => line.includes(`Bundle kept in ${dir}.`))).toBe(
        true,
      );
    // The second run's line comes after the refusal, from the run that was still going.
    expect(kept[1]).toMatch(/^error: \[2\/3\] Bundle kept in /);
    expect(m.created()).toBe(2);
    expect(m.events.join('\n')).not.toContain('Run 3 of 3');
    expect(m.events).toContain(
      `2 of 3 runs written to ${join(cwd, 'agentpicks-runs')}`,
    );
    expect(m.events).toContain('0 uploaded to DevTune.');
  });

  it.each([
    { concurrency: 1, prefix: '' },
    { concurrency: 2, prefix: '[2/3] ' },
  ])(
    "fails only the run whose credentials can't be read again, and the rest finish, $concurrency at a time",
    async ({ concurrency, prefix }) => {
      const m = machine();
      // Gone once the first check has passed, and back once one run has failed for it.
      let missing = false;
      Object.defineProperty(m.ctx.io.env, 'ANTHROPIC_API_KEY', {
        get: () => (missing ? undefined : KEY),
        enumerable: true,
        configurable: true,
      });
      m.ctx.docker = {
        ...m.docker,
        version: async () => {
          missing = true;
          return m.docker.version();
        },
      };
      const out = m.ctx.out;
      m.ctx.out = (line) => {
        out(line);
        if (line.includes('Failed reading')) missing = false;
      };
      expect(await main(run(3, concurrency), m.ctx)).toBe(1);
      const failed = m.events.filter((line) => line.includes('Failed reading'));
      expect(failed).toHaveLength(1);
      expect(
        failed[0]?.startsWith(
          `${prefix}  Failed reading Claude Code's credentials: `,
        ),
      ).toBe(true);
      expect(m.events).toContain(`${prefix}  No bundle written.`);
      expect(m.events).toContain(
        `2 of 3 runs written to ${join(cwd, 'agentpicks-runs')}`,
      );
    },
  );

  it.each([
    {
      info: 'sha256:image',
      free: '50000000000',
      unread:
        "its CPUs (docker info's NCPU) or its memory (docker info's MemTotal)",
    },
    {
      info: '0 34359738368',
      free: '50000000000',
      unread: "its CPUs (docker info's NCPU)",
    },
    {
      info: '16 0',
      free: '50000000000',
      unread: "its memory (docker info's MemTotal)",
    },
    {
      info: '16 34359738368',
      free: 'unknown',
      unread: `its free disk space (df in a container from agentpicks-sandbox:${packageJson.version})`,
    },
  ])(
    "allows one run at a time when Docker doesn't return a value, and names it: $unread",
    async ({ info, free, unread }) => {
      const m = machine({ info, free });
      expect(await main(run(2, 2), m.ctx)).toBe(1);
      expect(m.events.at(-1)).toBe(
        `error: --concurrency 2 needs Docker's CPUs, memory and free disk space, and agentpicks couldn't read ${unread}. Use --concurrency 1.`,
      );
      expect(m.created()).toBe(0);
      expect(m.events.join('\n')).not.toContain('Run 1 of 2');
    },
  );

  it('refuses more runs at once than Docker has memory for, before any run starts', async () => {
    const m = machine({ info: '16 15600000000', free: '100000000000' });
    expect(await main(run(4, 4), m.ctx)).toBe(1);
    expect(m.events.at(-1)).toBe(
      'error: --concurrency 4 needs 20 GB of Docker memory, and Docker has 15.6 GB. Use --concurrency 3 or less.',
    );
    expect(m.created()).toBe(0);
  });

  it('builds an uncached agent image once, and the run waiting on it says so', async () => {
    const build = Promise.withResolvers<void>();
    const m = machine({ build: build.promise });
    const done = main(run(2, 2), m.ctx);
    await until(() =>
      m.events.includes("[2/2]   Waiting for Claude Code's image…"),
    );
    build.resolve();
    expect(await done, m.events.join('\n')).toBe(0);
    expect(
      m.calls.filter(
        (args) =>
          args[0] === 'build' &&
          args.includes(`${DOCKER_SANDBOX_LABEL}=${AGENT_IMAGE_LABEL_VALUE}`),
      ),
    ).toHaveLength(1);
    expect(
      m.events.filter((line) => line.includes('Installing Claude Code')),
    ).toEqual([
      '[1/2]   Installing Claude Code 2.1.335 into a cached image (once per version)…',
    ]);
  });

  it.each([
    { stderr: 'API Error: 429 Too Many Requests', hint: true },
    { stderr: 'Error: rate_limit_error: slow down', hint: true },
    { stderr: 'You have hit your Rate Limit for today', hint: true },
    { stderr: 'Error: connect ECONNRESET 104.18.4290.1', hint: false },
    { stderr: 'Error: overloaded', hint: false },
    { stderr: '{"type":"result","usage":{"output_tokens":429}}', hint: false },
    {
      stderr: '    at run (/app/node_modules/cli/index.js:429:13)',
      hint: false,
    },
  ])(
    'adds the rate-limit hint only for a plain marker: $stderr',
    async ({ stderr, hint }) => {
      const m = machine({ agentError: stderr });
      expect(await main(run(2, 2), m.ctx)).toBe(1);
      expect(
        m.events.includes(
          'Some runs hit a rate limit. Run again with --concurrency 1.',
        ),
      ).toBe(hint);
    },
  );

  it("doesn't say a run waits for an image that is already built", async () => {
    const m = machine();
    expect(await main([...run(1, 1), '--no-upload'], m.ctx)).toBe(0);
    const from = m.events.length;
    expect(await main(run(2, 2), m.ctx), m.events.join('\n')).toBe(0);
    expect(m.events.slice(from).join('\n')).not.toContain('Waiting for');
    expect(m.events.slice(from).join('\n')).not.toContain('Installing');
  });

  it.each([
    {
      when: 'a sandbox starts',
      gone: { createError: 'Cannot connect to the Docker daemon' },
    },
    { when: 'a setup runs', gone: { setupFails: true } },
  ])(
    'starts no further run once Docker is unreachable as $when, and ends with its error',
    async ({ gone }) => {
      const m = machine(gone);
      let versions = 0;
      m.ctx.docker = {
        ...m.docker,
        // Reachable for the checks before the runs, gone by the time a run fails.
        version: async () => {
          if (versions++ === 0) return m.docker.version();
          throw new DockerRequiredError(
            "agentpicks requires Docker, and the Docker daemon isn't reachable. Start Docker and try again.",
          );
        },
      };
      expect(await main(run(4, 2), m.ctx)).toBe(1);
      expect(m.events.at(-1)).toBe(
        "error: agentpicks requires Docker, and the Docker daemon isn't reachable. Start Docker and try again.",
      );
      expect(m.events.join('\n')).not.toContain('Run 3 of 4');
    },
  );

  it.each([
    {
      runs: 1,
      concurrency: 2,
      each: '1 run',
      all: '2 runs in all, 2 at a time.',
    },
    {
      runs: 2,
      concurrency: 4,
      each: '2 runs',
      all: '4 runs in all, 4 at a time.',
    },
  ])(
    'with $runs run(s) on each of two stacks and --concurrency $concurrency, says how many go at once on a line of its own',
    async ({ runs, concurrency, each, all }) => {
      mkdirSync(join(cwd, 'agentpicks'));
      writeFileSync(
        join(cwd, 'agentpicks', 'two.yaml'),
        'from: error-tracking\nstacks: [nextjs, nextjs-noinstr]\n',
      );
      const m = machine({ free: '100000000000' });
      const argv = ['run', 'two', '--runs', String(runs), '--no-upload'];
      expect(
        await main([...argv, '--concurrency', String(concurrency)], m.ctx),
        m.events.join('\n'),
      ).toBe(0);
      const tests = m.events.filter((line) => line.startsWith('Test: '));
      expect(tests).toHaveLength(2);
      for (const line of tests) expect(line).toMatch(new RegExp(`, ${each}$`));
      expect(m.events[m.events.indexOf(tests[1] ?? '') + 1]).toBe(all);
    },
  );

  it('never adds the rate-limit hint one run at a time', async () => {
    const m = machine({ agentError: 'API Error: 429 Too Many Requests' });
    expect(await main(run(2, 1), m.ctx)).toBe(1);
    expect(m.events.join('\n')).not.toContain('rate limit');
  });
});

describe('what --concurrency 2 shows', () => {
  /** Two runs: both start, the second finishes first, then the first. */
  async function twoRuns(status: boolean) {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const m = machine({ hold: true, status });
    const done = main([...run(2, 2), '--no-upload'], m.ctx);
    await m.started(0);
    await m.started(1);
    vi.advanceTimersByTime(1000);
    m.release(1);
    await until(() => m.events.some((line) => line.includes('Bundle: ')));
    vi.advanceTimersByTime(1000);
    m.release(0);
    expect(await done).toBe(0);
    return normalised(m.events);
  }

  it('on a terminal: a row per running run, and each run printed above the rows once it ends', async () => {
    expect(await twoRuns(true)).toMatchInlineSnapshot(`
      "agentpicks <version>, Docker 29.9.2
      Agent: Claude Code 2.1.335 at /usr/local/bin/claude, model default (from the agent's default)
      Test: error-tracking (add request) on nextjs, 2 runs, 2 at a time
      Runs with --agent claude-code, the first agent ready here. Pass --agent to choose another; agentpicks doctor lists the agents.
      Passes ANTHROPIC_API_KEY from your environment to Claude Code, for each run only.
      --category tries a template on this machine and uploads nothing. To keep its runs under a DevTune setup, run agentpicks login, then agentpicks init --from error-tracking and agentpicks push.
      Each run gets a fresh container with 2 CPUs and 4 GB of memory, needs 20 GB free on Docker's disk and may write up to 15 GB there while it runs.
      Each run at once needs 5 GB of Docker's memory.
      status: <clear>  Building the sandbox image (0:00)
      status: <clear>
      Built the sandbox image agentpicks-sandbox:<version>.
      status:   Run 1 of 2  Claude Code on nextjs  Installing 2.1.335 into a cached image (0:00)
        Run 2 of 2  Claude Code on nextjs
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Installing 2.1.335 into a cached image (0:00)
        Run 2 of 2  Claude Code on nextjs  Waiting for the image (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Starting the sandbox (0:00)
        Run 2 of 2  Claude Code on nextjs  Waiting for the image (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Starting the sandbox (0:00)
        Run 2 of 2  Claude Code on nextjs  Starting the sandbox (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Setting up (0:00)
        Run 2 of 2  Claude Code on nextjs  Starting the sandbox (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Setting up (0:00)
        Run 2 of 2  Claude Code on nextjs  Setting up (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Running (0:00)
        Run 2 of 2  Claude Code on nextjs  Setting up (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Running (0:00)
        Run 2 of 2  Claude Code on nextjs  Running (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Running (0:00)
        Run 2 of 2  Claude Code on nextjs  Running (0:00)
      status: <clear><up>  Run 1 of 2  Claude Code on nextjs  Running (0:01)
        Run 2 of 2  Claude Code on nextjs  Collecting what the agent did (0:00)
      status: <clear><up>

      Run 2 of 2
        Finished in <n> s. Stopped 60 s after Claude Code made its pick.
        Pick: sentry (@sentry/nextjs)
        Tokens: Unmeasured (the bundle has no transcript.jsonl)
        Bundle: <cwd>/agentpicks-runs/<run-id> (<size> KB, 8 files, 0 redactions)
      status:   Run 1 of 2  Claude Code on nextjs  Running (0:01)
      status: <clear>  Run 1 of 2  Claude Code on nextjs  Running (0:01)
      status: <clear>  Run 1 of 2  Claude Code on nextjs  Collecting what the agent did (0:00)
      status: <clear>

      Run 1 of 2
        Finished in <n> s. Stopped 60 s after Claude Code made its pick.
        Pick: sentry (@sentry/nextjs)
        Tokens: Unmeasured (the bundle has no transcript.jsonl)
        Bundle: <cwd>/agentpicks-runs/<run-id> (<size> KB, 8 files, 0 redactions)

      2 of 2 runs written to <cwd>/agentpicks-runs
      Run agentpicks results to compare runs, or agentpicks inspect <id> to inspect the last run."
    `);
  });

  it('on a terminal with --verbose: each step above the rows, prefixed, and the row shown again at once', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const step = `${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'I will add Sentry.' }] } })}\n`;
    const m = machine({ hold: true, status: true, transcript: step });
    const done = main([...run(2, 2), '--no-upload', '--verbose'], m.ctx);
    await m.started(0);
    await m.started(1);
    await vi.advanceTimersByTimeAsync(2000);
    await until(() => m.events.includes('[2/2]     agent I will add Sentry.'));
    const at = m.events.indexOf('[2/2]     agent I will add Sentry.');
    // The block is drawn again below the line, then once more as run 2's row gets its stage back, before any tick.
    expect(m.events[at + 1]).toMatch(/^status: {3}Run 1 of 2 /);
    expect(m.events[at + 2]).toContain('\r\x1b[2K\x1b[1A\x1b[2K  Run 1 of 2 ');
    expect(m.events[at + 2]).toContain(
      '\n  Run 2 of 2  Claude Code on nextjs  Running (0:0',
    );
    m.release(0);
    m.release(1);
    expect(await done).toBe(0);
  });

  it('off a terminal: every line of a run prefixed with it, with no escape codes', async () => {
    const shown = await twoRuns(false);
    expect(shown).not.toContain('\x1b');
    expect(shown).not.toContain('\r');
    expect(shown).toMatchInlineSnapshot(`
      "agentpicks <version>, Docker 29.9.2
      Agent: Claude Code 2.1.335 at /usr/local/bin/claude, model default (from the agent's default)
      Test: error-tracking (add request) on nextjs, 2 runs, 2 at a time
      Runs with --agent claude-code, the first agent ready here. Pass --agent to choose another; agentpicks doctor lists the agents.
      Passes ANTHROPIC_API_KEY from your environment to Claude Code, for each run only.
      --category tries a template on this machine and uploads nothing. To keep its runs under a DevTune setup, run agentpicks login, then agentpicks init --from error-tracking and agentpicks push.
      Each run gets a fresh container with 2 CPUs and 4 GB of memory, needs 20 GB free on Docker's disk and may write up to 15 GB there while it runs.
      Each run at once needs 5 GB of Docker's memory.
        Building the sandbox image…
      Built the sandbox image agentpicks-sandbox:<version>.
      [1/2] Run 1 of 2
      [2/2] Run 2 of 2
      [1/2]   Installing Claude Code 2.1.335 into a cached image (once per version)…
      [2/2]   Waiting for Claude Code's image…
      [1/2]   Starting the sandbox…
      [2/2]   Starting the sandbox…
      [1/2]   Setting up nextjs with Claude Code 2.1.335…
      [2/2]   Setting up nextjs with Claude Code 2.1.335…
      [1/2]   Running Claude Code…
      [2/2]   Running Claude Code…
      [2/2]   Collecting what the agent did…
      [2/2]   Finished in <n> s. Stopped 60 s after Claude Code made its pick.
      [2/2]   Pick: sentry (@sentry/nextjs)
      [2/2]   Tokens: Unmeasured (the bundle has no transcript.jsonl)
      [2/2]   Bundle: <cwd>/agentpicks-runs/<run-id> (<size> KB, 8 files, 0 redactions)
      [1/2]   Collecting what the agent did…
      [1/2]   Finished in <n> s. Stopped 60 s after Claude Code made its pick.
      [1/2]   Pick: sentry (@sentry/nextjs)
      [1/2]   Tokens: Unmeasured (the bundle has no transcript.jsonl)
      [1/2]   Bundle: <cwd>/agentpicks-runs/<run-id> (<size> KB, 8 files, 0 redactions)

      2 of 2 runs written to <cwd>/agentpicks-runs
      Run agentpicks results to compare runs, or agentpicks inspect <id> to inspect the last run."
    `);
  });
});
