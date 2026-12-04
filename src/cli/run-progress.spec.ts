/**
 * ABOUTME: The run status line on a fake terminal: redrawn each second with the stage's time, the agent's latest
 * step and the early stop's countdown, cleared on stop, cut to the terminal's current width (the step first, then
 * the label) while the time stays, lines printed above it, and silent for a stage that starts after an interrupt;
 * without a terminal, a plain line per stage, a heartbeat every 30 s and one line for a pick seen, with no carriage
 * return or escape code.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { HEARTBEAT_MS, runProgress, STATUS_TICK_MS } from './run-progress';

const CLEAR = '\r\x1b[2K';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => vi.useRealTimers());

/** A fake terminal `columns` wide (unset: no width known), recording every write. */
function terminal(columns?: number) {
  const writes: string[] = [];
  const size = { columns };
  return {
    writes,
    size,
    status: {
      write: (text: string) => writes.push(text),
      columns: () => size.columns,
    },
  };
}

it('redraws one status line on a terminal each second, and clears it on stop', () => {
  const tty = terminal();
  const lines: string[] = [];
  const progress = runProgress({
    out: (line) => lines.push(line),
    status: tty.status,
  });
  progress.stage('Setting up nextjs with Codex 0.173.0');
  vi.advanceTimersByTime(53 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Setting up nextjs with Codex 0.173.0 (0:53)`,
  );
  expect(tty.writes).toHaveLength(54);

  // A new stage clears the last and starts its own clock.
  progress.stage('Codex is working');
  vi.advanceTimersByTime(130 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(`${CLEAR}  Codex is working (2:10)`);

  tty.writes.length = 0;
  progress.stop();
  vi.advanceTimersByTime(10 * STATUS_TICK_MS);
  // Stopped, the line is cleared once and never drawn again.
  expect(tty.writes).toEqual([CLEAR]);
  expect(lines).toEqual([]);
});

it('shortens the label to the width the terminal has at each redraw, keeping the time', () => {
  const tty = terminal(30);
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Setting up your repository with Claude Code 2.1.335');
  expect(tty.writes.at(-1)).toBe(`${CLEAR}  Setting up your rep… (0:00)`);
  tty.size.columns = 80;
  vi.advanceTimersByTime(STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Setting up your repository with Claude Code 2.1.335 (0:01)`,
  );
  tty.size.columns = 10;
  vi.advanceTimersByTime(STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(`${CLEAR}   (0:02)`);
  progress.stop();
});

it('shows nothing for a stage that starts after an interrupt cancelled it', () => {
  const tty = terminal();
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Claude Code is working');
  progress.cancel();
  tty.writes.length = 0;
  // A sandbox step still finishing calls back while the containers are removed.
  progress.stage('Collecting what the agent did');
  vi.advanceTimersByTime(10 * STATUS_TICK_MS);
  expect(tty.writes).toEqual([]);

  const lines: string[] = [];
  const plain = runProgress({ out: (line) => lines.push(line) });
  plain.cancel();
  plain.stage('Collecting what the agent did');
  vi.advanceTimersByTime(2 * HEARTBEAT_MS);
  expect(lines).toEqual([]);
});

it('prints a plain line as each stage starts and a heartbeat every 30 s without a terminal', () => {
  const lines: string[] = [];
  const progress = runProgress({ out: (line) => lines.push(line) });
  progress.stage('Setting up nextjs with Claude Code 2.1.335');
  vi.advanceTimersByTime(29_000);
  progress.stage('Claude Code is working');
  vi.advanceTimersByTime(2 * HEARTBEAT_MS + 5000);
  progress.stop();
  vi.advanceTimersByTime(5 * HEARTBEAT_MS);
  expect(lines).toEqual([
    '  Setting up nextjs with Claude Code 2.1.335…',
    '  Claude Code is working…',
    '  Claude Code is working (0:30)',
    '  Claude Code is working (1:00)',
  ]);
  const printed = lines.join('\n');
  expect(printed).not.toContain('\r');
  expect(printed).not.toContain('\u001b');
});

it("shows the agent's latest step after the time, then the early stop's countdown in its place, until the stage ends", () => {
  const tty = terminal(80);
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Running Claude Code');
  vi.advanceTimersByTime(41 * STATUS_TICK_MS);
  progress.step('$ npm install @sentry/nextjs');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (0:41)  $ npm install @sentry/nextjs`,
  );
  // A step is one line on the status line, with no control character the agent wrote.
  progress.step('agent Added Sentry.\nNext,\u001b[2J the config.');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (0:41)  agent Added Sentry. Next,[2J the config.`,
  );
  vi.advanceTimersByTime(24 * STATUS_TICK_MS);
  progress.pickSeen(60);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:05)  Pick seen, stopping in 1:00`,
  );
  // A later step or pick doesn't replace the countdown.
  progress.step('$ npm run build');
  progress.pickSeen(10);
  vi.advanceTimersByTime(5 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:10)  Pick seen, stopping in 0:55`,
  );
  vi.advanceTimersByTime(60 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (2:10)  Pick seen, stopping the agent`,
  );
  progress.stage('Collecting what the agent did');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Collecting what the agent did (0:00)`,
  );
  progress.stop();
});

it('cuts the step to the width first, then leaves it out, keeping the label and time', () => {
  const tty = terminal(48);
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Running Claude Code');
  progress.step('$ npm install @sentry/nextjs @sentry/profiling-node');
  const line = tty.writes.at(-1)!;
  expect(line).toBe(`${CLEAR}  Running Claude Code (0:00)  $ npm install @s…`);
  expect(line.length - CLEAR.length).toBe(47);
  // Wide characters count two columns each.
  progress.step('agent 好的，我来添加 Sentry 错误跟踪');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (0:00)  agent 好的，我来…`,
  );
  // Too narrow for a useful step: the line is the stage alone.
  tty.size.columns = 36;
  vi.advanceTimersByTime(STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(`${CLEAR}  Running Claude Code (0:01)`);
  progress.stop();
});

it('prints a line above the status line and draws the status line again below it', () => {
  const events: string[] = [];
  const progress = runProgress({
    out: (line) => events.push(`out: ${line}`),
    status: {
      write: (text) => void events.push(`status: ${text}`),
      columns: () => undefined,
    },
  });
  progress.stage('Running Codex');
  progress.line('    $ npm install @sentry/node');
  expect(events).toEqual([
    `status: ${CLEAR}  Running Codex (0:00)`,
    `status: ${CLEAR}`,
    'out:     $ npm install @sentry/node',
    `status: ${CLEAR}  Running Codex (0:00)`,
  ]);
  progress.cancel();
  events.length = 0;
  progress.line('    $ npm run build');
  expect(events).toEqual([]);
});

it('adds one line when the early stop sees a pick without a terminal, and none for a step', () => {
  const lines: string[] = [];
  const progress = runProgress({ out: (line) => lines.push(line) });
  progress.stage('Running Claude Code');
  progress.step('$ npm install @sentry/nextjs');
  vi.advanceTimersByTime(20_000);
  progress.pickSeen(60);
  progress.pickSeen(60);
  progress.line('    $ npm install @sentry/nextjs');
  vi.advanceTimersByTime(10_000);
  progress.stop();
  expect(lines).toEqual([
    '  Running Claude Code…',
    '  Pick seen, stopping in 1:00',
    '    $ npm install @sentry/nextjs',
    '  Running Claude Code (0:30)',
  ]);
});

it('cuts the step to 80 columns when the terminal has no width it reports', () => {
  const tty = terminal();
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Running Claude Code');
  progress.step(`$ node -e "${'x'.repeat(200)}"`);
  const line = tty.writes.at(-1)!.slice(CLEAR.length);
  expect(line).toHaveLength(79);
  expect(line.endsWith('x…')).toBe(true);
  progress.stop();
});
