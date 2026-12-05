/**
 * ABOUTME: The arrow-key menu `agentpicks init` asks a list question with on a terminal: Up and Down move,
 * Space selects where several can be chosen, Enter chooses, and Ctrl-C or Ctrl-D restores the terminal and exits 130.
 * `menuKey` and `menuLines` hold its behaviour and drawing; `terminalMenu` drives them in raw mode, and is
 * unset where the terminal can't take or refuses raw mode, or in CI, so init asks every question typed there.
 */
import { emitKeypressEvents } from 'node:readline';

import { inCi, refusesRawMode } from './terminal-text';

/** A list question as the menu shows it. */
export interface MenuQuestion {
  title: string;
  items: string[];
  /** Whether Space selects several items; else Enter chooses the one under the cursor. */
  multiple: boolean;
  /** The items chosen at the start, the default: the cursor starts on the first. */
  chosen: number[];
  /** Items chosen only alone, such as all: selecting one clears the rest, and selecting another clears it. */
  alone: number[];
}

/** Asks one question and resolves to the indexes of the items chosen, in list order. */
export type Menu = (question: MenuQuestion) => Promise<number[]>;

export interface MenuState {
  cursor: number;
  selected: Set<number>;
  /** The first item shown when the list is taller than the terminal. */
  top: number;
  /** The items chosen, once Enter ends the menu. */
  done: number[] | null;
}

export function menuStart(question: MenuQuestion): MenuState {
  return {
    cursor: question.chosen[0] ?? 0,
    selected: new Set(question.multiple ? question.chosen : []),
    top: 0,
    done: null,
  };
}

/** The keys the menu reads, as `readline` names them. */
export type MenuKey = 'up' | 'down' | 'space' | 'return';

/** The menu after `key`. Enter with nothing selected chooses the item under the cursor. */
export function menuKey(
  question: MenuQuestion,
  state: MenuState,
  key: MenuKey,
): MenuState {
  const count = question.items.length;
  if (key === 'up')
    return { ...state, cursor: (state.cursor - 1 + count) % count };
  if (key === 'down') return { ...state, cursor: (state.cursor + 1) % count };
  if (key === 'space') {
    if (!question.multiple) return state;
    const selected = new Set(state.selected);
    if (selected.has(state.cursor)) selected.delete(state.cursor);
    else {
      const alone = question.alone.includes(state.cursor);
      for (const item of [...selected])
        if (alone || question.alone.includes(item)) selected.delete(item);
      selected.add(state.cursor);
    }
    return { ...state, selected };
  }
  const chosen = [...state.selected].sort((a, b) => a - b);
  return { ...state, done: chosen.length > 0 ? chosen : [state.cursor] };
}

/**
 * The menu as lines to draw: the title with its keys, then the items that fit `rows`, the cursor's marked `>`. Each
 * line is cut to `columns` less one, so none wraps and the menu can be drawn over itself.
 */
export function menuLines(
  question: MenuQuestion,
  state: MenuState,
  columns: number,
  rows: number,
): { lines: string[]; top: number } {
  const keys = question.multiple
    ? 'Up and Down to move, Space to select, Enter to confirm'
    : 'Up and Down to move, Enter to choose';
  const shown = Math.min(question.items.length, Math.max(3, rows - 2));
  const top = Math.min(
    Math.max(state.top, state.cursor - shown + 1),
    state.cursor,
  );
  const items = question.items.slice(top, top + shown).map((item, i) => {
    const index = top + i;
    const box = question.multiple
      ? state.selected.has(index)
        ? '[x] '
        : '[ ] '
      : '';
    return `${index === state.cursor ? '>' : ' '} ${box}${item}`;
  });
  const fit = (line: string) =>
    line.length < columns
      ? line
      : `${line.slice(0, Math.max(columns - 2, 0))}…`;
  return { lines: [`${question.title} (${keys})`, ...items].map(fit), top };
}

interface MenuInput extends NodeJS.EventEmitter {
  isTTY?: boolean;
  setRawMode?: (mode: boolean) => unknown;
  resume(): unknown;
  pause(): unknown;
}

interface MenuOutput {
  isTTY?: boolean;
  columns?: number;
  rows?: number;
  write(text: string): unknown;
}

/**
 * The menu on a terminal, or undefined where it can't run: input or output isn't a terminal, the input has no raw
 * mode or refuses it (`refusesRawMode`, tried here, before the first question), TERM is dumb, or in CI.
 * After a choice it leaves one line, the title and the items chosen. Every way out (Enter, Ctrl-C, Ctrl-D, the input
 * ending, SIGTERM, an error while drawing) goes through one cleanup that removes the listeners, shows the cursor,
 * leaves raw mode and pauses the input; `exit` then ends the process for a cancel: 130, or 143 on SIGTERM.
 */
export function terminalMenu(
  input: MenuInput,
  output: MenuOutput,
  env: Record<string, string | undefined>,
  exit: (code: number) => void = (code) => process.exit(code),
): Menu | undefined {
  if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== 'function')
    return undefined;
  if (env.TERM === 'dumb' || inCi(env) || refusesRawMode(input))
    return undefined;
  const setRawMode = input.setRawMode.bind(input);
  return (question) =>
    new Promise((resolve, reject) => {
      setRawMode(true);
      let state = menuStart(question);
      let drawn = 0;
      let open = true;
      const draw = (lines: string[]) => {
        output.write(
          `${drawn > 0 ? `\x1b[${drawn}A\r` : ''}\x1b[J${lines.map((line) => `${line}\n`).join('')}`,
        );
        drawn = lines.length;
      };
      const redraw = () => {
        const { lines, top } = menuLines(
          question,
          state,
          output.columns ?? 80,
          output.rows ?? 24,
        );
        state = { ...state, top };
        draw(lines);
      };
      // Draws `lines` in the menu's place, then restores the terminal whether or not the drawing throws.
      const close = (lines: string[]) => {
        if (!open) return;
        open = false;
        input.off('keypress', onKey);
        input.off('end', onEnd);
        input.off('close', onEnd);
        process.off('SIGTERM', onTerm);
        try {
          draw(lines);
        } finally {
          try {
            output.write('\x1b[?25h');
          } finally {
            try {
              setRawMode(false);
            } finally {
              input.pause();
            }
          }
        }
      };
      // Runs a step of the menu; a throw closes it and rejects with the error.
      const step = (work: () => void) => {
        try {
          work();
        } catch (error) {
          try {
            close([]);
          } finally {
            reject(error);
          }
        }
      };
      const cancel = (code: number) =>
        step(() => {
          close([]);
          exit(code);
        });
      const onEnd = () => cancel(130);
      const onTerm = () => cancel(143);
      const onKey = (_text: string, key?: { name?: string; ctrl?: boolean }) =>
        step(() => {
          if (key?.ctrl && (key.name === 'c' || key.name === 'd'))
            return cancel(130);
          const name = key?.name === 'enter' ? 'return' : key?.name;
          if (
            name !== 'up' &&
            name !== 'down' &&
            name !== 'space' &&
            name !== 'return'
          )
            return;
          state = menuKey(question, state, name);
          if (!state.done) return redraw();
          const done = state.done;
          close([
            `${question.title}: ${done.map((i) => question.items[i]).join(', ')}`,
          ]);
          resolve(done);
        });
      step(() => {
        emitKeypressEvents(input as NodeJS.ReadableStream);
        input.on('keypress', onKey);
        input.once('end', onEnd);
        input.once('close', onEnd);
        process.once('SIGTERM', onTerm);
        input.resume();
        output.write('\x1b[?25l');
        redraw();
      });
    });
}
