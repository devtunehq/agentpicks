/**
 * ABOUTME: `agentpicks run` with no --concurrency, driven through the CLI against a fake machine: two runs go at once
 * when Docker has room for them, and otherwise, a value Docker didn't return included, one at a time with a line
 * saying why and no refusal. Nothing printed before Docker's room is read names a pace; after a fallback line, the
 * runs print what `--concurrency 1` prints, on and off a terminal. One run reads no capacity.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { fakeRunMachine, normalisedRun, until } from './fake-run-machine';
import { main } from './main';

const RUN = [
  'run',
  '--category',
  'error-tracking',
  '--stack',
  'nextjs',
  '--no-upload',
  '--runs',
];

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-run-default-'));
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(cwd, { recursive: true, force: true });
});

/** Runs `argv` to its end on a fake machine with `options`, and resolves to its exit code, output and Docker calls. */
async function invoke(
  argv: string[],
  options: Parameters<typeof fakeRunMachine>[1] = {},
) {
  const m = fakeRunMachine(cwd, options);
  const code = await main(argv, m.ctx);
  return { code, output: normalisedRun(m.events, cwd), m };
}

/** The lines after the one that holds `marker`. */
const after = (output: string, marker: string) =>
  output
    .split('\n')
    .slice(output.split('\n').findIndex((line) => line.includes(marker)) + 1);

describe('agentpicks run with no --concurrency', () => {
  it('goes two at a time where Docker has room, saying so once the room is read', async () => {
    // Both start, the second finishes first, then the first.
    const m = fakeRunMachine(cwd, { hold: true });
    const done = main([...RUN, '2'], m.ctx);
    await m.started(0);
    await m.started(1);
    m.release(1);
    await until(() => m.events.some((line) => line.includes('Bundle: ')));
    m.release(0);
    expect(await done).toBe(0);
    expect(m.most()).toBe(2);
    const output = normalisedRun(m.events, cwd);
    expect(output).toMatchInlineSnapshot(`
      "agentpicks <version>, Docker 29.9.2
      Agent: Claude Code 2.1.335 at /usr/local/bin/claude, model default (from the agent's default)
      Test: error-tracking (add request) on nextjs, 2 runs
      Runs with --agent claude-code, the first agent ready here. Pass --agent to choose another; agentpicks doctor lists the agents.
      Passes ANTHROPIC_API_KEY from your environment to Claude Code, for each run only.
      --category tries a template on this machine and uploads nothing. To keep its runs under a DevTune setup, run agentpicks login, then agentpicks init --from error-tracking and agentpicks push.
      Each run gets a fresh container with 2 CPUs and 4 GB of memory, needs 20 GB free on Docker's disk and may write up to 15 GB there while it runs.
        Building the sandbox image…
      Built the sandbox image agentpicks-sandbox:<version>.
      2 runs in all, 2 at a time. Each run at once needs 5 GB of Docker's memory.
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

  it('on a terminal, two at a time shows a row per running run', async () => {
    const m = fakeRunMachine(cwd, { hold: true, status: true });
    const done = main([...RUN, '2'], m.ctx);
    await m.started(0);
    await m.started(1);
    m.release(1);
    m.release(0);
    expect(await done).toBe(0);
    expect(m.most()).toBe(2);
    const output = normalisedRun(m.events, cwd);
    expect(output).toContain('2 runs in all, 2 at a time.');
    expect(output).toMatch(/\n {2}Run 2 of 2 {2}Claude Code on nextjs/);
  });

  it('names no pace on the Test lines of several stacks, then how many go at once', async () => {
    mkdirSync(join(cwd, 'agentpicks'));
    writeFileSync(
      join(cwd, 'agentpicks', 'two.yaml'),
      'from: error-tracking\nstacks: [nextjs, nextjs-noinstr]\n',
    );
    const { code, output } = await invoke(['run', 'two', '--no-upload'], {
      free: '100000000000',
    });
    expect(code, output).toBe(0);
    const lines = output.split('\n');
    expect(lines.filter((line) => line.startsWith('Test: '))).toEqual([
      'Test: two setup (add request) on nextjs, 1 run',
      'Test: two setup (add request) on nextjs-noinstr, 1 run',
    ]);
    expect(after(output, 'Built the sandbox image')[0]).toBe(
      "2 runs in all, 2 at a time. Each run at once needs 5 GB of Docker's memory.",
    );
  });

  describe.each([
    {
      state: 'too few CPUs',
      options: { info: '3 34359738368' },
      line: 'Docker has room for one run at a time (2 runs at once need 4 CPUs, and Docker has 3), so the runs go one after another.',
    },
    {
      state: 'too little memory',
      options: { info: '16 8000000000' },
      line: 'Docker has room for one run at a time (2 runs at once need 10 GB of Docker memory, and Docker has 8 GB), so the runs go one after another.',
    },
    {
      state: 'too little free disk',
      options: { free: '30000000000' },
      line: "Docker has room for one run at a time (2 runs at once need 35.6 GB free on Docker's disk, and Docker has 30 GB free), so the runs go one after another.",
    },
    {
      state: 'too little memory for even one by the estimate',
      options: { info: '16 4000000000' },
      line: 'Docker lacks room for 2 runs at once (2 runs at once need 10 GB of Docker memory, and Docker has 4 GB), so the runs go one after another.',
    },
    {
      state: 'an unread memory',
      options: { info: '16 0' },
      line: "agentpicks couldn't read Docker's memory (docker info's MemTotal), so the runs go one after another.",
    },
    {
      state: 'an unread docker info and df',
      options: { info: '', free: 'n/a' },
      line: `agentpicks couldn't read Docker's CPUs (docker info's NCPU) or memory (docker info's MemTotal) or free disk space (df in a container from agentpicks-sandbox:<version>), so the runs go one after another.`,
    },
  ])('with $state', ({ options, line }) => {
    it.each([
      { terminal: false, name: 'off a terminal' },
      { terminal: true, name: 'on a terminal' },
    ])(
      '$name, goes one at a time with no refusal, saying why where a refusal would go, then prints what --concurrency 1 prints',
      async ({ terminal }) => {
        const fallback = await invoke([...RUN, '2'], {
          ...options,
          status: terminal,
        });
        expect(fallback.code, fallback.output).toBe(0);
        expect(fallback.m.most()).toBe(1);
        expect(fallback.output).toContain(
          'Test: error-tracking (add request) on nextjs, 2 runs\n',
        );
        expect(fallback.output).not.toMatch(/\d at a time|in all/);
        expect(fallback.output).not.toContain('error: ');
        expect(after(fallback.output, 'Built the sandbox image')[0]).toBe(line);
        const one = await invoke([...RUN, '2', '--concurrency', '1'], {
          ...options,
          status: terminal,
        });
        expect(after(fallback.output, line)).toEqual(
          after(one.output, 'Built the sandbox image'),
        );
      },
    );
  });

  it('reads no capacity for one run', async () => {
    const { code, output, m } = await invoke([...RUN, '1'], {
      info: '1 1000000000',
    });
    expect(code, output).toBe(0);
    expect(m.calls.some((args) => args[0] === 'info')).toBe(false);
    expect(output).not.toContain('at a time');
    expect(output).not.toContain('one after another');
  });

  it('still refuses an explicit --concurrency 2 that Docker lacks room for', async () => {
    const { code, output, m } = await invoke(
      [...RUN, '2', '--concurrency', '2'],
      { info: '16 8000000000' },
    );
    expect(code).toBe(1);
    expect(output.split('\n').at(-1)).toBe(
      'error: --concurrency 2 needs 10 GB of Docker memory, and Docker has 8 GB. Use --concurrency 1.',
    );
    expect(m.created()).toBe(0);
  });
});
