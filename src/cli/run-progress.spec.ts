/**
 * ABOUTME: The run status line on a fake terminal: redrawn each second with the stage's time, cleared on stop, its
 * label shortened to the terminal's current width while the time stays, and silent for a stage that starts after
 * an interrupt; without a terminal, a plain line per stage and a heartbeat every 30 s, with no carriage return or
 * escape code.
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
