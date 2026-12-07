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
  progress.pickSeen(60, 'Sentry');
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:05)  Pick seen: Sentry, stopping in 1:00`,
  );
  // A later step or pick doesn't replace the countdown.
  progress.step('$ npm run build');
  progress.pickSeen(10);
  vi.advanceTimersByTime(5 * STATUS_TICK_MS);
  expect(tty.writes.at(-1)).toBe(
    `${CLEAR}  Running Claude Code (1:10)  Pick seen: Sentry, stopping in 0:55`,
  );
  vi.advanceTimersByTime(60 * STATUS_TICK_MS);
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
