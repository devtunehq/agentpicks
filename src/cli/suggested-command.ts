/**
 * ABOUTME: For CLI tests: the `agentpicks` commands a printed line suggests, as the words a shell would pass, so a test
 * runs the command a hint gives instead of matching the hint's text, and whether a line names a run by its short id
 * rather than its bundle's path.
 */
import { basename } from 'node:path';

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

/** Every `agentpicks <command> …` that `text` suggests, in order, each as suggestedCommand reads it. */
export function suggestedCommands(text: string, command = 'push'): string[][] {
  const start = `agentpicks ${command} `;
  const commands: string[][] = [];
  for (let at = text.indexOf(start); at >= 0; at = text.indexOf(start, at + 1))
    commands.push(suggestedCommand(text.slice(at), command));
  return commands;
}

/**
 * Asserts `line` names the run of the bundle in `dir` by the first 8 characters of `runId` (the directory's name unless
 * given), and the bundle's path only inside an `agentpicks upload` command it suggests.
 */
export function expectNamesRun(
  line: string | undefined,
  dir: string,
  runId = basename(dir),
) {
  expect(line).toContain(runId.slice(0, 8));
  expect(line!.replaceAll(`upload ${dir}`, '')).not.toContain(dir);
}
