/**
 * ABOUTME: Masks the value of a session in a run's text, and keeps its name: a cookie as curl, wget, a browser tool or a
 * program prints it, and a field named like a session id. Headers printed as `Cookie: …` and names that hold a word such
 * as `token` are `createTraceRedactor`'s own.
 */
import { optionValueEnd } from './quoted-values';

const MARK = '[redacted]';

/** A value read from elsewhere (`${token}`, `$SID`, `<your-cookie>`), which a reader needs and which holds no secret. */
const REFERENCE = /^[$<{(]|\$\{|\{\{/;
const isSecret = (value: string) =>
  !REFERENCE.test(value) && !value.startsWith(MARK);
/** What stands in a text for a value it loses. */
type Mark = (value: string) => string;
const masked: Mark = () => MARK;

/** What only looks made up: an address, a date, a pointer, and the ids Twilio and Stripe give what they store. */
const KNOWN_FORM =
  /^(?:[a-z]+:\/\/|\d{4}-\d\d-\d\dT|0x|[A-Z]{2}[0-9a-f]{32}$|cs_(?:test|live)_)/;

/** The share of letters that are vowels in a word of a made-up value, well below what words or names in code have. */
const FEW_VOWELS = 0.27;
/** The same where a digit sits between letters, which a word seldom has. */
const FEW_VOWELS_AROUND_DIGITS = 0.34;

/** Whether an unbroken word is letters at random: its vowels are too few. */
function fewVowels(word: string): boolean {
  if (word.length < 24 && !/\d/.test(word)) return false;
  const letters = word.replace(/\d/g, '');
  const vowels = letters.match(/[aeiou]/gi)?.length ?? 0;
  return (
    vowels <
    letters.length *
      (/[a-z]\d+[a-z]/i.test(word) ? FEW_VOWELS_AROUND_DIGITS : FEW_VOWELS)
  );
}

/**
 * Whether a value reads as one a program made up, and not as words, a version or a name in code. It changes between
 * letters and digits, or from lower to upper case, at a quarter of its characters or more, where `createSession2` does
 * at its words only; or it is a long word with few vowels. A long hexadecimal value can do neither, so any is taken.
 * Of made-up ids of 22 characters or more in hexadecimal, base32, base36, base62 and base64, 3% at most read as words.
 * A short one does more often, and one of letters in one case often does.
 */
export function looksRandom(value: string): boolean {
  if (KNOWN_FORM.test(value)) return false;
  const start = value.slice(0, 256);
  const made = start.replace(/[^A-Za-z0-9]/g, '');
  if (made.length < 12 || !/[A-Za-z]/.test(made)) return false;
  if (/^[0-9a-f]{16,}$/i.test(made) && /\d/.test(made)) return true;
  const changes = made.match(
    /[A-Za-z](?=\d)|\d(?=[A-Za-z])|[a-z](?=[A-Z])/g,
  )?.length;
  return (
    (changes ?? 0) > made.length / 4 ||
    (start.match(/[A-Za-z0-9]{16,}/g) ?? []).some(fewVowels)
  );
}

/** What separates the columns of a cookie file, also where the text shows a tab as `\t` or `^I`. */
const GAP = String.raw`(?:[ \t]|\\t|\^I){1,64}`;
/** A line of the cookie file curl and wget write, from its second column. The value is its last, to the line's end. */
const COOKIE_FILE = new RegExp(
  String.raw`((?:TRUE|FALSE)${GAP}\/[^\s\\^]{0,1024}${GAP}(?:TRUE|FALSE)${GAP}\d{1,20}${GAP}[^\s\\^]{1,1024}${GAP}(?:"(?=[^\s"'\\,)\]}]))?)([^\s\\"'][^\r\n\\"']*)`,
  'g',
);

/** What curl -v says of a cookie it keeps, and how Python's `http.cookiejar` prints one. */
const TOLD_COOKIE =
  /(\b(?:Added|Replaced|Expired) cookie [^\s="]{1,256}="|<Cookie [^\s=>]{1,256}=)([^\s">]+)(?="? for )/g;

/** Each `name=value` of a cookie list, its value masked. */
const hideCookies = (cookies: string, mark: Mark) =>
  cookies.replace(
    /((?:^|[;"'])\s{0,8}[^\s=;"'\\]{1,256}=)([^;"'\\]+)/g,
    (whole, name: string, value: string) =>
      isSecret(value) ? name + mark(value) : whole,
  );

/** curl's `-b`, alone or after options that take no value (`-sb`), and what is attached to it. */
const COOKIE_OPTION = /^-[sSkLivfgGINOJnq#0-6]{0,12}b(?==?([\s\S]*))/;
/** The same in a list of arguments in source: `['curl', '-b', 'sid=…']`. */
const LISTED_ARGUMENT =
  /((["'])(?:-[\w#]{0,12}b|--cookie)\2,\s{0,8}["'])([^"'\\\s=;]{1,256}=[^"'\\\r\n]+)/g;
/** How far before its `-b` curl can be named, in the list or, as Node takes it, before it. */
const MAX_LIST = 1024;
const SPACE = /(?:[ \t]|\\\r?\n)*/y;

/** Masks the cookies each curl command sends with `-b`, reading the command word by word as a shell does. */
function hideCurlCookies(text: string, mark: Mark): string {
  const curl = /\bcurl(?:\.exe)?(?=[ \t])/g;
  let out = '';
  let end = 0;
  for (let found = curl.exec(text); found; found = curl.exec(text)) {
    let at = curl.lastIndex;
    let asked = false;
    for (;;) {
      SPACE.lastIndex = at;
      SPACE.test(text);
      const start = SPACE.lastIndex;
      at = optionValueEnd(text, start);
      if (at === start) break;
      const word = text.slice(start, at);
      const attached: RegExpExecArray | null = asked
        ? null
        : COOKIE_OPTION.exec(word);
      if (asked || attached?.[1]) {
        const cookies = asked ? word : attached![1]!;
        out +=
          text.slice(end, at - cookies.length) + hideCookies(cookies, mark);
        end = at;
      }
      asked = attached !== null && !attached[1];
    }
    curl.lastIndex = at;
  }
  return out + text.slice(end);
}

/** An attribute after a cookie's `name=value`. */
const ATTRIBUTE = String.raw`;[ \t]{0,8}(?:path=\/|domain=|expires=|max-age=|samesite=|priority=|httponly\b|secure\b|partitioned\b)`;
const COOKIE_ATTRIBUTE = new RegExp(ATTRIBUTE, 'gi');
const TWO_ATTRIBUTES = new RegExp(
  `${ATTRIBUTE}[^;\r\n]{0,256}${ATTRIBUTE}`,
  'iy',
);
const ATTRIBUTE_NAME = /^(?:path|domain|expires|max-age|samesite|priority)$/i;
/** The longest cookie a browser keeps, name and value. */
const MAX_COOKIE = 4096;

/** Masks the value before a cookie's attributes: any before two or more, and a random one before one. */
function hideBeforeAttributes(text: string, mark: Mark): string {
  let out = '';
  let end = 0;
  for (const { index } of text.matchAll(COOKIE_ATTRIBUTE)) {
    // Read back from the attribute, so a long text is read once.
    const stop = text[index - 1] === '"' ? index - 1 : index;
    const first = Math.max(end, index - MAX_COOKIE);
    let start = stop;
    while (start > first && !/[\s;"'`,]/.test(text[start - 1]!)) start--;
    let nameEnd = start + text.slice(start, stop).indexOf('=');
    if (stop < index && text[start - 1] === '"' && text[start - 2] === '=') {
      nameEnd = start - 2;
      start = nameEnd;
      while (start > first && !/[\s;"'`,]/.test(text[start - 1]!)) start--;
    }
    if (nameEnd <= start) continue;
    const at = text[nameEnd + 1] === '"' ? nameEnd + 2 : nameEnd + 1;
    const value = text.slice(at, stop);
    TWO_ATTRIBUTES.lastIndex = index;
    if (
      !value ||
      ATTRIBUTE_NAME.test(text.slice(start, nameEnd)) ||
      !isSecret(value) ||
      !(looksRandom(value) || TWO_ATTRIBUTES.test(text))
    )
      continue;
    out += text.slice(end, at) + mark(value);
    end = stop;
  }
  return out + text.slice(end);
}

/** What can surround a name in JSON, in source, or in either of them quoted again. */
const QUOTE = String.raw`(?:\\{0,7}["'])?`;
const IS = String.raw`[ \t]{0,8}(?:={1,3}|:)>?[ \t]{0,8}`;
const SESSION = String.raw`(?:sess(?:ion)?(?:[ _-]?id)?(?:\.sig)?|(?<![A-Za-z0-9])sid)`;
const SESSION_NAME = new RegExp(`${SESSION}$`, 'i');
const SESSION_FIELD = new RegExp(
  String.raw`(${SESSION}${QUOTE}\]?${IS}(?:\{\s{0,64}${QUOTE}id${QUOTE}${IS})?${QUOTE})([^\s"'\\,;&:{}<>()[\]` +
    '`' +
    String.raw`][^\s"'\\,;&{}<>()[\]` +
    '`]{11,})(\\(?)',
  'gi',
);

/** A `name` field and its value, as a browser tool or a program lists a cookie, a header or a stored item. */
const NAME_FIELD = new RegExp(
  String.raw`(?<![\w.-])name${QUOTE}${IS}${QUOTE}([^\s"'\\,;{}]{1,256})`,
  'g',
);
const VALUE_FIELD = new RegExp(
  String.raw`((?<![\w.-])value${QUOTE}${IS})(\\{0,7}["'])?`,
);
/** How far after a cookie's name its value can start, and how much is read of a value and of its item after it. */
const MAX_BETWEEN = 1024;
const MAX_ITEM = 8192;
const COOKIE_FIELDS =
  /\b(?:http_?only|same_?site)\b|\bdomain\b[\s\S]*\bpath\b|\bpath\b[\s\S]*\bdomain\b/i;
const HEADER = /^(?:set-cookie|cookie|(?:proxy-)?authorization)$/i;
const CREDENTIAL_NAME =
  /token|secret|(?<![A-Za-z])(?:auth|csrf|xsrf|jwt)(?![A-Za-z0-9])/i;
/** What else an item with only a name and a value holds: the address Playwright takes a cookie for. */
const PLAIN_FIELDS = new Set(['name', 'value', 'url']);
/** An environment variable, which a list of a name and a value often holds too. */
const ENVIRONMENT_NAME = /^[A-Z][A-Z0-9_]*$/;

/**
 * Whether a listed item's value is a session's: any of a header that carries one or of a cookie, and a random one under
 * a name such as `session` or in an item with a name and a value alone, as Next.js lists cookies. A `bare` value, in
 * neither quotes nor a header's line, may be a name in code, so only a random one is.
 */
function isListedSecret(
  name: string,
  value: string,
  fields: string[],
  bare = false,
) {
  if (!isSecret(value)) return false;
  if (!bare && (HEADER.test(name) || COOKIE_FIELDS.test(fields.join(' '))))
    return true;
  return (
    (HEADER.test(name) ||
      SESSION_NAME.test(name) ||
      CREDENTIAL_NAME.test(name) ||
      COOKIE_FIELDS.test(fields.join(' ')) ||
      (!ENVIRONMENT_NAME.test(name) &&
        fields.length > 0 &&
        fields.every((field) => PLAIN_FIELDS.has(field)))) &&
    looksRandom(value)
  );
}

const FIELD = new RegExp(
  String.raw`(?:^|[,{(\s])${QUOTE}([A-Za-z_]{1,64})${QUOTE}\s{0,8}[:=](?!\/\/)`,
  'g',
);
/** The names of the fields an item's text holds: `name:` or `name=`, and not the scheme of an address. */
const fieldsOf = (item: string) =>
  [...item.matchAll(FIELD)].map((field) => field[1]!);

function hideListed(text: string, mark: Mark): string {
  let out = '';
  let end = 0;
  for (const name of text.matchAll(NAME_FIELD)) {
    const from = name.index + name[0].length;
    if (from < end) continue;
    const near = text.slice(from, from + MAX_BETWEEN);
    const value = VALUE_FIELD.exec(near);
    // The value of this item, not of the next one.
    if (!value || /[{}()]|(?<![\w.-])name\b/.test(near.slice(0, value.index)))
      continue;
    const at = from + value.index + value[0].length;
    const rest = text.slice(at, at + MAX_ITEM);
    const before = text.slice(Math.max(0, name.index - 256), name.index);
    const open = /[{(][^{}()]*$/.exec(before)?.[0];
    // Without a bracket it is YAML: a header's value is the rest of its line.
    const header = open === undefined && HEADER.test(name[1]!);
    const written = (
      value[2] || header ? /^[^"'\\\r\n]+/ : /^[^\s"'`\\,;{}<>()[\]]+/
    ).exec(rest)?.[0];
    // A call in source is no value.
    if (!written || (!value[2] && !header && rest[written.length] === '('))
      continue;
    // To the item's own end, or the next one's name.
    const after = rest
      .slice(written.length, written.length + MAX_BETWEEN)
      .split(
        open === undefined
          ? /\n\s*(?:-|\n)|(?<![\w.-])name\b/
          : /[{}()]|(?<![\w.-])name\b/,
        1,
      )[0]!;
    // YAML names no cookie by its name and value alone.
    const fields = fieldsOf(
      open === undefined
        ? after
        : open + text.slice(name.index, at) + written + after,
    );
    if (!isListedSecret(name[1]!, written, fields, !value[2] && !header))
      continue;
    out += text.slice(end, at) + mark(written);
    end = at + written.length;
  }
  return out + text.slice(end);
}

/** Masks the session values in a text, each as `mark` writes it. */
export function maskSessionText(text: string, mark: Mark = masked): string {
  const hide = (before: string, value: string, after = '') =>
    before + (isSecret(value) ? mark(value) : value) + after;
  return hideListed(
    hideBeforeAttributes(
      hideCurlCookies(
        text.replace(COOKIE_FILE, (_whole, before: string, value: string) =>
          // `cat -A` ends the line with a `$`.
          before.includes('^I') && value.endsWith('$')
            ? hide(before, value.slice(0, -1), '$')
            : hide(before, value),
        ),
        mark,
      ),
      mark,
    ),
    mark,
  )
    .replace(
      LISTED_ARGUMENT,
      (
        whole,
        before: string,
        _quote: string,
        cookies: string,
        at: number,
        all: string,
      ) => {
        const list = all.slice(Math.max(0, at - MAX_LIST), at);
        return /curl(?:\.exe)?["']/.test(list.slice(list.lastIndexOf(')') + 1))
          ? before + hideCookies(cookies, mark)
          : whole;
      },
    )
    .replace(
      TOLD_COOKIE,
      (_whole, before: string, value: string) => before + mark(value),
    )
    .replace(
      SESSION_FIELD,
      (whole, before: string, value: string, call: string) =>
        !call && looksRandom(value) ? before + mark(value) : whole,
    );
}

/** Masks the cookies among a curl command's arguments: `['curl', '-b', 'sid=…']`. */
export function maskCookieArgument(argument: string, previous: unknown) {
  if (typeof previous === 'string' && COOKIE_OPTION.exec(previous)?.[1] === '')
    return hideCookies(argument, masked);
  const attached = COOKIE_OPTION.exec(argument)?.[1];
  return attached
    ? argument.slice(0, -attached.length) + hideCookies(attached, masked)
    : argument;
}

/** Masks the session values a decoded object holds as its own fields. Its other values are its caller's to read. */
export function maskSessionFields(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const { name, value } = record;
  const listed =
    typeof name === 'string' &&
    typeof value === 'string' &&
    isListedSecret(name, value, Object.keys(record));
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => {
      if (listed && key === 'value') return [key, MARK];
      if (!SESSION_NAME.test(key)) return [key, item];
      if (typeof item === 'string')
        return [key, looksRandom(item) ? MARK : item];
      const id = (item as { id?: unknown } | null)?.id;
      return typeof id === 'string' && looksRandom(id)
        ? [key, { ...(item as object), id: MARK }]
        : [key, item];
    }),
  );
}
