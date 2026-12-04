/**
 * ABOUTME: A run's live view of its agent, through `runInSandbox` on a fake sandbox whose transcript grows a few bytes
 * at a time: the steps it shows, read in pieces cut mid-line and mid-character, are the whole transcript's steps as
 * `inspect --transcript` prints them, a partial last line never shows, the early stop's pick is passed on once, a
 * failed read is skipped, and a run with no watch reads nothing while the agent works.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { ENVIRONMENTS } from '../catalogue/environments';
import {
  AGENT_WATCH_MS,
  AGENT_WATCH_READ_MS,
  runInSandbox,
  type SandboxRunHooks,
} from '../run/sandbox-run';
import type { Sandbox } from '../sandbox/provider';
import { transcriptLines } from './inspect-command';
import { readTranscript } from './inspect-read';
import {
  printedRedactor,
  type RunActivity,
  SECRET_FILES_COMMAND,
  watchActivity,
} from './run-activity';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => vi.useRealTimers());

const JOB = {
  id: 'run-1',
  environment: ENVIRONMENTS[0]!,
  signals: { earlyStop: { installPattern: 'x', codePattern: 'x' } },
  agent: 'claude_code' as const,
  model: 'default',
  prompt: 'Add error tracking.',
};

const line = (value: unknown) => `${JSON.stringify(value)}\n`;
const assistant = (block: Record<string, unknown>) =>
  line({ type: 'assistant', message: { content: [block] } });

/** A Claude Code transcript with multi-byte text, lines that hold no step, and a step of several lines. */
const TRANSCRIPT = [
  line({ type: 'system', subtype: 'init' }),
  assistant({ type: 'text', text: 'Je vais ajouter Sentry — 好的 ✅' }),
  assistant({
    type: 'tool_use',
    name: 'Bash',
    input: { command: 'npm install @sentry/nextjs' },
  }),
  line({ type: 'user', message: { content: [{ type: 'tool_result' }] } }),
  assistant({
    type: 'tool_use',
    name: 'Bash',
    input: { command: "cat <<'EOF' > a.ts\nexport const é = 1;\nEOF" },
  }),
  assistant({
    type: 'tool_use',
    name: 'Write',
    input: { file_path: '/work/app/sentry.client.config.ts' },
  }),
].join('');

/**
 * A sandbox whose agent writes `bytes` `step` bytes at a time, one watch interval apart, then `trailing` (a line it
 * never finishes); its watch reads answer from the bytes written so far, and `failing` reads throw.
 */
function sandbox({
  bytes,
  step,
  trailing = '',
  earlyStopAt = Infinity,
  failing = 0,
}: {
  bytes: Buffer;
  step: number;
  trailing?: string;
  earlyStopAt?: number;
  failing?: number;
}) {
  let written: Buffer = Buffer.alloc(0);
  let earlyStop = '';
  // When the record was written, by the sandbox's clock.
  let writtenAt = '';
  const nowSec = () => Math.floor(Date.now() / 1000);
  let failures = failing;
  const commands: string[] = [];
  const box: Sandbox = {
    id: 'watch-test',
    async exec(command) {
      commands.push(command);
      if (command.includes('run-agent.sh')) {
        for (let end = step; end < bytes.length + step; end += step) {
          written = bytes.subarray(0, Math.min(end, bytes.length));
          if (end >= earlyStopAt && !earlyStop) {
            earlyStop = '{"reason":"install","triggerSec":3,"graceSec":60}';
            writtenAt = String(nowSec());
          }
          await vi.advanceTimersByTimeAsync(AGENT_WATCH_MS);
        }
        written = Buffer.concat([written, Buffer.from(trailing)]);
        return { exitCode: 0, stdout: 'done 0\n', stderr: '' };
      }
      // A watch read: the transcript from a byte offset when it reads it, then the record.
      if (command.includes('earlystop.json')) {
        if (failures-- > 0)
          throw new Error('sandbox watch-test no longer exists');
        const from = /^tail -c \+(\d+) /.exec(command);
        const transcript = from
          ? written.subarray(Number(from[1]) - 1).toString('utf8')
          : '';
        return {
          exitCode: 0,
          stdout: `${transcript}\0${writtenAt} ${nowSec()}\n${earlyStop}`,
          stderr: '',
        };
      }
      if (command === SECRET_FILES_COMMAND)
        return { exitCode: 0, stdout: '\0', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    spawn: async () => {},
    writeFile: async () => {},
    readFile: async (path) =>
      path.endsWith('/meta.json') ? '{"exitCode":0}' : null,
    destroy: async () => {},
  };
  return {
    commands,
    provider: {
      name: 'fake',
      create: async () => box,
      get: async () => box,
    },
  };
}

/** The hooks a self-run gives `runInSandbox` for `activity`: the watch, and its secret-file read before the agent. */
function liveHooks(activity: RunActivity): Partial<SandboxRunHooks> {
  const watch = watchActivity(activity, []);
  return { watchAgent: watch, beforeAgent: watch.learn };
}

/** Runs the job on `box`, collecting the lines of each step it shows and each pick seen. */
async function watched(
  box: ReturnType<typeof sandbox>,
  hooks: Partial<SandboxRunHooks> = {},
) {
  const shown: string[] = [];
  const picks: number[] = [];
  const run = await runInSandbox(JOB, box.provider, {
    configure: () => ({}),
    redact: (text) => text,
    ...liveHooks({
      step: (lines) => shown.push(...lines),
      pickSeen: (graceLeftSec) => picks.push(graceLeftSec),
    }),
    ...hooks,
  });
  return { run, shown, picks };
}

it("shows the whole transcript's steps as inspect prints them, however its writes are cut", async () => {
  const bytes = Buffer.from(TRANSCRIPT);
  const whole = transcriptLines(readTranscript(TRANSCRIPT));
  expect(whole).toContain('$ npm install @sentry/nextjs');
  expect(whole).toContain('agent Je vais ajouter Sentry — 好的 ✅');
  // Cuts of 1, 7 and 50 bytes land mid-line, and 1 and 7 mid-character too.
  for (const step of [1, 7, 50, bytes.length]) {
    const box = sandbox({ bytes, step });
    const { run, shown } = await watched(box);
    expect(run.status, String(step)).toBe('ok');
    // Read as it grows, once a watch interval, and once more after the agent exits.
    expect(
      box.commands.filter((command) => command.startsWith('tail -c')),
    ).toHaveLength(Math.ceil(bytes.length / step) + 1);
    expect(shown, String(step)).toEqual(whole);
    expect(shown.join('\n')).not.toContain('�');
  }
});

it('never shows a partial last line, even once the agent has exited', async () => {
  const bytes = Buffer.from(TRANSCRIPT);
  const { shown } = await watched(
    sandbox({
      bytes,
      step: 40,
      trailing: assistant({
        type: 'tool_use',
        name: 'Bash',
        input: { command: 'npm run build' },
      }).slice(0, 60),
    }),
  );
  expect(shown).toEqual(transcriptLines(readTranscript(TRANSCRIPT)));
  expect(shown.join('\n')).not.toContain('npm run build');
});

it("passes on the early stop's pick once, and skips a read that fails", async () => {
  const bytes = Buffer.from(TRANSCRIPT);
  const { run, shown, picks } = await watched(
    sandbox({ bytes, step: 30, earlyStopAt: 90, failing: 2 }),
  );
  expect(run.status).toBe('ok');
  // Read one interval after the watcher wrote its record: 59 of its 60 s left.
  expect(picks).toEqual([59]);
  // The reads that failed are read again from where the last one ended.
  expect(shown).toEqual(transcriptLines(readTranscript(TRANSCRIPT)));
});

it('reads nothing while the agent works when the run has no watch', async () => {
  const box = sandbox({ bytes: Buffer.from(TRANSCRIPT), step: 30 });
  const run = await runInSandbox(JOB, box.provider, {
    configure: () => ({}),
    redact: (text) => text,
  });
  expect(run.status).toBe('ok');
  expect(box.commands.some((command) => command.includes('tail -c'))).toBe(
    false,
  );
});

/** A sandbox whose agent runs `agent`, and whose watch reads answer `answer(command, signal)`. */
function scripted(
  agent: () => Promise<void>,
  answer: (signal?: AbortSignal) => Promise<string> | string,
) {
  const reads: string[] = [];
  const box: Sandbox = {
    id: 'scripted',
    async exec(command, options) {
      if (command.includes('run-agent.sh')) {
        await agent();
        return { exitCode: 0, stdout: 'done 0\n', stderr: '' };
      }
      if (command.startsWith('tail -c')) {
        reads.push(command);
        return {
          exitCode: 0,
          stdout: await answer(options?.signal),
          stderr: '',
        };
      }
      if (command === SECRET_FILES_COMMAND)
        return { exitCode: 0, stdout: '\0', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    spawn: async () => {},
    writeFile: async () => {},
    readFile: async (path) =>
      path.endsWith('/meta.json') ? '{"exitCode":0}' : null,
    destroy: async () => {},
  };
  return {
    reads,
    provider: { name: 'fake', create: async () => box, get: async () => box },
  };
}

/** Runs `box`'s job, collecting what the live view shows. */
async function scriptedRun(
  box: ReturnType<typeof scripted>,
  interrupted?: AbortSignal,
) {
  const shown: string[] = [];
  const started: string[] = [];
  const picks: number[] = [];
  const run = await runInSandbox(JOB, box.provider, {
    configure: () => ({}),
    redact: (text) => text,
    ...liveHooks({
      step: (lines) => shown.push(...lines),
      started: (text) => started.push(text),
      pickSeen: (left) => picks.push(left),
    }),
    ...(interrupted ? { interrupted } : {}),
  });
  return { run, shown, started, picks };
}

it("counts the grace down from the watcher's own record, and announces no pick once it is stopping the agent or the agent is done", async () => {
  // The record was written 20 s before this read, by the sandbox's clock.
  const late = await scriptedRun(
    scripted(
      () => vi.advanceTimersByTimeAsync(AGENT_WATCH_MS).then(() => {}),
      () =>
        '\u00001000 1020\n{"reason":"install","triggerSec":3,"graceSec":60}',
    ),
  );
  expect(late.picks).toEqual([40]);
  // Stopping, or killed: the countdown is over.
  for (const record of [
    '{"reason":"install","triggerSec":3,"graceSec":60,"stopping":true}',
    '{"reason":"install","triggerSec":3,"graceSec":60,"agentFound":true,"killed":true}',
  ]) {
    const over = await scriptedRun(
      scripted(
        () => vi.advanceTimersByTimeAsync(AGENT_WATCH_MS).then(() => {}),
        () => `\u00001000 1070\n${record}`,
      ),
    );
    expect(over.picks).toEqual([]);
  }
  // First seen on the read after the agent exited: nothing is announced.
  const after = await scriptedRun(
    scripted(
      async () => {},
      () =>
        '\u00001000 1001\n{"reason":"install","triggerSec":3,"graceSec":60}',
    ),
  );
  expect(after.picks).toEqual([]);
});

it('shows a Codex command as it starts, and its step once it completes', async () => {
  const command = {
    type: 'command_execution',
    command: "/bin/bash -lc 'npm install @sentry/node'",
  };
  let transcript = `${JSON.stringify({ type: 'item.started', item: command })}\n`;
  const box = scripted(
    async () => {
      await vi.advanceTimersByTimeAsync(AGENT_WATCH_MS);
      transcript = `${JSON.stringify({ type: 'item.completed', item: { ...command, exit_code: 0 } })}\n`;
      await vi.advanceTimersByTimeAsync(AGENT_WATCH_MS);
    },
    () => {
      const read = transcript;
      transcript = '';
      return `${read}\u0000 1000\n`;
    },
  );
  const { started, shown } = await scriptedRun(box);
  expect(started).toEqual(['$ npm install @sentry/node']);
  expect(shown).toEqual(['$ npm install @sentry/node']);
});

it('stops reading once the run is interrupted, with no read after the agent', async () => {
  const interrupt = new AbortController();
  const box = scripted(
    async () => {
      await vi.advanceTimersByTimeAsync(2 * AGENT_WATCH_MS);
      interrupt.abort();
      await vi.advanceTimersByTimeAsync(5 * AGENT_WATCH_MS);
    },
    () => '\u0000 1000\n',
  );
  await scriptedRun(box, interrupt.signal);
  expect(box.reads).toHaveLength(2);
});

it('ends a read still going when the agent exits, and bounds the read after it on its own', async () => {
  // Every read hangs until its signal aborts.
  const box = scripted(
    () => vi.advanceTimersByTimeAsync(AGENT_WATCH_MS).then(() => {}),
    (signal) =>
      new Promise((resolve) =>
        signal?.addEventListener('abort', () => resolve(''), { once: true }),
      ),
  );
  const started = performance.now();
  const { run } = await scriptedRun(box);
  expect(run.status).toBe('ok');
  // The read in progress ends at once; the last one at its own deadline, AGENT_WATCH_READ_MS.
  expect(box.reads).toHaveLength(2);
  const took = performance.now() - started;
  expect(took).toBeGreaterThanOrEqual(AGENT_WATCH_READ_MS - 100);
  expect(took).toBeLessThan(AGENT_WATCH_READ_MS + 2000);
}, 15_000);

it('reads only the early-stop record for an activity without steps (CI), and nothing after the agent', async () => {
  const bytes = Buffer.from(TRANSCRIPT);
  const box = sandbox({ bytes, step: 30, earlyStopAt: 90 });
  const picks: number[] = [];
  const run = await runInSandbox(JOB, box.provider, {
    configure: () => ({}),
    redact: (text) => text,
    ...liveHooks({ pickSeen: (left) => picks.push(left) }),
  });
  expect(run.status).toBe('ok');
  expect(picks).toEqual([59]);
  const reads = box.commands.filter((command) =>
    command.includes('earlystop.json'),
  );
  // One a watch interval while the agent works, and none after.
  expect(reads).toHaveLength(Math.ceil(bytes.length / 30));
  expect(reads.some((command) => command.includes('transcript'))).toBe(false);
});

it('reads nothing when the run was interrupted before the agent started', async () => {
  const box = sandbox({ bytes: Buffer.from(TRANSCRIPT), step: 30 });
  const { shown } = await watched(box, { interrupted: AbortSignal.abort() });
  expect(box.commands.filter((c) => c.includes('earlystop.json'))).toEqual([]);
  expect(shown).toEqual([]);
});

it('stops the read after the agent when an interrupt comes while it runs', async () => {
  const interrupt = new AbortController();
  // The agent exits at once, so the only read is the one after it, which hangs until its signal aborts.
  const box = scripted(
    async () => {},
    (signal) => {
      interrupt.abort();
      return new Promise((resolve) => {
        if (signal?.aborted) resolve('');
        signal?.addEventListener('abort', () => resolve(''), { once: true });
      });
    },
  );
  const started = performance.now();
  const { run } = await scriptedRun(box, interrupt.signal);
  expect(run.status).toBe('ok');
  expect(box.reads).toHaveLength(1);
  expect(performance.now() - started).toBeLessThan(AGENT_WATCH_READ_MS / 2);
});

/** A sandbox answering only the secret-file read, with `answer`. */
function secretFiles(answer: Sandbox['exec']): Sandbox {
  return {
    id: 'secret-files',
    exec: answer,
    spawn: async () => {},
    writeFile: async () => {},
    readFile: async () => null,
    destroy: async () => {},
  };
}

it("masks the Rails key files' values from the first step, and shows no step until the secret files are read", async () => {
  const key = 'f3a9c1e07b2d4e6a8c0b1d2e3f4a5b6c';
  const update = {
    transcript: assistant({
      type: 'tool_use',
      name: 'Bash',
      input: { command: `echo ${key}` },
    }),
    pickSeen: null,
  };
  const watch = (reads: string[], picks: number[] = []) =>
    watchActivity(
      {
        step: (lines) => reads.push(...lines),
        pickSeen: (left) => picks.push(left),
      },
      [],
    );

  const shown: string[] = [];
  const read = watch(shown);
  read.onUpdate(update);
  expect(shown).toEqual([]);
  await read.learn(
    secretFiles(async (command) => {
      expect(command).toBe(SECRET_FILES_COMMAND);
      return { exitCode: 0, stdout: `\0${key}\n`, stderr: '' };
    }),
  );
  read.onUpdate(update);
  expect(shown).toEqual(['$ echo [redacted]']);

  // A read that fails, exits non-zero or prints no key-file section shows no step, but still the pick.
  for (const exec of [
    async () => {
      throw new Error('sandbox secret-files no longer exists');
    },
    async () => ({ exitCode: -1, stdout: '', stderr: '' }),
    async () => ({ exitCode: 0, stdout: '+++ b/.env\n', stderr: '' }),
  ]) {
    const none: string[] = [];
    const picks: number[] = [];
    const failed = watch(none, picks);
    await failed.learn(secretFiles(exec));
    failed.onUpdate({ ...update, pickSeen: { graceLeftSec: 30 } });
    expect(none).toEqual([]);
    expect(picks).toEqual([30]);
  }
});

it('masks a secret in the forms printing gives it: stripped of a control, and folded onto the status line', async () => {
  // A control inside the credential is stripped as the step prints; whitespace inside it folds on the status line.
  const stripped = 'sk-live-\u0007a1b2c3d4e5f6a7b8';
  const folded = 'pass phrase-9f8e7d6c5b4a3210';
  const lines: string[] = [];
  const statuses: string[] = [];
  const watch = watchActivity(
    {
      step: (step, status) => {
        lines.push(...step);
        statuses.push(status);
      },
      started: (status) => statuses.push(status),
      pickSeen: () => {},
    },
    [stripped, folded],
  );
  await watch.learn(
    secretFiles(async () => ({ exitCode: 0, stdout: '\0', stderr: '' })),
  );
  watch.onUpdate({
    transcript: assistant({
      type: 'tool_use',
      name: 'Bash',
      input: { command: `echo ${stripped} pass\t\tphrase-9f8e7d6c5b4a3210` },
    }),
    pickSeen: null,
  });
  expect(lines.join('\n')).not.toContain('a1b2c3d4e5f6a7b8');
  expect(statuses).toEqual(['$ echo [redacted] [redacted]']);

  // What a run prints once it is written (its outcome's lines, a pick among them) folds the same way.
  const redact = printedRedactor([stripped], [folded]);
  expect(redact('  Pick: pass phrase-9f8e7d6c5b4a3210')).toBe(
    '  Pick: [redacted]',
  );
  expect(redact('sk-live-\u0007a1b2c3d4e5f6a7b8')).not.toContain('a1b2c3d4');
});

it('reads no secret files and shows no step for an activity without steps (CI)', async () => {
  const picks: number[] = [];
  const commands: string[] = [];
  const watch = watchActivity({ pickSeen: (left) => picks.push(left) }, []);
  await watch.learn(
    secretFiles(async (command) => {
      commands.push(command);
      return { exitCode: 0, stdout: '\0', stderr: '' };
    }),
  );
  expect(commands).toEqual([]);
  watch.onUpdate({
    transcript: assistant({ type: 'text', text: 'hi' }),
    pickSeen: { graceLeftSec: 10 },
  });
  expect(picks).toEqual([10]);
});

it('reads the secret files in bash, and fails when reading any of them fails partway', () => {
  const app = mkdtempSync(join(tmpdir(), 'agentpicks-secret-files-'));
  try {
    mkdirSync(join(app, 'sub'));
    mkdirSync(join(app, 'config'));
    writeFileSync(join(app, '.env'), 'AUTH_SECRET=one\n');
    writeFileSync(join(app, 'sub/.env.local'), 'TOKEN=two\n');
    writeFileSync(join(app, 'config/master.key'), 'f3a9c1e07b2d4e6a\n');
    const command = SECRET_FILES_COMMAND.replace('/work/app', app);
    const read = (path = process.env.PATH) =>
      spawnSync('bash', ['-c', command], {
        encoding: 'utf8',
        env: { PATH: path },
      });

    const whole = read();
    expect(whole.status).toBe(0);
    const [dotenv, keys] = whole.stdout.split('\0');
    expect(dotenv).toContain('+++ b/.env\n+AUTH_SECRET=one\n');
    expect(dotenv).toContain('+++ b/sub/.env.local\n+TOKEN=two\n');
    expect(keys).toBe('f3a9c1e07b2d4e6a\n\n');

    // A `head` that can't read sub/.env.local, after reading any file before it.
    const bin = join(app, 'bin');
    mkdirSync(bin);
    writeFileSync(
      join(bin, 'head'),
      `#!/bin/bash\ncase "$*" in *sub/.env.local*) exit 1 ;; esac\nexec ${spawnSync('bash', ['-c', 'command -v head'], { encoding: 'utf8' }).stdout.trim()} "$@"\n`,
      { mode: 0o755 },
    );
    expect(read(`${bin}:${process.env.PATH}`).status).not.toBe(0);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
