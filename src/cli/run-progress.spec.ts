/**
 * ABOUTME: The run status line on a fake terminal: redrawn each second with the stage's time, the agent's latest
 * step and the early stop's countdown, cleared on stop, cut to the terminal's current width (the step first, then
 * the label) while the time stays, lines printed above it, and silent for a stage that starts after an interrupt;
 * without a terminal, a plain line per stage, a heartbeat every 30 s and one line for a pick seen, with no carriage
 * return or escape code.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { runProgress, STATUS_TICK_MS } from './run-progress';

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

it("shows the agent's latest step after the time, then after the early stop's countdown, until the stage ends", () => {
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
  progress.pickSeen(60, 'Sentry');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:05)  Pick seen: Sentry, stopping in 1:00  agent Added…`,
  );
  // A later step shows after the countdown, in the room it has; a later pick doesn't replace it.
  progress.step('$ npm run build');
  progress.pickSeen(10);
  vi.advanceTimersByTime(5 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:10)  Pick seen: Sentry, stopping in 0:55  $ npm run b…`,
  );
  tty.size.columns = 100;
  vi.advanceTimersByTime(STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:11)  Pick seen: Sentry, stopping in 0:54  $ npm run build`,
  );
  // Without room for a step, the countdown alone.
  tty.size.columns = 70;
  vi.advanceTimersByTime(STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:12)  Pick seen: Sentry, stopping in 0:53`,
  );
  tty.size.columns = 80;
  vi.advanceTimersByTime(58 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (2:10)  Pick seen: Sentry, stopping the agent`,
  );
  progress.stage('Collecting what the agent did');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Collecting what the agent did (0:00)`,
  );
  progress.stop();

  // Off a terminal, a pick whose tool isn't known names none.
  const lines: string[] = [];
  const plain = runProgress({ out: (line) => lines.push(line) });
  plain.stage('Running Codex');
  plain.pickSeen(59, null);
  plain.stop();
  expect(lines.at(-1)).toContain('Pick seen,');
});

it('counts the grace down one second for each second the stage time counts up, whenever the pick is seen', () => {
  const tty = terminal(80);
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Running Claude Code');
  // Just after a redraw, so the grace ends between two of them.
  vi.advanceTimersByTime(4 * STATUS_TICK_MS + 1);
  progress.pickSeen(60, 'Sentry');
  const shown = [tty.writes.at(-1)];
  for (let tick = 0; tick < 3; tick++) {
    vi.advanceTimersByTime(STATUS_TICK_MS);
    shown.push(tty.writes.at(-1));
  }
  progress.stop();
  expect(shown).toEqual(
    [
      '0:04  Pick seen: Sentry, stopping in 1:00',
      '0:05  Pick seen: Sentry, stopping in 0:59',
      '0:06  Pick seen: Sentry, stopping in 0:58',
      '0:07  Pick seen: Sentry, stopping in 0:57',
    ].map(
      (end) => `${CLEAR}  Running Claude Code (${end.replace('  ', ')  ')}`,
    ),
  );
});

it('never counts a fractional grace down to 0:00, on a terminal or off one', () => {
  const tty = terminal(80);
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Running Claude Code');
  progress.pickSeen(59.75, 'Sentry');
  vi.advanceTimersByTime(61 * STATUS_TICK_MS);
  progress.stop();
  expect(tty.writes.filter((write) => write.includes('0:00)  Pick'))).toEqual([
    `${CLEAR}  Running Claude Code (0:00)  Pick seen: Sentry, stopping in 1:00`,
  ]);
  expect(
    tty.writes.filter((write) => write.endsWith('stopping in 0:00')),
  ).toEqual([]);
  expect(tty.writes).toContain(
    `${CLEAR}  Running Claude Code (0:59)  Pick seen: Sentry, stopping in 0:01`,
  );
  expect(tty.writes).toContain(
    `${CLEAR}  Running Claude Code (1:00)  Pick seen: Sentry, stopping the agent`,
  );

  const lines: string[] = [];
  const plain = runProgress({ out: (line) => lines.push(line) });
  plain.stage('Running Codex');
  plain.pickSeen(0.5, null);
  plain.stop();
  expect(lines.at(-1)).toBe('  Pick seen, stopping in 0:01');
});

it('writes a redraw only when the line it shows changes', () => {
  const tty = terminal(40);
  const progress = runProgress({ out: () => {}, status: tty.status });
  progress.stage('Running Claude Code');
  // No room for a step at 40 columns, so steps in the same second show the same line.
  progress.step('$ npm install @sentry/node');
  progress.step('$ npm ls @sentry/node');
  progress.step('agent Added Sentry.');
  progress.stop();
  expect(tty.writes).toEqual([`${CLEAR}  Running Claude Code (0:00)`, CLEAR]);
});
