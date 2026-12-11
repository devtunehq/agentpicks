/**
 * ABOUTME: What handles a test key's value (spec 53), shared by the self-run relay and DevTune's hosted relay: the
 * placeholder an agent sees in place of a key (§3.2), the swap of a placeholder for its key in the header a key
 * names, and the scrub of a key from what an API sends back. Only `node:crypto` among Node's built-ins, for the
 * placeholder's random characters; the rules a setup's schema reads are `test-keys.ts`'s.
 */
import { randomInt } from 'node:crypto';

import type { TestKeyForm } from './test-keys';

const PLACEHOLDER_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Random characters from `PLACEHOLDER_ALPHABET`. */
function randomChars(length: number): string {
  let out = '';
  for (let i = 0; i < length; i++)
    out += PLACEHOLDER_ALPHABET[randomInt(PLACEHOLDER_ALPHABET.length)];
  return out;
}

/** How long a placeholder is when there is no key to copy the shape of. */
const UNSET_PLACEHOLDER_LENGTH = 32;

/**
 * The value the agent sees in place of `key` (§3.2): the key's prefix up to and including its last `_` or `-` in its
 * first 12 characters, so an SDK that checks a key's shape (`re_`, `sk_test_`) takes it, then random characters to
 * the key's length. Never the key itself. With no key (one missing where the run runs), 32 random characters.
 */
export function testKeyPlaceholder(key?: string | null): string {
  if (!key) return randomChars(UNSET_PLACEHOLDER_LENGTH);
  const head = key.slice(0, 12);
  const cut = Math.max(head.lastIndexOf('_'), head.lastIndexOf('-')) + 1;
  // A prefix that leaves almost nothing random would make the placeholder guessable from the key, or the key itself.
  const prefix = key.length - cut >= 8 ? key.slice(0, cut) : '';
  let placeholder: string;
  do placeholder = prefix + randomChars(key.length - prefix.length);
  while (placeholder === key);
  return placeholder;
}

/** `text`'s UTF-8 bytes as a binary string, one character per byte, as `btoa` takes them. */
function utf8Binary(text: string): string {
  return String.fromCharCode(...new TextEncoder().encode(text));
}

/** A binary string's bytes read as UTF-8. */
function binaryUtf8(binary: string): string {
  return new TextDecoder().decode(
    Uint8Array.from(binary, (char) => char.charCodeAt(0)),
  );
}

/** `atob` that returns null for text it can't decode. */
function decodeBase64(text: string): string | null {
  try {
    return atob(text);
  } catch {
    return null;
  }
}

/**
 * The header value with the key in place of its placeholder, when the value carries the placeholder in the key's
 * form (§2.3 step 4): `Bearer <placeholder>`, the bare placeholder, or `Basic <base64>` whose decoded credentials hold
 * it, as the user, the password or within either, since some APIs take the key as the password. Only an exact match
 * of the placeholder is swapped. `swapped` false leaves the value as it was.
 */
export function swapTestKey(
  value: string,
  slot: { form: TestKeyForm; placeholder: string; key: string },
): { value: string; swapped: boolean } {
  const { form, placeholder, key } = slot;
  const unchanged = { value, swapped: false };
  if (form === 'bare')
    return value.trim() === placeholder
      ? { value: value.replace(placeholder, () => key), swapped: true }
      : unchanged;
  const scheme = form === 'bearer' ? 'Bearer' : 'Basic';
  const match = new RegExp(`^(\\s*${scheme}\\s+)(\\S+)(\\s*)$`, 'i').exec(
    value,
  );
  if (!match) return unchanged;
  const [, head = '', token = '', tail = ''] = match;
  if (form === 'bearer')
    return token === placeholder
      ? { value: `${head}${key}${tail}`, swapped: true }
      : unchanged;
  const decoded = decodeBase64(token);
  if (decoded === null) return unchanged;
  const credentials = binaryUtf8(decoded);
  if (!credentials.includes(placeholder)) return unchanged;
  const swapped = btoa(
    utf8Binary(credentials.replaceAll(placeholder, () => key)),
  );
  return { value: `${head}${swapped}${tail}`, swapped: true };
}

/**
 * Runs of base64 or base64url characters, with any padding, where an encoded key can sit; a `/` may be written `\/`,
 * as some JSON encoders write it.
 */
const BASE64_RUN = /(?:[A-Za-z0-9+/_-]|\\\/)+={0,2}/g;

/**
 * `token` with every copy of `key` in its base64 or base64url decoding replaced by `placeholder`, encoded as it was;
 * null when its decoding holds no key. A token is tried from each of its first four characters, since a run of
 * base64 characters can start before the encoded value does.
 */
function scrubBase64Token(
  token: string,
  key: string,
  placeholder: string,
): string | null {
  const urlSafe = /[-_]/.test(token);
  const keyBytes = utf8Binary(key);
  const placeholderBytes = utf8Binary(placeholder);
  for (let start = 0; start < Math.min(4, token.length); start++) {
    const rest = token.slice(start);
    const padding = /=*$/.exec(rest)![0];
    const body = rest.slice(0, rest.length - padding.length);
    // A length one past a multiple of four can't be base64; its last character is left as it is.
    const usable = body.length % 4 === 1 ? body.slice(0, -1) : body;
    const decoded = decodeBase64(
      urlSafe ? usable.replaceAll('-', '+').replaceAll('_', '/') : usable,
    );
    if (decoded === null || !decoded.includes(keyBytes)) continue;
    let encoded = btoa(decoded.replaceAll(keyBytes, () => placeholderBytes));
    if (urlSafe) encoded = encoded.replaceAll('+', '-').replaceAll('/', '_');
    return `${token.slice(0, start)}${encoded.replace(/=+$/, '')}${body.slice(usable.length)}${padding}`;
  }
  return null;
}

/** `char` as a pattern that matches it literally. */
const literal = (char: string) =>
  char.replace(/[.*+?^${}()|[\]\\/-]/g, (special) => `\\${special}`);

/**
 * A pattern for `text` as a JSON encoder may write it inside a string: each character but an ASCII letter or digit as
 * itself or as a `\uXXXX` escape in either case of hex, and `"`, `\` and `/` as a backslash escape too.
 */
function jsonEscapedText(text: string): RegExp {
  const parts = [...text].map((char) => {
    if (/^[A-Za-z0-9]$/.test(char)) return char;
    const hex = [...char.charCodeAt(0).toString(16).padStart(4, '0')]
      .map((digit) =>
        /[a-f]/.test(digit) ? `[${digit}${digit.toUpperCase()}]` : digit,
      )
      .join('');
    const forms = [
      literal(char),
      `\\\\u${hex}`,
      ...('"\\/'.includes(char) ? [`\\\\${literal(char)}`] : []),
    ];
    return `(?:${forms.join('|')})`;
  });
  return new RegExp(parts.join(''), 'g');
}

/**
 * A pattern for `key` as it is or percent-encoded by any encoder: each character but an ASCII letter or digit as
 * itself or as its UTF-8 bytes' escapes, in either case of hex (`%2F`, `%2f`), and a space as `+` too.
 */
function percentEncodedKey(key: string): RegExp {
  const hex = (byte: number) =>
    `%${[...byte.toString(16).toUpperCase().padStart(2, '0')]
      .map((digit) =>
        /[A-F]/.test(digit) ? `[${digit}${digit.toLowerCase()}]` : digit,
      )
      .join('')}`;
  const parts = [...key].map((char) => {
    if (/^[A-Za-z0-9]$/.test(char)) return char;
    const forms = [
      literal(char),
      [...new TextEncoder().encode(char)].map(hex).join(''),
      ...(char === ' ' ? ['\\+'] : []),
    ];
    return `(?:${forms.join('|')})`;
  });
  return new RegExp(parts.join(''), 'g');
}

/**
 * `text` with every key replaced by its placeholder (§2.3 step 5): the key as it is, percent-encoded by any encoder
 * (each escape's hex in either case), escaped inside a JSON string (`\"`, `\\`, `\/`, `\uXXXX`), and inside any base64 or
 * base64url run, `\/` escapes included, that decodes to bytes holding it, so an API that echoes the header it was sent
 * (`Basic base64(user:key)`), raw or JSON-serialized, hands the agent the placeholder. Keys with no
 * value are skipped. Every replacement is a function, so a `$` in a key or placeholder is never read as a pattern.
 */
export function scrubTestKeys(
  text: string,
  keys: readonly { key: string; placeholder: string }[],
): string {
  let out = text;
  for (const { key, placeholder } of keys) {
    if (!key) continue;
    const encodedPlaceholder = encodeURIComponent(placeholder);
    out = out.replace(percentEncodedKey(key), (found) =>
      found === key ? placeholder : encodedPlaceholder,
    );
    const jsonPlaceholder = JSON.stringify(placeholder).slice(1, -1);
    out = out.replace(jsonEscapedText(key), (found) =>
      found === key ? placeholder : jsonPlaceholder,
    );
    const shortest = Math.floor((utf8Binary(key).length * 4) / 3);
    out = out.replace(BASE64_RUN, (token) => {
      if (token.length < shortest) return token;
      // A run a JSON encoder wrote with `\/` is read with `/`, and written back the way it came.
      const escaped = token.includes('\\/');
      const scrubbed = scrubBase64Token(
        escaped ? token.replaceAll('\\/', '/') : token,
        key,
        placeholder,
      );
      if (scrubbed === null) return token;
      return escaped ? scrubbed.replaceAll('/', '\\/') : scrubbed;
    });
  }
  return out;
}
