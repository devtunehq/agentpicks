/**
 * ABOUTME: Which characters untrusted text may not put on the host's terminal (`printable`): C0 and C1 controls, and
 * the bidirectional controls and zero-width formatting characters that can reorder or hide what a line shows. Also
 * the workflow commands GitHub Actions reads from a job's log, which untrusted text may not issue there, and the JSON
 * commands print, which keeps its values exact there. And where the CLI asks: whether it runs in CI, and whether the
 * terminal refuses raw mode.
 */

/** Whether a code point is a bidirectional control or a zero-width formatting character. */
export function isFormatControl(code: number): boolean {
  return (
    code === 0x061c ||
    (code >= 0x200b && code <= 0x200f) ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2060 && code <= 0x2069) ||
    code === 0xfeff
  );
}

/**
 * The line without terminal controls (escape sequences, carriage returns, C1 codes), keeping tabs
 * and newlines. Container output reaches the CLI's lines, so nothing it prints may drive the
 * host's terminal or clipboard.
 */
export function printable(line: string): string {
  return Array.from(line)
    .filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      return (
        code === 9 ||
        code === 10 ||
        (code >= 0x20 && code < 0x7f) ||
        (code > 0x9f && !isFormatControl(code))
      );
    })
    .join('');
}

/**
 * `text` with nothing GitHub Actions reads as a workflow command: in each line, `::` after any leading whitespace and
 * `##[` anywhere get a space between their characters. Applied to text already made printable, so no control
 * character removed later can join a marker back together; agentpicks prints no workflow command of its own.
 */
export function inertWorkflowCommands(text: string): string {
  return text.replace(/^([^\S\n]*):(?=:)/gm, '$1: ').replaceAll('##[', '# #[');
}

/** Whether the CLI runs in CI: GitHub Actions, or CI set, as most CI services set it. Nothing animates or asks there. */
export function inCi(env: Record<string, string | undefined>): boolean {
  return env.GITHUB_ACTIONS === 'true' || Boolean(env.CI);
}

const rawModeRefusals = new WeakMap<object, boolean>();

/**
 * Whether `input`, a terminal, throws when raw mode is turned on, tried once per input by turning it on and off. Input
 * without raw mode, such as a pipe, doesn't refuse it. The menu and the typed prompts both ask before the first
 * question, so the terminal is tried once, and only by a command that asks.
 */
export function refusesRawMode(input: {
  setRawMode?: (mode: boolean) => unknown;
}): boolean {
  const known = rawModeRefusals.get(input);
  if (known !== undefined) return known;
  let refused = false;
  if (typeof input.setRawMode === 'function')
    try {
      input.setRawMode(true);
      input.setRawMode(false);
    } catch {
      refused = true;
    }
  rawModeRefusals.set(input, refused);
  return refused;
}

/**
 * `value` as the JSON a command prints (`--json`, `schema`). Under GitHub Actions (`GITHUB_ACTIONS=true` in `env`) each
 * `##[`, which JSON holds only inside a string, has its second `#` escaped as `\u0023`: the log can't read a workflow
 * command, the JSON parses back to the same value, and `inertWorkflowCommands` then finds nothing to change, since no
 * JSON line starts with `::` either. `value` is whatever the command prints, so any JSON value.
 */
export function jsonText(
  value: unknown,
  env: Record<string, string | undefined>,
): string {
  const text = JSON.stringify(value, null, 2);
  return env.GITHUB_ACTIONS === 'true'
    ? text.replaceAll('##[', '#\\u0023[')
    : text;
}
