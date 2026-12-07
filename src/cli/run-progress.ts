/**
 * ABOUTME: What `agentpicks run` shows while a run is going: the stage it is in, how long that stage has taken and,
 * while the agent works, its latest step or the early stop's countdown once it has seen a pick, naming the tool where
 * it is known. On a terminal, one status line redrawn about once a second, cut to the terminal's current width (the
 * step goes first, then the label shortens, the time stays) and cleared by `stop` before the run prints anything
 * else; lines printed meanwhile (`line`) go above it. Anywhere else (CI logs, pipes), a plain line as each stage
 * starts, a heartbeat line every 30 s and one line when the early stop sees a pick, with no carriage returns or escape
 * codes. Once cancelled (an interrupt), a stage that starts late shows nothing.
 */
import { oneLine } from './results';

/** The stage a run is in while its sandbox starts, after any agent image build. */
export const STARTING_SANDBOX = 'Starting the sandbox';

/**
 * A stage that names the run's agent: its `label`, and `row`, the shorter one a run's row shows when several run at
 * once, since the row already names the agent and the stack.
 */
export interface NamedStage {
  label: string;
  row: string;
}

/** The stages that name a run's agent, `agent` its name and `version` its sandbox version. */
export const agentStages = {
  installing: (agent: string, version: string): NamedStage => ({
    label: `Installing ${agent} ${version} into a cached image (once per version)`,
    row: `Installing ${version} into a cached image`,
  }),
  waiting: (agent: string): NamedStage => ({
    label: `Waiting for ${agent}'s image`,
    row: 'Waiting for the image',
  }),
  settingUp: (target: string, agent: string, version: string): NamedStage => ({
    label: `Setting up ${target} with ${agent} ${version}`,
    row: 'Setting up',
  }),
  running: (agent: string): NamedStage => ({
    label: `Running ${agent}`,
    row: 'Running',
  }),
};

/** How often the terminal's status line is redrawn. */
export const STATUS_TICK_MS = 1000;
/** How often a stage that is still going prints its time when output isn't a terminal. */
export const HEARTBEAT_MS = 30_000;

/** Carriage return, then erase the whole line. */
const CLEAR_LINE = '\r\x1b[2K';
/** The fewest columns a step is shown in; with less room the status line leaves it out. */
const MIN_STEP_COLUMNS = 12;
/** The width a step is cut to when the terminal's is unknown, since a line that wraps can't be cleared. */
const ASSUMED_COLUMNS = 80;

/** Standard output when it is a terminal: written without a newline, at the width it has now. */
export interface StatusLine {
  write(text: string): void;
  columns(): number | undefined;
}

export interface RunProgress {
  /**
   * Starts a stage named by `label` ("Running Codex"), ending the one before; a `NamedStage` shows its `label`. A
   * `streamed` stage, whose progress is Docker's own output on stderr, prints its label as a line, as a stage does off
   * a terminal, and shows nothing more.
   */
  stage(label: string | NamedStage, options?: { streamed?: boolean }): void;
  /** The agent's latest step, shown after the stage's time on a terminal until the stage ends; elsewhere, nothing. */
  step(text: string): void;
  /**
   * The early stop saw a pick of `tool` (null when not known) and stops the agent `graceLeftSec` from now: on a
   * terminal, a countdown in place of the step; elsewhere, one line. Only the first call in a stage shows.
   */
  pickSeen(graceLeftSec: number, tool?: string | null): void;
  /** Prints `text` as a line of its own, above the status line on a terminal. */
  line(text: string): void;
  /** Ends the current stage and clears the status line. Safe to call again. */
  stop(): void;
  /** Stops for good: a stage started, or a line printed, after this shows nothing. */
  cancel(): void;
}

/** Progress for one invocation of `run`: on `status` when standard output is a terminal, else as lines on `out`. */
export function runProgress({
  out,
  status,
}: {
  out: (line: string) => void;
  status?: StatusLine;
}): RunProgress {
  let label: string | null = null;
  let since = 0;
  let step = '';
  let pickAt: { at: number; graceSec: number; seen: string } | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let shown = false;
  let cancelled = false;
  const time = () => elapsed(Date.now() - since);
  const detail = () => {
    if (!pickAt) return step;
    const left = pickAt.at + pickAt.graceSec * 1000 - Date.now();
    // Rounded up, so the countdown reads 0:00 only once the grace is over.
    return left > 0
      ? `${pickAt.seen}, stopping in ${elapsed(Math.ceil(left / 1000) * 1000)}`
      : `${pickAt.seen}, stopping the agent`;
  };
  const draw = () => {
    if (!status || label === null) return;
    const suffix = ` (${time()})`;
    const columns = status.columns();
    // One column short of the width, so the cursor never wraps to a line `\r` can't clear.
    const width = columns ? columns - 1 : undefined;
    const room = width ? width - 2 - suffix.length : label.length;
    const shortened =
      label.length <= room
        ? label
        : room > 1
          ? `${label.slice(0, room - 1)}…`
          : '';
    let text = `  ${shortened}${suffix}`;
    const extra = detail();
    const left = (width ?? ASSUMED_COLUMNS - 1) - text.length - 2;
    if (extra && shortened === label && left >= MIN_STEP_COLUMNS)
      text += `  ${clip(extra, left)}`;
    status.write(`${CLEAR_LINE}${text}`);
    shown = true;
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    label = null;
    step = '';
    pickAt = null;
    if (status && shown) status.write(CLEAR_LINE);
    shown = false;
  };
  return {
    stage(named, { streamed = false } = {}) {
      stop();
      if (cancelled) return;
      const next = typeof named === 'string' ? named : named.label;
      if (streamed) {
        out(`  ${next}…`);
        return;
      }
      label = next;
      since = Date.now();
      if (status) {
        draw();
        timer = setInterval(draw, STATUS_TICK_MS);
      } else {
        out(`  ${next}…`);
        timer = setInterval(() => out(`  ${next} (${time()})`), HEARTBEAT_MS);
      }
      // A stage left running never keeps the process alive.
      timer.unref?.();
    },
    step(text) {
      if (label === null) return;
      // Agent text: one line, with no control that could move the cursor, since status writes skip `printable`.
      step = oneLine(text);
      draw();
    },
    pickSeen(graceLeftSec, tool) {
      if (label === null || pickAt) return;
      pickAt = {
        at: Date.now(),
        graceSec: graceLeftSec,
        seen: tool ? `Pick seen: ${tool}` : 'Pick seen',
      };
      if (status) draw();
      else out(`  ${detail()}`);
    },
    line(text) {
      if (cancelled) return;
      if (status && shown) status.write(CLEAR_LINE);
      out(text);
      draw();
    },
    stop,
    cancel() {
      cancelled = true;
      stop();
    },
  };
}

/** A duration as minutes and seconds: 0:04, 2:10, 61:05. */
function elapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * `text` in at most `columns` terminal columns, cut with an ellipsis. Counts each character from U+1100 on as two
 * columns, so a wide character (CJK, emoji) never pushes the line past the width; narrower ones only cut it early.
 */
export function clip(text: string, columns: number): string {
  const width = (c: string) => ((c.codePointAt(0) ?? 0) >= 0x1100 ? 2 : 1);
  const chars = Array.from(text);
  if (chars.reduce((sum, c) => sum + width(c), 0) <= columns) return text;
  let used = 1;
  let kept = '';
  for (const c of chars) {
    if (used + width(c) > columns) break;
    used += width(c);
    kept += c;
  }
  return `${kept}…`;
}
