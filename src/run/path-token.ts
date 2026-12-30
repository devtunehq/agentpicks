/**
 * ABOUTME: Tells a key or token in a web address's path from the name of a page, a package or a file, by its look alone.
 * It can't tell a short code, or words joined by dashes, from a page's name.
 */

/** What keys with a known shape start with, long enough where a page's name can start so too, and an id some services take as the only key. */
const KNOWN =
  /(?<![a-z0-9])(?:sk-(?=[a-z_-]{0,15}\d)[a-z0-9_-]{16}|[sp]k_(?:test|live)_|gh[pousr]_[a-z0-9]{6}|github_pat_|xox[abprs]-[a-z0-9-]{6}|a[ks]ia[0-9a-z]{12}|whsec_|re_[a-z0-9]{4,}_[a-z0-9]{16}|glpat-|aiza[a-z0-9_-]{6}|npm_[a-z0-9]{20}|eyj[a-z0-9_-]{6}|apm1\.)|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;

/** Characters keys are made of, long enough to be one. */
const KEY_LENGTH = /[A-Za-z0-9_-]{16,}/g;

/** Whether a part gives a name a value, or holds a login before a host. */
const isNamed = (text: string) =>
  /=./.test(text) ||
  (text.includes(':') && text.lastIndexOf('@') > text.indexOf(':'));

/**
 * Whether `text` reads as random characters rather than a name, a version or a date. Names in code change case and carry a
 * number too, so a key is told by how often it changes between lower case, upper case and digits. Measured on random
 * keys and on this repo's code: it misses 1.5% of 32-character base62 keys and 8% of 20, up to 16% of base32 ones, and
 * hides about 1 long name in 1,000.
 */
function looksRandom(text: string): boolean {
  const words = text.split(/[_-]+/);
  // `qwen3-next-80b-a3b`, `gpt-5-mini-2025-08-07`; an id such as a UUID has a longer part.
  if (words.length > 2 && words.every((word) => word.length <= 10))
    return false;
  const kinds = words
    .join('')
    .replace(/[a-z]/g, 'a')
    .replace(/[A-Z]/g, 'A')
    .replace(/\d/g, '0');
  const parts = kinds.match(/a+|A+|0+/g) ?? [];
  const changes = (parts.length - 1) / (kinds.length - 1);
  const numbers = parts.filter((part) => part[0] === '0').length;
  if (numbers > 1) return changes >= 0.2;
  return numbers === 1 && changes >= (/0a/.test(kinds) ? 0.4 : 0.55);
}

/** `text` with every part `looksRandom` picks out put through `hide`. */
export const replaceRandom = (text: string, hide: string) =>
  text.replace(KEY_LENGTH, (word) => (looksRandom(word) ? hide : word));

/** Letters alone that change case more often than words written together do, or run on for longer than a word. */
const isLetterKey = (word: string) =>
  /^(?:[a-z]{21,}|[A-Z]{21,})$/.test(word) ||
  (/^[A-Za-z]{16,}$/.test(word) &&
    (word.match(/[A-Z]+[a-z]*|[a-z]+/g)?.length ?? 0) > word.length / 4);

/** What a mask left of a part: hidden already, though the hash some keep looks like a key itself. */
const MASKED = /^\[redacted(?:-[0-9a-f]{8,12})?\]$/;

/** Whether one part of a path, between two slashes, could let in whoever has it. */
export function isPathToken(part: string): boolean {
  if (MASKED.test(part)) return false;
  let text = part;
  try {
    text = decodeURIComponent(part);
  } catch {
    // Not encoded, so it is read as it is.
  }
  return (
    KNOWN.test(text) ||
    isNamed(text) ||
    replaceRandom(text, '') !== text ||
    text
      .split(/[^A-Za-z0-9]+/)
      .some(
        (word) => isLetterKey(word) || (word.length >= 24 && /\d/.test(word)),
      )
  );
}
