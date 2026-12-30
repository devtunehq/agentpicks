/**
 * ABOUTME: Finds where a quoted value, a command option's value or a database client's command ends. Each is a scan that
 * reads its text once and takes no stack for its length: a repeated group in a pattern (`(?:\\.|[^"])*`) takes stack for
 * each round, and throws on a value of a few million characters.
 */

/** Any one character. */
const ANY = /[\s\S]/;
/** Any one character but a line break, as `.` is in a pattern. */
const IN_LINE = /./;

/**
 * Where the first character `stops` matches from `from` on is, passing over each one a backslash escapes; the text's
 * length when there is none. `stops` is global and matches a backslash too, so one followed by nothing it escapes
 * (`escaped`: by default a line break, or the text's end) also stops.
 */
export function unescapedIndex(
  text: string,
  from: number,
  stops: RegExp,
  escaped = IN_LINE,
): number {
  stops.lastIndex = from;
  for (let stop = stops.exec(text); stop; stop = stops.exec(text)) {
    if (stop[0] !== '\\' || !escaped.test(text[stop.index + 1] ?? ''))
      return stop.index;
    stops.lastIndex = stop.index + 2;
  }
  return text.length;
}

/** The end of the quoted string at `open`, or of the text when it stays open; null when it ends in a lone backslash. */
function quotedEnd(
  text: string,
  open: number,
  stops: RegExp,
  escaped = ANY,
): number | null {
  const end = unescapedIndex(text, open + 1, stops, escaped);
  if (text[end] === '\\') return null;
  return Math.min(end + 1, text.length);
}

/** The end of the single-quoted string at `open`, which has no escapes, or of the text when it stays open. */
function singleQuotedEnd(text: string, open: number): number {
  const end = text.indexOf("'", open + 1);
  return end < 0 ? text.length : end + 1;
}

const DOUBLE = /["\\]/g;
const DOUBLE_IN_LINE = /["\\\r\n]/g;
const BACKTICK = /[`\\]/g;
const SINGLE_IN_LINE = /'[^'\r\n]*'?/y;
const BARE_LITERAL = /[^\s\])}]+/y;

/**
 * The end of the literal at `start`: a quoted string, which ends with its line, a backtick one, which may span lines, or
 * a bare word up to whitespace or a closing bracket. `start` itself when there is none.
 */
export function literalEnd(text: string, start: number): number {
  const matchEnd = (pattern: RegExp) => {
    pattern.lastIndex = start;
    return pattern.test(text) ? pattern.lastIndex : start;
  };
  if (text[start] === '"') {
    const end = unescapedIndex(text, start + 1, DOUBLE_IN_LINE);
    if (text[end] !== '\\') return text[end] === '"' ? end + 1 : end;
  }
  if (text[start] === "'") return matchEnd(SINGLE_IN_LINE);
  return (
    (text[start] === '`' ? quotedEnd(text, start, BACKTICK) : null) ??
    matchEnd(BARE_LITERAL)
  );
}

const BARE_OPTION = /[^\s;"'\\&|<>]+/y;

/** The end of the shell word at `start`, as a command option takes it: `start` itself when there is none. */
export function optionValueEnd(text: string, start: number): number {
  let at = start;
  for (;;) {
    BARE_OPTION.lastIndex = at;
    if (BARE_OPTION.test(text)) at = BARE_OPTION.lastIndex;
    if (text[at] === "'") at = singleQuotedEnd(text, at);
    else if (text[at] === '\\' && at + 1 < text.length) at += 2;
    else if (text[at] === '"') {
      const end = quotedEnd(text, at, DOUBLE);
      if (end === null) return at;
      at = end;
    } else return at;
  }
}

const DATABASE_TOOL = /\b(?:mysql\w*|mariadb[\w-]*)\b/g;
const BARE_ATTACHED = /[^\s;"'\\]+/y;
/** What a database command is read up to: a quote, an escape, what ends it, or a `-p` with a password attached. */
const DATABASE_STOPS = /["'\\\r\n;|&]|(?<=\s|\\n)-p/g;

/** The end of the password attached to the `-p` that ends at `start`: `start` itself when there is none. */
function attachedPasswordEnd(text: string, start: number): number {
  let at = start;
  for (;;) {
    BARE_ATTACHED.lastIndex = at;
    if (BARE_ATTACHED.test(text)) at = BARE_ATTACHED.lastIndex;
    if (text[at] === "'") at = singleQuotedEnd(text, at);
    else if (text[at] === '\\' && /[^\r\n]/.test(text[at + 1] ?? '')) at += 2;
    else if (text[at] === '"') {
      const end = quotedEnd(text, at, DOUBLE, IN_LINE);
      if (end === null) return at;
      at = end;
    } else return at;
  }
}

/**
 * The end of a database client's command, read from after its name: an unquoted shell separator, or a line break that a
 * trailing backslash does not continue. A password attached to `-p` is read first, up to whitespace, so a separator
 * inside one cannot expose the rest of it.
 */
function databaseCommandEnd(text: string, start: number): number {
  let at = start;
  for (;;) {
    DATABASE_STOPS.lastIndex = at;
    const stop = DATABASE_STOPS.exec(text);
    if (!stop) return text.length;
    at = stop.index;
    if (stop[0] === '-p') at = attachedPasswordEnd(text, at + 2);
    else if (stop[0] === "'") at = singleQuotedEnd(text, at);
    else if (stop[0] === '"') {
      const end = quotedEnd(text, at, DOUBLE, IN_LINE);
      if (end === null) return at;
      at = end;
    } else if (stop[0] === '\\') {
      const escaped = /^\\(?:\r?\n|[^\r\n])/.exec(text.slice(at, at + 3));
      if (!escaped) return at;
      at += escaped[0].length;
    } else return at;
  }
}

const PASSWORD_OPTION = /(?:\s|\\n)-p/g;
const PASSWORD_GAP = /[ \t]+|\\\r?\n/y;
const BARE_PASSWORD = /[^\s;"']+/y;

/**
 * Where the password of a `-p` that ends at `start` begins, past spaces and continued lines; null when it has none. Where
 * nothing follows the last continued line, that line's backslash is read as the password.
 */
function passwordStart(command: string, start: number): number | null {
  let at = start;
  let continued: number | null = null;
  PASSWORD_GAP.lastIndex = at;
  while (PASSWORD_GAP.test(command)) {
    if (command[at] === '\\') continued = at;
    at = PASSWORD_GAP.lastIndex;
  }
  return /[^\s;]/.test(command[at] ?? '') ? at : continued;
}

/** Masks each password given to `-p`, attached or after it, in one database client's command. */
function maskPasswordOptions(command: string): string {
  let out = '';
  let from = 0;
  // No double quote before this closes, so none is looked for again.
  let openUntil = 0;
  const passwordEnd = (start: number) => {
    let at = start;
    for (;;) {
      BARE_PASSWORD.lastIndex = at;
      if (BARE_PASSWORD.test(command)) at = BARE_PASSWORD.lastIndex;
      if (command[at] === '"') {
        const close =
          at < openUntil ? at : unescapedIndex(command, at + 1, DOUBLE);
        // A quote that never closes is a character of the password.
        if (command[close] !== '"') openUntil = close;
        else at = close;
        at++;
      } else if (command[at] === "'")
        at = Math.max(command.indexOf("'", at + 1), at) + 1;
      else return at;
    }
  };
  PASSWORD_OPTION.lastIndex = 0;
  for (
    let option = PASSWORD_OPTION.exec(command);
    option;
    option = PASSWORD_OPTION.exec(command)
  ) {
    const start = passwordStart(command, PASSWORD_OPTION.lastIndex);
    if (start === null) continue;
    const end = passwordEnd(start);
    out += `${command.slice(from, start)}[redacted]`;
    from = PASSWORD_OPTION.lastIndex = end;
  }
  return out + command.slice(from);
}

/**
 * Masks the passwords given to the MySQL and MariaDB clients and tools: in these `-p` takes a password. Not psql, where
 * `-p` is the port.
 */
export function maskDatabasePasswords(text: string): string {
  let out = '';
  let from = 0;
  DATABASE_TOOL.lastIndex = 0;
  for (
    let tool = DATABASE_TOOL.exec(text);
    tool;
    tool = DATABASE_TOOL.exec(text)
  ) {
    const end = databaseCommandEnd(text, DATABASE_TOOL.lastIndex);
    out +=
      text.slice(from, tool.index) +
      maskPasswordOptions(text.slice(tool.index, end));
    from = DATABASE_TOOL.lastIndex = end;
  }
  return out + text.slice(from);
}
