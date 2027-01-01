/**
 * ABOUTME: Finds the session values a run printed (a cookie, a login header, a session id, the body of a private key cut
 * short), so they can be masked by value in every file kept of it, as `writtenSecrets` finds the secrets a run wrote.
 * By value, so a transcript and a diff keep their structure; so only a value that reads as made up is taken, never a
 * short one or a word, which the files hold elsewhere for other reasons.
 */
import { redactModelProxyTokens } from './model-proxy-token';
import { looksRandom, maskSessionText } from './session-values';

const MARK = '[redacted]';

/** The most distinct values masked in one run's files: each is a pass over all of them. */
export const SESSION_SECRETS_LIMIT = 200;

const MIN_LENGTH = 12;

/** A header that carries a login, and its value to the end of its line or string. */
const HEADER =
  /\b(?:set-cookie|cookie|(?:proxy-)?authorization)["']?[ \t]{0,8}[:=][ \t]{0,8}["']?([^\r\n"'`\\]{12,8192})/gi;
/** A word of such a value: a cookie's, or a scheme's. */
const HEADER_WORD = /(?:^|[\s=,])([^\s=;,]{12,}={0,2})(?=$|[\s;,])/g;

/** A value that only stands in for a secret: a test key's, as the docs of many providers show one. */
const STAND_IN =
  /your|example|placeholder|change|replace|redacted|x{4}|dummy|sample|fake|mock|test|demo|[<>{}$*]|\.\.\./i;

/** What a package, an image or a commit is checked by. */
const DIGEST = /(?:^|@)(?:sha\d{1,3}|md5)[-:]/i;

/** A line that starts a private key and holds nothing after its label, as code that looks for the label does. */
const KEY_START =
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY(?: BLOCK)?-----[ \t]*(?=\r?\n|\\n|\\r\\n)/g;
/** What ends a line of a key, also in a string with the break written as an escape. */
const KEY_BREAK = /\r?\n|(?:\\r)?\\n/;
const KEY_LINE = /^[\s>+|-]*([A-Za-z0-9+/=]{20,100})\s*$/;
/** A line before a key's body: a field, such as `Proc-Type: 4,ENCRYPTED`, or none. */
const KEY_HEADER = /^[\s>+|-]*(?:[A-Z][A-Za-z-]{1,40}: .*)?$/;
/** How the body of a key starts in the formats it is written in, whose first line has little else that is random. */
const KEY_BODY = /^(?:M[CHI]|b3Blbn)/;

/** The names under which an agent's own records hold the id of its session, which its transcript is read by. */
const OWN_ID =
  /^(?:session|thread|conversation|response|message|request)_?id$/i;

const isSessionSecret = (value: string) =>
  value.length >= MIN_LENGTH &&
  !STAND_IN.test(value) &&
  !DIGEST.test(value) &&
  redactModelProxyTokens(value) === value &&
  looksRandom(value);

/** What JSON writes as an escape, or ends a string with: a value with one is taken in parts, so none is ever masked. */
const DELIMITER = /["'`\\\p{Cc}]+/u;

/** A value as written and, where it is encoded for an address, as it reads: whole, or its parts between delimiters. */
function forms(value: string): string[] {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    // It is no encoded address.
  }
  return [value, decoded].flatMap((form) => form.split(DELIMITER));
}

function textValues(text: string, found: Set<string>) {
  const take = (value: string) => {
    for (const form of forms(value.trim()))
      if (isSessionSecret(form)) found.add(form);
  };
  maskSessionText(text, (value) => {
    take(value);
    return MARK;
  });
  for (const [, value] of text.matchAll(HEADER))
    for (const [, word] of value!.matchAll(HEADER_WORD)) take(word!);
  for (const start of text.matchAll(KEY_START))
    for (const line of keyBody(
      text.slice(start.index + start[0].length, start.index + 8192),
    ))
      found.add(line);
}

/** The lines of a private key's body, up to the first that is none; no lines where they read as names in code. */
function keyBody(text: string): string[] {
  const lines = text.split(KEY_BREAK).slice(1);
  const start = lines.findIndex((line) => !KEY_HEADER.test(line));
  const body: string[] = [];
  for (const line of start < 0 ? [] : lines.slice(start)) {
    const part = KEY_LINE.exec(line)?.[1];
    if (!part) break;
    body.push(part);
  }
  return body.some((line) => KEY_BODY.test(line) || looksRandom(line))
    ? body
    : [];
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Reads every string a record holds, and notes the ids of the agent's own session in `own`. */
function recordValues(root: unknown, found: Set<string>, own: Set<string>) {
  // A list of what is left, not recursion: JSON nests as deep as its text is long.
  const left = [root];
  while (left.length) {
    const value = left.pop();
    if (typeof value === 'string') textValues(value, found);
    else if (Array.isArray(value)) for (const item of value) left.push(item);
    else if (value && typeof value === 'object')
      for (const [name, item] of Object.entries(value)) {
        if (typeof item === 'string' && OWN_ID.test(name)) own.add(item);
        left.push(item);
      }
  }
}

/**
 * Every session value the texts print, as written and decoded. A JSON document, or each JSON line, is read as it is,
 * for the cookies it lists, and then string by string. `keep` holds what a reader has to find again, such as the value
 * an agent saw in place of a test key.
 */
export function sessionSecrets(
  texts: Iterable<string>,
  keep: readonly string[] = [],
): string[] {
  const found = new Set<string>();
  const own = new Set(keep);
  for (const text of texts) {
    textValues(text, found);
    const whole = parsed(text);
    if (whole !== undefined) recordValues(whole, found, own);
    else
      for (const line of text.split('\n'))
        if (line.trimStart().startsWith('{'))
          recordValues(parsed(line), found, own);
  }
  return [...found].filter((value) => !own.has(value));
}

/** Whether a text is JSON, or starts with a line of it, so that a backslash in it starts an escape. */
const isJson = (text: string) =>
  parsed(text) !== undefined ||
  typeof parsed(text.slice(0, text.search(/\n|$/))) === 'object';

/**
 * A text with every one of `values` masked, in their order. In JSON, not where a value's first letter ends an escape:
 * after a line break written as `\\n`, the `n` is the break's, and the rest is no value.
 */
function hideValues(text: string, values: readonly string[]): string {
  const json = isJson(text);
  return values.reduce(
    (out, value) =>
      json && /^[bfnrtu]/.test(value)
        ? out.replaceAll(value, (whole, at: number) => {
            let start = at;
            while (out[start - 1] === '\\') start--;
            return (at - start) % 2 ? whole : MARK;
          })
        : out.split(value).join(MARK),
    text,
  );
}

/**
 * Masks the session values a run printed in every file kept of it, the longest first. Past
 * `SESSION_SECRETS_LIMIT` the files are given back as they are, as code in the sandbox can print thousands; `found` says
 * how many there were. `redact` masks the same values in any other text of the run.
 */
export function maskSessionSecrets<T extends Partial<Record<string, string>>>(
  artifacts: T,
  keep: readonly string[] = [],
): { artifacts: T; found: number; redact: (text: string) => string } {
  const values = sessionSecrets(
    Object.values(artifacts).filter((text) => text !== undefined),
    keep,
  );
  if (!values.length || values.length > SESSION_SECRETS_LIMIT)
    return { artifacts, found: values.length, redact: (text) => text };
  values.sort((a, b) => b.length - a.length);
  const redact = (text: string) => hideValues(text, values);
  return {
    artifacts: Object.fromEntries(
      Object.entries(artifacts).map(([name, text]) => [
        name,
        text === undefined ? text : redact(text),
      ]),
    ) as T,
    found: values.length,
    redact,
  };
}
