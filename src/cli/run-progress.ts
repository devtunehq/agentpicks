/**
 * ABOUTME: What `agentpicks run` shows while a run is going: the stage it is in and how long that stage has taken.
 * On a terminal, one status line redrawn about once a second, cut to the terminal's current width (the label
 * shortens, the time stays) and cleared by `stop` before the run prints anything else; anywhere else (CI logs,
 * pipes), a plain line as each stage starts and a heartbeat line every 30 s, with no carriage returns or escape
 * codes. Once cancelled (an interrupt), a stage that starts late shows nothing.
 */

/** How often the terminal's status line is redrawn. */
/** The stage a run is in while its sandbox starts, which an agent image build interrupts. */
export const STARTING_SANDBOX = 'Starting the sandbox';

export const STATUS_TICK_MS = 1000;
/** How often a stage that is still going prints its time when output isn't a terminal. */
export const HEARTBEAT_MS = 30_000;

/** Carriage return, then erase the whole line. */
const CLEAR_LINE = '\r\x1b[2K';

/** Standard output when it is a terminal: written without a newline, at the width it has now. */
export interface StatusLine {
  write(text: string): void;
  columns(): number | undefined;
}

export interface RunProgress {
  /** Starts a stage named by `label` ("Running Codex"), ending the one before. */
  stage(label: string): void;
  /** Ends the current stage and clears the status line. Safe to call again. */
  stop(): void;
  /** Stops for good: a stage started after this shows nothing. */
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
  let timer: ReturnType<typeof setInterval> | undefined;
  let shown = false;
  let cancelled = false;
  const time = () => elapsed(Date.now() - since);
  const draw = () => {
    if (!status || label === null) return;
    const suffix = ` (${time()})`;
    const columns = status.columns();
    // One column short of the width, so the cursor never wraps to a line `\r` can't clear.
    const room = columns ? columns - 1 - 2 - suffix.length : label.length;
    const shortened =
      label.length <= room
        ? label
        : room > 1
          ? `${label.slice(0, room - 1)}…`
          : '';
    status.write(`${CLEAR_LINE}  ${shortened}${suffix}`);
    shown = true;
  };
  const stop = () => {
    clearInterval(timer);
    timer = undefined;
    label = null;
    if (status && shown) status.write(CLEAR_LINE);
    shown = false;
  };
  return {
    stage(next) {
      stop();
      if (cancelled) return;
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
