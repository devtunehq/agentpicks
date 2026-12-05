/**
 * ABOUTME: `agentpicks init`'s arrow-key menu: moving, selecting and choosing, a list taller or wider than the
 * terminal, the raw-mode driver's Enter and Ctrl-C, where it doesn't run, init's questions asked through it, init
 * typed from the start on a terminal that refuses raw mode, and numbered lists kept within 80 columns where answers
 * are typed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import {
  menuKey,
  menuLines,
  menuStart,
  terminalMenu,
  type MenuKey,
  type MenuQuestion,
} from './init-menu';
import { initFixture, MACHINE } from './init-test-fixture';
import { numberedLines } from './init-wizard';
import { main } from './main';
import { askLine } from './run-command';

const question = (over: Partial<MenuQuestion> = {}): MenuQuestion => ({
  title: 'Competitors',
  items: ['all', 'rollbar', 'bugsnag', 'honeybadger'],
  multiple: true,
  chosen: [0],
  alone: [0],
  ...over,
});

/** The items chosen after `keys`, from the question's start. */
function press(q: MenuQuestion, keys: MenuKey[]) {
  let state = menuStart(q);
  for (const key of keys) state = menuKey(q, state, key);
  return state;
}

describe('menu', () => {
  it('moves with Up and Down, wrapping at either end, and chooses the item under the cursor', () => {
    const single = question({ multiple: false, chosen: [2], alone: [] });
    expect(press(single, ['return']).done).toEqual([2]);
    expect(press(single, ['down', 'down', 'return']).done).toEqual([0]);
    expect(press(single, ['up', 'up', 'up', 'return']).done).toEqual([3]);
    expect(press(single, ['space', 'return']).done).toEqual([2]);
  });

  it('selects several with Space, an alone item clearing the rest and another clearing it', () => {
    const q = question();
    expect(press(q, ['return']).done).toEqual([0]);
    expect(press(q, ['down', 'space', 'down', 'space', 'return']).done).toEqual(
      [1, 2],
    );
    expect(press(q, ['down', 'space', 'up', 'space', 'return']).done).toEqual([
      0,
    ]);
    // Nothing selected: Enter takes the item under the cursor.
    expect(press(q, ['space', 'down', 'return']).done).toEqual([1]);
  });

  it('draws the title with its keys and the cursor, cutting lines to the terminal and scrolling a long list', () => {
    const q = question();
    expect(menuLines(q, menuStart(q), 80, 24).lines).toEqual([
      'Competitors (Up and Down to move, Space to select, Enter to confirm)',
      '> [x] all',
      '  [ ] rollbar',
      '  [ ] bugsnag',
      '  [ ] honeybadger',
    ]);
    const narrow = menuLines(q, menuStart(q), 20, 24).lines;
    expect(narrow[0]).toBe('Competitors (Up an…');
    expect(narrow.every((line) => line.length < 20)).toBe(true);

    const tall = question({ items: CATEGORY_TOOLS['error-tracking']! });
    const end = press(tall, ['up']);
    const { lines, top } = menuLines(tall, end, 80, 6);
    expect(lines).toHaveLength(5);
    expect(lines.at(-1)).toMatch(/^> \[ \] /);
    expect(top).toBe(tall.items.length - 4);
  });
});

/** A terminal for the driver: keys written to `input`, and what it drew and set. */
function terminal() {
  const input = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode: vi.fn(),
  });
  const written: string[] = [];
  const output = {
    isTTY: true,
    columns: 80,
    rows: 24,
    write: (text: string) => written.push(text),
  };
  return { input, output, written };
}

describe('terminalMenu', () => {
  it('chooses with the arrow keys and Enter, then leaves the answer on one line and the terminal as it was', async () => {
    const { input, output, written } = terminal();
    const menu = terminalMenu(input, output, {})!;
    const answer = menu(question({ multiple: false, alone: [] }));
    input.write('\x1b[B');
    input.write('\x1b[B');
    input.write('\r');
    expect(await answer).toEqual([2]);
    // Tried once when the menu is made, then on and off for the question.
    expect(input.setRawMode.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ]);
    expect(written[0]).toBe('\x1b[?25l');
    // The menu cleared, and the answer drawn in its place.
    expect(written.at(-2)!.endsWith('\x1b[JCompetitors: bugsnag\n')).toBe(true);
    expect(written.at(-1)).toBe('\x1b[?25h');
  });

  it('restores the terminal and exits 130 on Ctrl-C', async () => {
    const { input, output, written } = terminal();
    const exit = vi.fn();
    const menu = terminalMenu(input, output, {}, exit)!;
    void menu(question());
    input.write('\x03');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    // Tried once when the menu is made, then on and off for the question.
    expect(input.setRawMode.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ]);
    expect(written.at(-1)).toBe('\x1b[?25h');
  });

  /** The terminal after the menu closed: raw mode off, the cursor shown, no listener left, input paused. */
  function expectRestored(
    input: ReturnType<typeof terminal>['input'],
    written: string[],
  ) {
    // Tried once when the menu is made, then on and off for the question.
    expect(input.setRawMode.mock.calls).toEqual([
      [true],
      [false],
      [true],
      [false],
    ]);
    expect(written.at(-1)).toBe('\x1b[?25h');
    expect(input.listenerCount('keypress')).toBe(0);
    expect(input.listenerCount('end')).toBe(0);
    expect(process.listenerCount('SIGTERM')).toBe(terms);
    expect(input.isPaused()).toBe(true);
  }
  let terms = 0;
  beforeEach(() => {
    terms = process.listenerCount('SIGTERM');
  });

  it('cancels on Ctrl-D as on Ctrl-C, exiting 130', async () => {
    const { input, output, written } = terminal();
    const exit = vi.fn();
    void terminalMenu(input, output, {}, exit)!(question());
    input.write('\x04');
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    expectRestored(input, written);
  });

  it('cancels when the input ends, exiting 130', async () => {
    const { input, output, written } = terminal();
    const exit = vi.fn();
    void terminalMenu(input, output, {}, exit)!(question());
    input.end();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(130));
    expectRestored(input, written);
  });

  it('restores the terminal on SIGTERM, exiting 143', async () => {
    const { input, output, written } = terminal();
    const exit = vi.fn();
    void terminalMenu(input, output, {}, exit)!(question());
    process.emit('SIGTERM');
    expect(exit).toHaveBeenCalledWith(143);
    expectRestored(input, written);
  });

  it('restores the terminal and rejects when drawing throws', async () => {
    const { input, written } = terminal();
    let draws = 0;
    const output = {
      isTTY: true,
      columns: 80,
      rows: 24,
      write: (text: string) => {
        written.push(text);
        // The second draw, after the cursor is hidden and the menu drawn once, fails.
        if (text.includes('Competitors') && ++draws === 2)
          throw new Error('EIO');
      },
    };
    const answer = terminalMenu(input, output, {})!(question());
    input.write('\x1b[B');
    await expect(answer).rejects.toThrow('EIO');
    expectRestored(input, written);
  });

  it("isn't there where the terminal refuses raw mode, which it tries once", () => {
    const { input, output } = terminal();
    input.setRawMode.mockImplementation(() => {
      throw new Error('EINVAL');
    });
    expect(terminalMenu(input, output, {})).toBe(undefined);
    expect(terminalMenu(input, output, {})).toBe(undefined);
    expect(input.setRawMode.mock.calls).toEqual([[true]]);
  });

  it("isn't there off a terminal, without raw mode, on a dumb terminal, or in CI", () => {
    const { input, output } = terminal();
    expect(terminalMenu({ ...input, isTTY: false } as never, output, {})).toBe(
      undefined,
    );
    expect(terminalMenu(input, { ...output, isTTY: false }, {})).toBe(
      undefined,
    );
    expect(
      terminalMenu(
        Object.assign(new PassThrough(), { isTTY: true }),
        output,
        {},
      ),
    ).toBe(undefined);
    expect(terminalMenu(input, output, { TERM: 'dumb' })).toBe(undefined);
    expect(terminalMenu(input, output, { CI: 'true' })).toBe(undefined);
    expect(terminalMenu(input, output, { GITHUB_ACTIONS: 'true' })).toBe(
      undefined,
    );
    expect(terminalMenu(input, output, { TERM: 'xterm-256color' })).toBeTypeOf(
      'function',
    );
  });
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-menu-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const { nextApp, context, setup } = initFixture(() => dir);

/** A menu that answers each question by its title with the labels in `picks`, else takes its default. */
function scripted(picks: Record<string, string[]>) {
  const asked: MenuQuestion[] = [];
  const menu = async (q: MenuQuestion) => {
    asked.push(q);
    const labels = picks[q.title];
    return labels ? labels.map((label) => q.items.indexOf(label)) : q.chosen;
  };
  return { menu: () => menu, asked };
}

describe('init with a menu', () => {
  it('asks the job, tools, stacks and agents by menu, and the rest by typed answers', async () => {
    nextApp();
    const { menu, asked } = scripted({
      Competitors: ['rollbar', 'bugsnag'],
      'Where to test': ['Next.js', 'Express'],
      Agents: ['Codex (codex)'],
    });
    const { ctx, lines, questions, errors } = context(MACHINE(), [
      '',
      '',
      '',
      '',
      '',
    ]);
    expect(await main(['init'], { ...ctx, menu }), errors.join('\n')).toBe(0);
    expect(asked.map((q) => q.title)).toEqual([
      'Job',
      'Your tool',
      'Competitors',
      'Where to test',
      'Agents',
    ]);
    expect(asked[0]!.items[asked[0]!.chosen[0]!]).toBe('Error tracking');
    expect(asked[1]!.items[asked[1]!.chosen[0]!]).toBe('sentry');
    // none leads the tools, as all and any lead theirs, so the list opens at its top.
    expect(asked[1]!.items[0]).toBe('none');
    // Your tool isn't offered as a competitor.
    expect(asked[2]!.items).not.toContain('sentry');
    expect(questions.map((q) => q.split(' [')[0])).toEqual([
      'Use your tool request',
      'Check command',
      'Runs per agent and stack',
      'Setup file name (agentpicks/<name>.yaml)',
    ]);
    expect(lines).not.toContain(
      "DevTune's public categories. Choose one to write a setup file:",
    );
    expect(setup('error-tracking')).toMatchObject({
      from: 'error-tracking',
      tools: { own: 'sentry', competitors: ['rollbar', 'bugsnag'] },
      stacks: ['nextjs', 'express'],
      agents: ['codex'],
    });
  });

  it('asks every question typed, with numbered lists, where the terminal refuses raw mode, and never asks for it again', async () => {
    nextApp();
    const { input } = terminal();
    input.setRawMode.mockImplementation(() => {
      throw new Error('EINVAL');
    });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    output.resume();
    const { ctx, lines, questions, errors } = context(MACHINE(), []);
    const ask = (question: string) => {
      questions.push(question);
      // Each answer takes the default, typed after the prompt it answers.
      input.write('\n');
      return askLine(question, input, output);
    };
    expect(
      await main(['init'], {
        ...ctx,
        ask,
        menu: () => terminalMenu(input, output, {}),
      }),
      errors.join('\n'),
    ).toBe(0);
    expect(lines).toContain(
      "DevTune's public categories. Choose one to write a setup file:",
    );
    expect(questions[0]).toBe('Category number, or your own job line [5]: ');
    expect(input.setRawMode.mock.calls).toEqual([[true]]);
    expect(setup('error-tracking')).toMatchObject({ from: 'error-tracking' });
  });

  it('asks for a typed job line when the menu chooses one, and never opens the menu with --yes', async () => {
    nextApp();
    const own = scripted({ Job: ['Your own job line'] });
    const typed = context(MACHINE(), ['nope']);
    await expect(
      main(['init'], { ...typed.ctx, menu: own.menu }),
    ).resolves.toBe(1);
    expect(typed.questions[0]).toBe('Your own job line: ');

    const yes = scripted({});
    const quiet = context(MACHINE(), null);
    expect(
      await main(['init', '--yes'], { ...quiet.ctx, menu: yes.menu }),
      quiet.errors.join('\n'),
    ).toBe(0);
    expect(yes.asked).toEqual([]);
  });
});

describe('numbered lists', () => {
  it.each(Object.keys(CATEGORY_TOOLS))(
    "keep %s's tools within 80 columns",
    async (category) => {
      nextApp();
      const { ctx, lines } = context(MACHINE(), Array<string>(12).fill(''));
      await main(['init', '--category', category], ctx);
      const tools = lines.slice(
        lines.findIndex((line) => line.endsWith('tools DevTune tests:')) + 1,
      );
      const list = tools.slice(
        0,
        tools.findIndex((line) => !/^ +\d/.test(line)),
      );
      expect(list.length).toBeGreaterThan(0);
      for (const line of list) expect(line.length).toBeLessThanOrEqual(80);
    },
  );

  it('takes fewer columns on a narrow terminal', async () => {
    nextApp();
    const { ctx, lines } = context(MACHINE(), Array<string>(12).fill(''));
    await main(['init', '--category', 'authentication'], {
      ...ctx,
      columns: 50,
    });
    const at = lines.findIndex((line) => line.endsWith('tools DevTune tests:'));
    const tools = CATEGORY_TOOLS.authentication!;
    expect(lines.slice(at + 1, at + 1 + tools.length)).toEqual(
      numberedLines(tools, 1),
    );
  });
});
