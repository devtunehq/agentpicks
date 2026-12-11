/**
 * ABOUTME: The question machinery `agentpicks init` asks with: a question's answer from its flag,
 * its default under `--yes`, or the terminal, where a list question is an arrow-key menu (`init-menu.ts`) when the
 * terminal takes one, and otherwise the numbered lists, comma entries and ranges a typed answer picks from, at most
 * 80 columns wide. `init.ts` and `init-job-line.ts` build their questions on it.
 */
import { requestTextProblem } from '../setup/rules';
import { UsageError } from './errors';
import type { InitFlags } from './init';
import type { DetectedRepository } from './init-detect';
import type { Drafting } from './init-draft';
import type { Menu } from './init-menu';
import { wrap } from './terminal-text';

export type Answer<T> = { value: T } | { problem: string };

export interface Question<T> {
  label: string;
  /** Instructions printed before the question on a terminal. */
  intro?: string;
  /** The default, as it would be typed; null when there is none. */
  fallback: string | null;
  /** `flag` is true for a flag's value, whose refusal never offers list numbers, ranges or `.`. */
  read(answer: string, flag: boolean): Answer<T>;
  /** Why `--yes` has no default here, and how to give one. */
  missing?: string;
  /** The flag that answers it, such as --runs; unset where no flag does. */
  flag?: string;
  /** The flag's value when it was given, read as a typed answer instead of asking. */
  given?: string;
  /** For a flag taking keys, the command that lists them; a list number in its value is refused. */
  keys?: string;
  /** The question as a menu, where the terminal takes one. */
  choices?: Choices;
}

/** A list question's menu. Its answers are read as typed answers are, by the question's `read`. */
export interface Choices {
  title: string;
  /** Each item and the answer choosing it gives, as typed; null for an item that asks for a typed answer instead. */
  items: { label: string; answer: string | null }[];
  /** Whether several items can be chosen; their answers are read together, separated by commas. */
  multiple?: boolean;
  /** The answers chosen only alone, such as all. */
  alone?: string[];
  /** The answers chosen at the start: the question's default. */
  chosen: string[];
}

export interface Wizard {
  yes: boolean;
  /** Whether a question no flag answers can be asked. */
  interactive: boolean;
  invocation: string;
  flags: InitFlags;
  /** Where init runs, which refusals show paths from. */
  cwd: string;
  ask: (question: string) => Promise<string>;
  out: (line: string) => void;
  err: (line: string) => void;
  detected: DetectedRepository;
  repositoryProblem: string | null;
  drafting: Drafting | null;
  /** Whether the line saying Enter takes a default has been printed. */
  hinted: boolean;
  /** The terminal's arrow-key menu; unset off a terminal or where it can't take one, where answers are typed. */
  menu?: Menu;
  /** The terminal's width, which numbered lists keep within; unset when output isn't a terminal. */
  columns?: number;
}

/**
 * Reads a flag's value as its question's answer, refusing by the flag's name: a list number or
 * range in a flag taking keys, or a value its question's read refuses.
 */
export function readGiven<T>(question: Question<T> & { given: string }): T {
  if (question.keys)
    refuseListNumbers(question.flag!, question.given, question.keys);
  const read = question.read(question.given.trim(), true);
  if ('problem' in read)
    throw new UsageError(
      `${question.flag}: ${read.problem}${question.keys ? ` Run ${question.keys} to list them.` : ''}`,
    );
  return read.value;
}

/** Refuses a list number or range in the value of `flag`, which takes keys `keys` lists. */
export function refuseListNumbers(flag: string, value: string, keys: string) {
  const number = entries(value).find((entry) => /^\d+(-\d+)?$/.test(entry));
  if (number !== undefined)
    throw new UsageError(
      `${flag} takes keys, not list numbers such as ${number}. Give them from: ${keys}`,
    );
}

/**
 * Answers one question: from its flag when given, else under --yes its default, else on a
 * terminal by asking until the answer reads. Off a terminal it refuses, naming its flag, and
 * --yes where the question has a default to take.
 */
export async function ask<T>(
  wizard: Wizard,
  question: Question<T>,
): Promise<T> {
  if (question.given !== undefined)
    return readGiven({ ...question, given: question.given });
  if (wizard.yes) {
    if (question.fallback === null)
      throw new UsageError(
        `${wizard.invocation} init --yes ${question.missing ?? `has no default for ${question.label.toLowerCase()}. Run ${wizard.invocation} init on a terminal to answer it.`}`,
      );
    const read = question.read(question.fallback, false);
    if ('problem' in read) throw new UsageError(read.problem);
    return read.value;
  }
  if (!wizard.interactive) {
    const asked = `${wizard.invocation} init can't ask "${question.label}" without a terminal`;
    if (question.fallback !== null)
      throw new UsageError(
        `${asked}. Pass ${question.flag ? `${question.flag}, or --yes` : '--yes'} to take its default.`,
      );
    throw new UsageError(
      `${asked}, and ${question.missing ?? `it has no default. Run ${wizard.invocation} init on a terminal to answer it.`}${question.flag ? ` Or pass ${question.flag}.` : ''}`,
    );
  }
  const typed =
    wizard.menu && question.choices
      ? await menuAnswer(wizard, wizard.menu, question, question.choices)
      : question;
  if ('value' in typed) return typed.value;
  hint(wizard);
  if (typed.intro) wizard.out(typed.intro);
  const prompt = questionPrompt(wizard, typed);
  for (;;) {
    const answer = (await wizard.ask(prompt)).trim() || typed.fallback || '';
    const read = typed.read(answer, false);
    if ('value' in read) return read.value;
    showProblem(wizard, read.problem);
  }
}

/**
 * Asks a question by its menu until the items chosen read as an answer. An item that asks for a typed answer gives
 * back the question to type it, under that item's label, with no default.
 */
async function menuAnswer<T>(
  wizard: Wizard,
  menu: Menu,
  question: Question<T>,
  { title, items, multiple = false, alone = [], chosen }: Choices,
): Promise<{ value: T } | Question<T>> {
  const indexes = (answers: string[]) =>
    answers
      .map((answer) => items.findIndex((item) => item.answer === answer))
      .filter((i) => i >= 0);
  for (;;) {
    const picked = (
      await menu({
        title,
        items: items.map((item) => item.label),
        multiple,
        chosen: indexes(chosen),
        alone: indexes(alone),
      })
    ).map((i) => items[i]!);
    const typed = picked.find((item) => item.answer === null);
    if (typed)
      return {
        ...question,
        label: typed.label,
        intro: undefined,
        fallback: null,
      };
    const read = question.read(
      picked.map((item) => item.answer).join(', '),
      false,
    );
    if ('value' in read) return read;
    showProblem(wizard, read.problem);
  }
}

/** Moves a long default above the prompt so readline has a short line to edit. */
function questionPrompt<T>(wizard: Wizard, { label, fallback }: Question<T>) {
  if (fallback === null) return `${label}: `;
  const prompt = `${label} [${fallback}]: `;
  if (prompt.length <= 80) return prompt;
  wizard.out(`Default: ${fallback}`);
  return `${label} [Enter for default]: `;
}

/** Says once, before the first list or question shown, that Enter takes a default. */
function hint(wizard: Wizard) {
  if (wizard.hinted) return;
  wizard.out('Press Enter to take the default in brackets.');
  wizard.hinted = true;
}

/**
 * Init's `out`, and how a refused answer's problem prints: each line of the text within `min(columns, 80)`
 * characters, broken between words. A command in a line, from `invocation` to the word ending its clause, stays on one
 * line, so it copies whole, and a line that is a command alone prints as it is.
 */
export function proseOut(
  out: (line: string) => void,
  invocation: string,
  columns: number | undefined,
) {
  const width = Math.min(80, columns ?? 80);
  const escaped = invocation.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const command = new RegExp(`${escaped}(?: \\S*[^\\s.,])*(?: \\S+)?`, 'g');
  return (text: string) => {
    for (const line of text.split('\n')) {
      if (line.startsWith(`${invocation} `)) out(line);
      else
        for (const part of wrap(line, width, line.match(command) ?? []))
          out(part);
    }
  };
}

/** Prints why an answer was refused on `err`, wrapped as `out` wraps prose. */
export function showProblem(wizard: Wizard, problem: string) {
  proseOut(wizard.err, wizard.invocation, wizard.columns)(problem);
}

/**
 * Prints `items` numbered from 1, down then across up to `columns`, so an answer can pick one by its
 * number: as many columns as keep each line within 80 characters, or the terminal's width when it is
 * narrower. Nothing where the question isn't asked: under --yes, off a terminal, when its flag
 * (`given`) answers it, or where its question is a menu.
 */
export function showNumbered(
  wizard: Wizard,
  given: string | undefined,
  title: string,
  items: string[],
  columns = items.length > 10 ? 3 : 1,
) {
  if (wizard.yes || !wizard.interactive || given !== undefined || wizard.menu)
    return;
  hint(wizard);
  wizard.out(title);
  const width = Math.min(80, wizard.columns ?? 80);
  let lines = numberedLines(items, columns);
  for (let fewer = columns - 1; fewer >= 1; fewer--) {
    if (lines.every((line) => line.length <= width)) break;
    lines = numberedLines(items, fewer);
  }
  for (const line of lines) wizard.out(line);
}

/** `items` numbered from 1, down then across `columns`. */
export function numberedLines(items: string[], columns: number): string[] {
  const rows = Math.ceil(items.length / columns);
  const width = Math.max(...items.map((item) => item.length));
  return Array.from({ length: rows }, (_, row) => {
    const cells: string[] = [];
    for (let column = 0; column < columns; column++) {
      const i = column * rows + row;
      const item = items[i];
      if (item !== undefined)
        cells.push(`${String(i + 1).padStart(2)}  ${item.padEnd(width)}`);
    }
    return `  ${cells.join('  ').trimEnd()}`;
  });
}

/** The key an answer names: its number on the list `keys` was shown as, or the key itself. */
export const pickKey = (answer: string, keys: string[]) =>
  /^\d+$/.test(answer)
    ? (keys[Number(answer) - 1] ?? null)
    : keys.includes(answer)
      ? answer
      : null;

/** Splits a comma-separated answer into its entries. */
export const entries = (answer: string) =>
  answer
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);

/**
 * A typed answer's entries, with each range `a-b` (1 <= a <= b <= `count`) as the numbers a to b.
 * Any other range stays as typed, so it is refused as an unknown entry is.
 */
export const withRanges = (answer: string, count: number) =>
  entries(answer).flatMap((entry) => {
    const range = /^(\d+)-(\d+)$/.exec(entry);
    if (!range) return [entry];
    const [from, to] = [Number(range[1]), Number(range[2])];
    return from >= 1 && from <= to && to <= count
      ? Array.from({ length: to - from + 1 }, (_, i) => String(from + i))
      : [entry];
  });

/** Whether a request or new job line is shorter or longer than the setup rules take. */
export const badLength = (text: string) => {
  const problem = requestTextProblem(text);
  return problem === 'too_short' || problem === 'too_long';
};

/** A setup or tool name from free text: lowercase letters and digits joined by hyphens. */
export function slug(text: string): string {
  return (
    text
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 63)
      .replace(/-+$/, '') || 'setup'
  );
}
