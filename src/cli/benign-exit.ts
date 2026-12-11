/**
 * ABOUTME: Whether an agent's shell command exited nonzero harmlessly, read from the command's text: a read-only probe
 * (`cat`, `ls`, `grep` and the like) that sends its errors to /dev/null and exits 1, or a teardown (`kill`, `pkill`)
 * that exits 137, 143 or 144. It judges only the last command, whose exit the shell returns, and reads any command it
 * can't split with certainty as a real failure.
 */

/** Programs that only read, so a miss with their errors silenced is the agent looking, not something breaking. */
const PROBES = new Set([
  'cat',
  'ls',
  'head',
  'tail',
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'find',
  'stat',
  'test',
  'which',
  'type',
  'readlink',
  'realpath',
  'file',
  'wc',
]);
/** `find` arguments that run or write something, so the command is no longer a probe. */
const FIND_ACTIONS =
  /^-(?:exec|execdir|ok|okdir|delete|fprint|fprint0|fprintf|fls)$/;
const TEARDOWNS = new Set(['kill', 'pkill']);
/** Exits a teardown ends with: SIGKILL (137), SIGTERM (143), and 144, which real runs recorded for `pkill -f` teardowns. */
const TEARDOWN_EXITS = new Set([137, 143, 144]);
/** Words before a command's program that don't change what it is. */
const KEYWORDS = new Set([
  'if',
  'then',
  'else',
  'elif',
  'do',
  'while',
  'until',
  'time',
]);
/** Programs that change which exit the shell returns, so the last command's exit may not be the shell's. */
const EXIT_CHANGERS = new Set(['set', 'exit', 'return', 'trap', 'exec']);

type Separator = ';' | '&' | '&&' | '||' | '|';
/** A word as written (`raw`, for redirects) and with its quotes removed (`value`, for programs and arguments). */
interface Word {
  raw: string;
  value: string;
}
interface Command {
  words: Word[];
  /** The separator after the command; null for the last one with nothing after it. */
  after: Separator | null;
}

/** Whether a command's nonzero exit is a probe's miss or a teardown's signal rather than a failure. */
export function benignExit(command: string, exitCode: number): boolean {
  if (exitCode !== 1 && !TEARDOWN_EXITS.has(exitCode)) return false;
  const commands = splitCommands(command);
  if (!commands || commands.length === 0) return false;
  if (
    commands.some(({ words }) => EXIT_CHANGERS.has(program(words)?.value ?? ''))
  )
    return false;
  const last = commands.at(-1)!;
  const before = commands.at(-2);
  // The shell returns the last command's exit only when nothing ties it to the one before, and it wasn't backgrounded.
  if (
    last.after === '&' ||
    (before && before.after !== ';' && before.after !== '&')
  )
    return false;
  const name = program(last.words);
  if (!name) return false;
  if (exitCode === 1)
    return (
      PROBES.has(name.value) &&
      stderrSilenced(last.words) &&
      !writesFile(last.words) &&
      !(
        name.value === 'find' &&
        last.words.some(({ value }) => FIND_ACTIONS.test(value))
      )
    );
  return TEARDOWNS.has(name.value);
}

/** The command's program: its first word after variable assignments and keywords; null for none. */
function program(words: Word[]): Word | null {
  return (
    words.find(
      ({ raw, value }) =>
        !/^[A-Za-z_][A-Za-z0-9_]*=/.test(raw) && !KEYWORDS.has(value),
    ) ?? null
  );
}

/** The command's words with each redirect written with a space (`2> /dev/null`) read as one word. */
const redirects = (words: Word[]) =>
  words.flatMap(({ raw }, i) =>
    /^(?:\d*|&)>>?$/.test(raw) ? [`${raw}${words[i + 1]?.raw ?? ''}`] : [raw],
  );

/**
 * Whether the command writes a file: an unquoted `>` anywhere but a redirect to /dev/null or onto another stream
 * (`2>&1`), so `cat a b > out.js 2>/dev/null` is a write that failed, not a probe.
 */
function writesFile(words: Word[]): boolean {
  return redirects(words).some(
    (raw) =>
      raw.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, '').includes('>') &&
      !/^(?:\d*|&)>>?\/dev\/null$/.test(raw) &&
      !/^\d*>&\d$/.test(raw),
  );
}

/** Whether the command sends its stderr to /dev/null: `2>/dev/null`, `&>/dev/null`, or `>/dev/null` then `2>&1`. */
function stderrSilenced(words: Word[]): boolean {
  const joined = redirects(words);
  const stdoutAt = joined.findIndex((raw) => /^1?>>?\/dev\/null$/.test(raw));
  return joined.some(
    (raw, i) =>
      /^(?:2|&)>>?\/dev\/null$/.test(raw) ||
      (raw === '2>&1' && stdoutAt !== -1 && stdoutAt < i),
  );
}

/**
 * A shell command as its simple commands, each with the separator after it, skipping quoted text, comments and heredoc
 * bodies. Null when it can't be split with certainty: an unclosed quote or heredoc, a subshell, a group, a `case`, or a
 * command substitution, any of which can hide a separator.
 */
function splitCommands(text: string): Command[] | null {
  const commands: Command[] = [];
  let words: Word[] = [];
  let raw = '';
  let value = '';
  let inWord = false;
  const heredocs: { delimiter: string; strip: boolean }[] = [];
  const endWord = () => {
    if (inWord) words.push({ raw, value });
    raw = '';
    value = '';
    inWord = false;
  };
  const endCommand = (after: Separator) => {
    endWord();
    if (words.length === 0) return after === ';' || after === '&';
    commands.push({ words, after });
    words = [];
    return true;
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i]!;
    const next = text[i + 1];
    if (c === '\\') {
      if (next === undefined) return null;
      if (next !== '\n') {
        raw += c + next;
        value += next;
        inWord = true;
      }
      i += 2;
    } else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close === -1) return null;
      raw += text.slice(i, close + 1);
      value += text.slice(i + 1, close);
      inWord = true;
      i = close + 1;
    } else if (c === '"') {
      let j = i + 1;
      let inner = '';
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '`' || (text[j] === '$' && text[j + 1] === '('))
          return null;
        if (text[j] === '\\' && j + 1 < text.length) {
          inner += text[j + 1];
          j += 2;
        } else inner += text[j++];
      }
      if (j >= text.length) return null;
      raw += text.slice(i, j + 1);
      value += inner;
      inWord = true;
      i = j + 1;
    } else if (
      c === '`' ||
      c === '(' ||
      c === ')' ||
      (c === '$' && next === '(')
    ) {
      return null;
    } else if (c === '#' && !inWord) {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (c === '\n') {
      if (words.length > 0 || inWord) endCommand(';');
      else endWord();
      // A heredoc's body starts on the line after its operator and runs to the line that is its delimiter.
      for (const { delimiter, strip } of heredocs.splice(0)) {
        let found = false;
        while (!found) {
          const start = i + 1;
          if (start >= text.length) return null;
          const end = text.indexOf('\n', start);
          const bodyLine = text.slice(start, end === -1 ? text.length : end);
          found =
            (strip ? bodyLine.replace(/^\t+/, '') : bodyLine) === delimiter;
          i = end === -1 ? text.length : end;
          if (end === -1 && !found) return null;
        }
      }
      i++;
    } else if (c === ' ' || c === '\t') {
      endWord();
      i++;
    } else if (c === ';') {
      if (next === ';' || next === '&') return null;
      if (!endCommand(';')) return null;
      i++;
    } else if (c === '|') {
      const op = next === '|' ? '||' : '|';
      if (!endCommand(op)) return null;
      i += next === '|' || next === '&' ? 2 : 1;
    } else if (c === '&' && next === '&') {
      if (!endCommand('&&')) return null;
      i += 2;
    } else if (c === '&' && next !== '>' && !/[<>]$/.test(raw)) {
      if (!endCommand('&')) return null;
      i++;
    } else if (c === '<' && next === '<' && text[i + 2] === '<') {
      // A here-string's word follows on the same line, like any argument.
      raw += '<<<';
      value += '<<<';
      inWord = true;
      i += 3;
    } else if (c === '<' && next === '<') {
      endWord();
      const strip = text[i + 2] === '-';
      i += strip ? 3 : 2;
      while (text[i] === ' ' || text[i] === '\t') i++;
      const word = /^(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;&|<>()]+))/.exec(
        text.slice(i),
      );
      if (!word) return null;
      const delimiter = word[1] ?? word[2] ?? word[3]!;
      heredocs.push({ delimiter, strip });
      words.push({ raw: `<<${word[0]}`, value: `<<${delimiter}` });
      i += word[0].length;
    } else {
      if ((c === '{' || c === '}') && !inWord && /^[\s;&|]?$/.test(next ?? ''))
        return null;
      raw += c;
      value += c;
      inWord = true;
      i++;
    }
  }
  if (heredocs.length > 0) return null;
  endWord();
  if (words.length > 0) commands.push({ words, after: null });
  else if (commands.at(-1) && !['&', ';'].includes(commands.at(-1)!.after!))
    return null;
  // A trailing `;` or newline leaves the last command's exit the shell's; a trailing `&` doesn't, which `after` keeps.
  const last = commands.at(-1);
  if (last?.after === ';') last.after = null;
  return commands;
}
