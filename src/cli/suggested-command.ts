/**
 * ABOUTME: For CLI tests: the `agentpicks` command a printed line suggests, as the words a shell would pass, so a test
 * runs the command a hint gives instead of matching the hint's text.
 */
import { expect } from 'vitest';

/** Flags that take a value, which follows them as the next word. */
const VALUED = new Set(['--only', '--setup']);

/**
 * The words of the `agentpicks <command> <setup> [--flag…]` that `text` suggests: the command, the setup unquoted as a
 * shell would, and the flags after it, with the value of each that takes one.
 */
export function suggestedCommand(text: string, command = 'push'): string[] {
  const start = `agentpicks ${command} `;
  const at = text.indexOf(start);
  expect(at, text).toBeGreaterThanOrEqual(0);
  let rest = text.slice(at + start.length);
  const quoted = /^'((?:[^']|'\\'')*)'/.exec(rest);
  const word = quoted ?? /^[^\s,]+/.exec(rest)!;
  const words = [
    command,
    quoted ? quoted[1]!.replaceAll(`'\\''`, "'") : word[0],
  ];
  rest = rest.slice(word[0].length);
  for (
    let flag = /^ (--[\w-]+)/.exec(rest);
    flag;
    flag = /^ (--[\w-]+)/.exec(rest)
  ) {
    words.push(flag[1]!);
    rest = rest.slice(flag[0].length);
    const value = VALUED.has(flag[1]!) ? /^ ([\w-]+)/.exec(rest) : null;
    if (value) {
      words.push(value[1]!);
      rest = rest.slice(value[0].length);
    }
  }
  return words;
}
