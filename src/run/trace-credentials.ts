/** ABOUTME: Recognises credential values that span physical lines (YAML blocks, continued quotes, split JSON) while keeping line breaks and noncredential neighbours intact. */
export interface TraceCredentialState {
  kind: 'pending' | 'indent' | 'quote' | 'balanced' | 'opaque';
  indent: number;
  json: boolean;
  emitted: boolean;
  delimiter?: string;
  quote?: string;
  comment?: 'line' | 'block';
  commentBoundary?: boolean;
  escaped?: boolean;
  brackets?: string;
  opened?: boolean;
  header?: boolean;
}
/** A name whose value is a credential. */
export const sensitive =
  /key|token|secret|password|passwd|credential|auth|cookie|bearer/i;
/** A schema validator call, such as `z.string()`, which names a field without a value. */
export const validator = /^(?:z|yup|Joi)\.[A-Za-z_$][\w$]*\(/;
/** A `name=`, `name:`, `name =>` or `--option` and its separator; a fresh regex per scan. */
export const fieldPattern = () =>
  /(?<![\w.-])(["']?)(--[\w.-]+|[\w.-]+)\1([ \t]*(?:=>|=|:)[ \t]*|[ \t]+)/g;
/** Masks a value line by line, so redacted text keeps its line count. */
export const mask = (text: string) => text.replace(/[^\r\n]+/g, '[redacted]');
const newlineOnly = (text: string) => text.replace(/[^\r\n]/g, '');

/** A YAML block value's header (`|`, `>-`, `|2`), before any comment. */
const BLOCK_HEADER = /[|>][+\-0-9]*[ \t]*/y;

/**
 * A private key's end, or what one cut short can't go past: another key, a transcript record, or a blank line before
 * anything but more of the key, as a blank line also follows its headers.
 */
const KEY_STOP =
  /-----END [A-Z ]*PRIVATE KEY(?: BLOCK)?-----|(?=-----BEGIN |\n\{)/g;
const KEY_CUT =
  /\n(?=[ \t]*\r?\n(?!\s{0,64}[A-Za-z0-9+/=]{20}[A-Za-z0-9+/=]*[ \t]*\r?$))/m;

/** Where a private key that starts on the line ending at `lineEnd` ends, or `lineEnd` where none does. */
function privateKeyEnd(text: string, start: number, lineEnd: number): number {
  const key = text.slice(start, lineEnd).lastIndexOf('-----BEGIN ');
  if (
    key < 0 ||
    !/^-----BEGIN [A-Z ]*PRIVATE KEY(?: BLOCK)?-----(?![^\n]*-----END )/.test(
      text.slice(start + key, lineEnd),
    )
  )
    return lineEnd;
  // From the line's own break, which a record on the next line starts with.
  const from = lineEnd - 1;
  KEY_STOP.lastIndex = from;
  const stop = KEY_STOP.exec(text);
  if (stop?.[0]) return KEY_STOP.lastIndex;
  const rest = text.slice(from, stop?.index);
  const cut = rest.search(KEY_CUT);
  return Math.max(lineEnd, from + (cut < 0 ? rest.length : cut));
}

/** Where an unquoted value after a quoted name ends: at a space or a delimiter, or with the private key it starts. */
function jsonValueEnd(text: string, start: number, lineEnd: number): number {
  const value = /^[^\s,}\]]+/.exec(text.slice(start, lineEnd))?.[0] ?? ' ';
  return value.endsWith('-----BEGIN')
    ? privateKeyEnd(text, start, lineEnd)
    : start + value.length;
}

/** State contains delimiters/indentation only, never the secret itself. JSONL records are handled by the decoded event walker. */
export function redactCredentialValues(
  text: string,
  initial: TraceCredentialState | null = null,
  skipJsonRecords = false,
) {
  let state = initial ? { ...initial } : null;
  let pos = 0;
  // The line `pos` is on, measured once however many values it holds: its start and end, where its text ends before the
  // line break and before any whitespace, its indent, and its last break that isn't a newline (found when needed).
  let lineStart = 0;
  let lineEnd = 0;
  let textEnd = 0;
  let inkEnd = 0;
  let lineIndent = 0;
  let lastBreak: number | null = null;
  const output: string[] = [];
  const hide = (start: number, end: number) => {
    if (!state) throw new Error('Missing credential state');
    const value = text.slice(start, end);
    output.push(
      state.json
        ? (state.emitted ? '' : '"[redacted]"') + newlineOnly(value)
        : mask(value),
    );
    state.emitted = true;
    pos = end;
  };
  while (pos < text.length) {
    if (state?.kind === 'opaque') {
      hide(pos, text.length);
      break;
    }
    if (pos >= lineEnd) {
      lineStart = text.lastIndexOf('\n', pos - 1) + 1;
      const nl = text.indexOf('\n', pos);
      lineEnd = nl < 0 ? text.length : nl + 1;
      textEnd = lineEnd;
      while (textEnd > lineStart && /[\r\n]/.test(text[textEnd - 1]!))
        textEnd--;
      const line = text.slice(lineStart, lineEnd);
      inkEnd = lineStart + line.trimEnd().length;
      lineIndent = /^[ \t]*/.exec(line)![0].length;
      lastBreak = null;
    }
    if (state?.kind === 'pending') {
      const rest = text.slice(pos, lineEnd);
      const first = /\S/.exec(rest);
      if (!first) {
        output.push(rest);
        pos = lineEnd;
        continue;
      }
      const at = pos + first.index;
      if (
        !state.json &&
        lineIndent <= state.indent &&
        /^[\w.-]+\s*(?:=>|=|:)/.test(text.slice(at, lineEnd))
      ) {
        state = null;
        continue;
      }
      output.push(text.slice(pos, at));
      pos = at;
      const ch = text[pos]!;
      if (ch === '"' || ch === "'" || ch === '`')
        state = {
          ...state,
          kind: 'quote',
          delimiter: text.startsWith(ch.repeat(3), pos) ? ch.repeat(3) : ch,
          opened: false,
        };
      else if (ch === '{' || ch === '[')
        state = {
          ...state,
          kind: 'balanced',
          brackets: '',
          quote: '',
          opened: false,
        };
      else if (!state.json && lineIndent > state.indent)
        state = { ...state, kind: 'indent' };
      else {
        const end = state.json
          ? jsonValueEnd(text, pos, lineEnd)
          : privateKeyEnd(text, pos, lineEnd);
        hide(pos, end);
        state = null;
        continue;
      }
    }
    if (state?.kind === 'indent') {
      const line = text.slice(pos, lineEnd);
      if (state.emitted && line.trim() && lineIndent <= state.indent) {
        state = null;
        continue;
      }
      hide(pos, privateKeyEnd(text, pos, lineEnd));
      continue;
    }
    if (state?.kind === 'quote') {
      const start = pos,
        delimiter = state.delimiter!;
      let i = state.opened ? pos : pos + delimiter.length,
        done = false;
      for (; i < text.length; i++) {
        if (state.escaped) {
          state.escaped = false;
          continue;
        }
        if (text[i] === '\\') {
          state.escaped = true;
          continue;
        }
        if (text.startsWith(delimiter, i)) {
          i += delimiter.length;
          done = true;
          break;
        }
      }
      state.opened = true;
      hide(start, Math.min(i, text.length));
      if (done) state = null;
      continue;
    }
    if (state?.kind === 'balanced') {
      const start = pos;
      let i = pos,
        done = false;
      for (; i < text.length; i++) {
        const ch = text[i]!;
        if (state.comment) {
          if (state.comment === 'line' && ch === '\n')
            state.comment = undefined;
          else if (state.comment === 'block' && text.startsWith('*/', i)) {
            state.comment = undefined;
            i++;
          }
          continue;
        }
        if (state.quote) {
          if (state.escaped) state.escaped = false;
          else if (ch === '\\') state.escaped = true;
          else if (ch === state.quote) state.quote = '';
          continue;
        }
        if (
          (ch === '#' || text.startsWith('//', i)) &&
          (i > 0 ? /\s/.test(text[i - 1]!) : (state.commentBoundary ?? true))
        ) {
          state.comment = 'line';
          continue;
        }
        if (
          text.startsWith('/*', i) &&
          (i > 0 ? /\s/.test(text[i - 1]!) : (state.commentBoundary ?? true))
        ) {
          state.comment = 'block';
          i++;
          continue;
        }
        if (ch === '"' || ch === "'" || ch === '`') {
          state.quote = ch;
          continue;
        }
        if (ch === '{' || ch === '[') {
          state.brackets = (state.brackets ?? '') + ch;
          if (state.brackets.length > 128) {
            state.kind = 'opaque';
            i = text.length;
            break;
          }
        } else if (
          (ch === '}' && state.brackets?.endsWith('{')) ||
          (ch === ']' && state.brackets?.endsWith('['))
        ) {
          state.brackets = state.brackets!.slice(0, -1);
          if (!state.brackets) {
            i++;
            done = true;
            break;
          }
        }
      }
      state.commentBoundary = /\s/.test(text[i - 1] ?? '');
      hide(start, i);
      if (done) state = null;
      continue;
    }
    const line = text.slice(pos, lineEnd);
    if (skipJsonRecords && pos === lineStart) {
      try {
        JSON.parse(line);
        output.push(line);
        pos = lineEnd;
        continue;
      } catch {
        /* A plaintext line can open a continued value. */
      }
    }
    const fields = fieldPattern();
    let chosen: RegExpExecArray | null = null;
    for (let match = fields.exec(line); match; match = fields.exec(line)) {
      const name = match[2]!,
        separator = match[3]!;
      if (
        !sensitive.test(name) ||
        (!separator.trim() && !name.startsWith('--'))
      )
        continue;
      const value = line.slice(fields.lastIndex);
      if (
        !name.startsWith('--') &&
        (validator.test(value) ||
          (name.toLowerCase() === 'key' && /^id\b/.test(value)))
      )
        continue;
      chosen = match;
      break;
    }
    if (!chosen) {
      output.push(line);
      pos = lineEnd;
      continue;
    }
    const at = pos + chosen.index + chosen[0].length;
    const json = chosen[1] === '"' && chosen[3]!.includes(':');
    const base = { indent: lineIndent, json, emitted: false };
    if (at >= inkEnd) {
      output.push(text.slice(pos, lineEnd));
      pos = lineEnd;
      state = { ...base, kind: 'pending' };
      continue;
    }
    const ch = text[at]!;
    BLOCK_HEADER.lastIndex = at;
    const header = BLOCK_HEADER.test(text) ? BLOCK_HEADER.lastIndex : null;
    let block = header !== null && header >= textEnd;
    if (header !== null && text[header] === '#') {
      const line = text.slice(lineStart, textEnd);
      lastBreak ??=
        lineStart +
        Math.max(
          ...['\r', '\u2028', '\u2029'].map((end) => line.lastIndexOf(end)),
        );
      block = lastBreak < header;
    }
    const delimiter =
      ch === '"' || ch === "'" || ch === '`'
        ? text.startsWith(ch.repeat(3), at)
          ? ch.repeat(3)
          : ch
        : null;
    let unfinishedQuote = false;
    if (delimiter) {
      let escaped = false,
        closed = false;
      for (let i = at + delimiter.length; i < lineEnd; i++) {
        if (escaped) {
          escaped = false;
          continue;
        }
        if (text[i] === '\\') {
          escaped = true;
          continue;
        }
        if (text.startsWith(delimiter, i)) {
          closed = true;
          break;
        }
      }
      unfinishedQuote = !closed;
    }
    if (
      block ||
      (chosen[3]!.includes(':') &&
        !chosen[1] &&
        !delimiter &&
        ch !== '{' &&
        ch !== '[')
    ) {
      output.push(text.slice(pos, at));
      pos = at;
      state = { ...base, kind: 'indent' };
      hide(pos, privateKeyEnd(text, pos, lineEnd));
      continue;
    }
    if (delimiter && (json || unfinishedQuote || delimiter.length === 3)) {
      output.push(text.slice(pos, at));
      pos = at;
      state = { ...base, kind: 'quote', delimiter, opened: false };
      continue;
    }
    if (ch === '{' || ch === '[') {
      output.push(text.slice(pos, at));
      pos = at;
      state = { ...base, kind: 'balanced', brackets: '', quote: '' };
      continue;
    }
    if (json) {
      output.push(text.slice(pos, at));
      pos = at;
      state = { ...base, kind: 'pending' };
      hide(pos, jsonValueEnd(text, pos, lineEnd));
      state = null;
      continue;
    }
    // The ordinary single-line literal/CLI reader handles this value.
    output.push(text.slice(pos, at));
    pos = at;
  }
  return { text: output.join(''), state };
}
