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
    .filter((c) => shown(c.codePointAt(0) ?? 0))
    .join('');
}

/** Whether `printable` keeps a code point: tab, newline, and anything but a control or a format character. */
function shown(code: number): boolean {
  return (
    code === 9 ||
    code === 10 ||
    (code >= 0x20 && code < 0x7f) ||
    (code > 0x9f && !isFormatControl(code))
  );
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
 * `value` as the JSON a command prints (`--json`, `schema`). Each code point `printable` would remove is written as a
 * `\u` escape, so the line passes through `printable` unchanged and the JSON parses back to the same value; outside its
 * strings JSON is ASCII, tabs and newlines, so only string contents change. U+2028 and U+2029 are escaped too:
 * `inertWorkflowCommands` reads them as line breaks and would split a `::` after one. Under GitHub Actions
 * (`GITHUB_ACTIONS=true` in `env`) each `##[`, which JSON holds only inside a string, has its second `#` escaped as
 * `\u0023`: the log can't read a workflow command, the JSON parses back to the same value, and `inertWorkflowCommands`
 * then finds nothing to change, since no JSON line starts with `::` either. `value` is whatever the command prints, so
 * any JSON value.
 */
export function jsonText(
  value: unknown,
  env: Record<string, string | undefined>,
): string {
  const text = Array.from(JSON.stringify(value, null, 2), (c) => {
    const code = c.codePointAt(0) ?? 0;
    return shown(code) && code !== 0x2028 && code !== 0x2029
      ? c
      : `\\u${code.toString(16).padStart(4, '0')}`;
  }).join('');
  return env.GITHUB_ACTIONS === 'true'
    ? text.replaceAll('##[', '#\\u0023[')
    : text;
}

/**
 * `text` in lines of at most `width` characters, broken between words; a longer word gets a line of its own, and so
 * does each of `keep` in the text that no line holds whole otherwise, such as a command to copy. Spaces are the only
 * breaks, so a line of padded columns no wider than `width` comes back as it is.
 */
export function wrap(text: string, width: number, keep: string[] = []) {
  if (text.length <= width) return [text];
  let held = text;
  for (const each of keep)
    held = held.replaceAll(each, each.replaceAll(' ', KEPT_SPACE));
  const lines: string[] = [];
  let current = '';
  for (const word of held.split(' ')) {
    if (current && current.length + 1 + word.length > width) {
      lines.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  return [...lines, current].map((line) => line.replaceAll(KEPT_SPACE, ' '));
}

/** The space inside a `keep` of `wrap` while the text is broken into lines: NUL, which `printable` removes from any line. */
const KEPT_SPACE = '\u0000';
