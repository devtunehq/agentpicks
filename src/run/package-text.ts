/**
 * ABOUTME: Lists the text a changed package adds that an agent could see: messages in its code, its comments and its
 * docs. The person trying the package picks one, and a run counts as having met the change when a tool returned it.
 */
import type { PackageArchive } from './package-archive';

/** The shortest text that tells the two packages apart, and the longest a tool is likely to return whole. */
const SHORTEST = 12;
const LONGEST = 500;
/** The most texts to choose from. */
const MOST_LISTED = 200;
/** The most published characters to search for them, a few seconds' work. */
const MOST_SEARCHED = 20e9;
/** The most texts read from one package. A file of nothing but tiny strings would otherwise fill the memory. */
const MOST_READ = 400_000;

const CODE = /\.(?:[cm]?[jt]sx?|json)$/i;
/** A command whose file name doesn't say it's code. */
const SCRIPT = /^#!.*\b(?:node|bun|deno)\b/;
/** Type declarations, whose strings are never printed. */
const TYPES = /\.d\.[cm]?ts$/i;
/** Copies of the code. An agent can read a published message in one, but none is where a new message is printed. */
const SOURCE_MAP = /\.map$/i;

export interface ChangedText {
  text: string;
  file: string;
}

export interface ChangedTexts {
  texts: ChangedText[];
  /** False when the packages differ too much to look at every text, so an empty list doesn't mean there is none. */
  complete: boolean;
}

/** A string or a template's part between two values, a comment, or a line of a docs file. */
interface Block {
  text: string;
  from: 'message' | 'docs' | 'comment';
}
interface Line extends Block {
  file: string;
}
const RANK = { message: 0, docs: 1, comment: 2 };

/**
 * The texts of 12 characters or more that `candidate` holds, and neither `published` nor the request the agent is
 * given does. Messages in code come first, then docs, then comments and types; in each, those that read as sentences.
 * Strings added together are one text, so finding it where a tool showed the code takes `codeText` too.
 */
export function changedText(
  candidate: PackageArchive,
  published: PackageArchive,
  request: string,
): ChangedTexts {
  const kept = new Set<string>();
  const added = new Map<string, Line>();
  const all = [
    readLines(published, ({ text }) => kept.add(text)),
    readLines(candidate, (line) => {
      const { text } = line;
      if (kept.has(text) || text.length < SHORTEST || text.length > LONGEST)
        return;
      const other = added.get(text);
      if (!other || RANK[line.from] < RANK[other.from]) added.set(text, line);
    }),
  ].every(Boolean);
  if (!added.size) return { texts: [], complete: all };

  // A text inside a longer published one isn't new: a run on the published package could show it too.
  const known = [...publishedFiles(published), ...kept, request].join('\n');
  const rank = ({ text, from }: Line) =>
    RANK[from] * 2 + (text.includes(' ') ? 0 : 1);
  const texts: ChangedText[] = [];
  let searched = 0;
  for (const { text, file } of [...added.values()].sort(
    (a, b) => rank(a) - rank(b),
  )) {
    if (texts.length === MOST_LISTED || searched > MOST_SEARCHED)
      return { texts, complete: false };
    const found = known.indexOf(text);
    searched += found < 0 ? known.length : found;
    if (found < 0) texts.push({ text, file });
  }
  return { texts, complete: all };
}

/** A package's text files, as text, and the sources in its source maps. */
function* publishedFiles({ files }: PackageArchive) {
  for (const [path, { data }] of files) {
    if (data.includes(0)) continue;
    yield data.toString();
    if (SOURCE_MAP.test(path)) yield* sources(data.toString());
  }
}

function sources(map: string): string[] {
  try {
    const { sourcesContent } = JSON.parse(map) as { sourcesContent?: unknown };
    return Array.isArray(sourcesContent) ? sourcesContent.map(String) : [];
  } catch {
    return [];
  }
}

/** Hands over each line of a package's messages, comments and docs. False when it stopped at the most it reads. */
function readLines({ files }: PackageArchive, take: (line: Line) => void) {
  let read = 0;
  for (const [file, { data }] of files) {
    if (SOURCE_MAP.test(file) || data.includes(0)) continue;
    const source = data.toString();
    const blocks: Iterable<Block> =
      CODE.test(file) || SCRIPT.test(source)
        ? codeText(source)
        : [{ text: source, from: 'docs' }];
    for (const { text, from } of blocks)
      for (const line of linesOf(text, from)) {
        take({ text: line, from: TYPES.test(file) ? 'comment' : from, file });
        if (++read === MOST_READ) return false;
      }
  }
  return true;
}

/** The lines that hold text, one at a time, as splitting a whole file of short ones takes many times its size. */
function* linesOf(text: string, from: Block['from']) {
  for (let start = 0; start <= text.length; ) {
    const next = text.indexOf('\n', start);
    const end = next < 0 ? text.length : next;
    let line = text.slice(start, end).trim();
    if (from === 'comment') line = line.replace(/^[*!/]+\s*/, '');
    if (line) yield line;
    start = end + 1;
  }
}

/** What a `/` after one of these starts: a regular expression, where it would otherwise divide. */
const BEFORE_REGEX =
  /(?:^|[^\w$.])(?:return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await|instanceof)$/;
const ESCAPES: Record<string, string> = {
  n: '\n',
  r: '\n',
  t: '\t',
  b: ' ',
  f: ' ',
  v: ' ',
  '0': ' ',
  '\n': '',
};

/**
 * The strings and comments of JavaScript, TypeScript or JSON, in order, with a string's escapes read as the characters
 * they stand for, a template's cut at each `${}`, and strings added together read as the one they print. It reads each
 * character once, and skips the rest of a line it can't follow, so no file can hold it up.
 */
export function* codeText(source: string): Generator<Block> {
  /** How deep in braces each open template's `${}` is. */
  const templates: number[] = [];
  let depth = 0;
  let at = 0;
  /** The last character that wasn't a space or in a comment, and where it is. */
  let last = -1;
  let noRegexBefore = 0;
  /** Reads the string whose quote is at `at`, with every whole one added to it, and moves past them. */
  function* read(quote: string): Generator<Block> {
    let string = readString(source, at + 1, quote);
    let { text } = string;
    while (string.closed) {
      const next = addedString(source, string.end);
      if (!next) break;
      const added = readString(source, next.at + 1, source[next.at]!);
      // What is added is then not the string but something worked out from it: `'NOW'.toLowerCase()`, `('a' === b)`.
      const worked = next.bracket ? /^[.[*/%=!?|&<>]/ : /^(?:[.[*/%]|\?\.)/;
      const after = nextCode(source, added.end);
      if (added.closed && worked.test(source.slice(after, after + 2))) break;
      const between = source.slice(string.end, next.at);
      if (between.includes('/')) yield* commentsIn(between);
      string = added;
      text += string.text;
    }
    at = string.end;
    last = at - 1;
    if (string.opens) templates.push(depth);
    if (string.closed || string.opens || quote === '`')
      yield { text, from: 'message' };
  }
  const lineEnd = (from: number) => {
    const end = source.indexOf('\n', from);
    return end < 0 ? source.length : end;
  };

  while (at < source.length) {
    const char = source[at]!;
    if (char === '"' || char === "'" || char === '`') {
      yield* read(char);
    } else if (char === '}' && templates.at(-1) === depth) {
      templates.pop();
      yield* read('`');
    } else if (char === '/' && /[/*]/.test(source[at + 1] ?? '')) {
      const { body, end } = comment(source, at);
      yield { text: source.slice(at + 2, body), from: 'comment' };
      at = end;
    } else if (
      char === '/' &&
      at >= noRegexBefore &&
      startsRegex(source, last)
    ) {
      const end = regexEnd(source, at + 1);
      if (end === null) noRegexBefore = lineEnd(at);
      last = (end ?? at + 1) - 1;
      at = end ?? at + 1;
    } else {
      if (char === '{') depth++;
      else if (char === '}') depth--;
      if (char.trim()) last = at;
      at++;
    }
  }
}

/** Where the comment that starts at `start` stops, and where the code goes on after it. */
function comment(source: string, start: number) {
  const close = source[start + 1] === '/' ? '\n' : '*/';
  const found = source.indexOf(close, start + 2);
  const body = found < 0 ? source.length : found;
  return { body, end: body + close.length };
}

/** The comments of a stretch of code that holds nothing else with a `/`. */
function* commentsIn(source: string): Generator<Block> {
  for (let at = source.indexOf('/'); at >= 0; ) {
    const { body, end } = comment(source, at);
    yield { text: source.slice(at + 2, body), from: 'comment' };
    at = source.indexOf('/', end);
  }
}

/** The first place from `at` on that is neither a space nor in a comment. */
function nextCode(source: string, at: number) {
  for (;;) {
    while (/\s/.test(source[at] ?? '')) at++;
    if (source[at] !== '/' || !/[/*]/.test(source[at + 1] ?? '')) return at;
    at = comment(source, at).end;
  }
}

/** The string that `+` adds to the one that ended at `from`: its quote, and whether it opens a bracket. */
function addedString(source: string, from: number) {
  let at = nextCode(source, from);
  if (source[at] !== '+') return null;
  at = nextCode(source, at + 1);
  const bracket = source[at] === '(';
  if (bracket) at = nextCode(source, at + 1);
  return /["'`]/.test(source[at] ?? '') ? { at, bracket } : null;
}

/** A string or template chunk from `start` to its closing `quote`, or for a template to its next `${`. */
function readString(source: string, start: number, quote: string) {
  const template = quote === '`';
  let text = '';
  let from = start;
  let at = start;
  const until = (end: number, state: { closed?: true; opens?: true }) => ({
    text: text + source.slice(from, at),
    end,
    ...state,
  });
  for (; at < source.length; at++) {
    const char = source[at]!;
    if (char === quote) return until(at + 1, { closed: true });
    if (template && char === '$' && source[at + 1] === '{')
      return until(at + 2, { opens: true });
    if (!template && char === '\n') break;
    if (char !== '\\') continue;
    text += source.slice(from, at);
    const code =
      /^(?:x([\da-fA-F]{2})|u([\da-fA-F]{4})|u\{([\da-fA-F]{1,6})\})/.exec(
        source.slice(at + 1, at + 11),
      );
    if (code) {
      const point = parseInt((code[1] ?? code[2] ?? code[3])!, 16);
      // A pair of \u escapes makes one character, which joining them does.
      text +=
        point <= 0xffff
          ? String.fromCharCode(point)
          : point <= 0x10ffff
            ? String.fromCodePoint(point)
            : '';
      at += code[0].length;
    } else {
      const escaped = source[++at] ?? '';
      text += ESCAPES[escaped] ?? escaped;
    }
    from = at + 1;
  }
  return until(at, {});
}

/** Whether a `/` starts a regular expression, by what comes before it. A guess, as after `)` it can be either. */
function startsRegex(source: string, last: number) {
  if (last < 0) return true;
  if (/[\w$]/.test(source[last]!))
    return BEFORE_REGEX.test(source.slice(Math.max(0, last - 11), last + 1));
  // `</` closes a tag in JSX.
  return !/[)\]}"'`<]/.test(source[last]!);
}

/** The end of the regular expression whose body starts at `from`, or null when its line ends first. */
function regexEnd(source: string, from: number): number | null {
  let inClass = false;
  for (let at = from; at < source.length; at++) {
    const char = source[at]!;
    if (char === '\n') return null;
    if (char === '\\') at++;
    else if (char === '[') inClass = true;
    else if (char === ']') inClass = false;
    else if (char === '/' && !inClass) return at + 1;
  }
  return null;
}
