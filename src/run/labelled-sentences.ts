/**
 * ABOUTME: Keeps the words of a sentence that follows `Auth:` or `Token:` in a run's shown text, which the rules for a
 * credential's name would hide to the end of its line, and masks each word in it that could be a value.
 */

const MARK = '[redacted]';
/** Stands for the colon of a label whose sentence is kept, so no rule for a credential's name reads it as one. */
const KEPT = '\uE000';

/**
 * A plain English label, then a space or a word joined to its colon (`npm run auth:setup`), and the rest of its line.
 * A header, a field or an option is none.
 */
const LABEL =
  /(?<=^|[ \t*(]|[`:](?=\w+:\w))([Aa]uth(?:entication)?|[Tt]okens?):(?:(\w[\w.:/@-]{0,99})([`*,;!?)]{0,4}))?(\*{0,2}[ \t]+)(\S[^\n]*)/gm;
const KEPT_LABEL = new RegExp(`(?<=uth|uthentication|okens?)${KEPT}`, 'g');

/** Words a sentence has every few words: none is in the word list that wallet recovery phrases are made of. */
const SMALL_WORD =
  /^\W*(?:a|an|and|are|as|at|be|by|for|from|in|is|it|its|of|on|or|the|to|with)\W*$/i;
/** The words of the shortest recovery phrase: a sentence has a small one sooner. */
const PHRASE = 12;

/** What starts a value that can span lines or a header's value, and a name whose value is on the next line. */
const CREDENTIAL =
  /^["'`[{]|^\W*(?:basic|digest|hmac|negotiate|ntlm)\b|\bbearer\b|-----BEGIN|[:=]\s*$/i;

/** A word of letters alone, a capital only at its start, in ordinary punctuation. */
const WORD = /^["'“‘(*`]*[A-Za-z][a-z]*(?:['’/-][a-z]+)*["'”’)*`.,;:!?…]*$/;
const PUNCTUATION = /^(?:[-–—&]|\[redacted\]["'”’)*`.,;:!?…]*)$/;
const LONGEST_WORD = 14;

const isWord = (text: string) =>
  WORD.test(text) && text.replace(/[^A-Za-z]/g, '').length <= LONGEST_WORD;

/**
 * The quotes and the brackets without a pair in a text, in order: later values are read by them, so masking a sentence
 * has to leave them as they are.
 */
const delimiters = (text: string) =>
  text
    .replace(/\[([^[\]{}]*)\]|\{([^[\]{}]*)\}/g, '$1$2')
    .replace(/[^"'`[\]{}]+/g, '');

/** Whether a quote in a text has no other to close it, so that a value may go on past its end. */
function unpaired(text: string): boolean {
  const marks = text
    .replace(/(?<=[A-Za-z])'(?=[A-Za-z])/g, '')
    .replace(/[^"'`\\]+/g, '');
  return (
    /\\["'`]/.test(marks) ||
    ['"', "'", '`'].some((quote) => marks.split(quote).length % 2 === 0)
  );
}

/** A word masked, with the quotes at its ends and one mark after them kept. */
function maskWord(word: string): string {
  const open = /^["'`]{0,2}/.exec(word)![0];
  const close = /["'`]{0,2}[.,;:]?$/.exec(word.slice(open.length))![0];
  return open + MARK + close;
}

/** Whether the next line with text after the line end `end` is indented more than `line`, as the rest of a value is. */
export function continuesDeeper(
  text: string,
  line: string,
  end: number,
): boolean {
  const space = /\s*/y;
  space.lastIndex = end;
  space.test(text);
  const ink = space.lastIndex;
  const start = text.lastIndexOf('\n', ink - 1) + 1;
  const indent = (of: string) => /^[ \t]*/.exec(of)![0].length;
  return (
    ink < text.length &&
    start > end &&
    indent(text.slice(start, ink)) > indent(line)
  );
}

/**
 * A text with each word masked that could be a value, or null where it is no sentence: it has fewer than three words,
 * none of them small, or too many in a row without one.
 */
function maskSentence(text: string): string | null {
  // Every other part is the space between two words.
  const parts = text.split(/(\s+)/);
  let words = 0;
  let sinceSmall = 0;
  let small = false;
  for (let i = 0; i < parts.length; i += 2) {
    const word = parts[i]!;
    if (!word || PUNCTUATION.test(word)) continue;
    if (!isWord(word)) {
      parts[i] = maskWord(word);
      continue;
    }
    words++;
    if (SMALL_WORD.test(word)) {
      small = true;
      sinceSmall = 0;
    } else if (++sinceSmall >= PHRASE) return null;
  }
  return small && words >= 3 ? parts.join('') : null;
}

/**
 * Marks each label before a sentence, for `restoreLabels`, and masks in that sentence what `redact` does, every word
 * that could be a value and a word joined to the label. Anything else after a label stays as it is, to be hidden whole,
 * and so does a line of JSON, one that holds a secret of the run's own, and one where a value may go on below.
 */
export function keepLabelledSentences(
  text: string,
  redact: (sentence: string) => string,
  holdsSecret: (line: string) => boolean,
): string {
  return text.replace(
    LABEL,
    (
      whole,
      label: string,
      joined: string | undefined,
      closing = '',
      space: string,
      rest: string,
      at: number,
    ) => {
      const end = at + whole.length;
      const start = text.lastIndexOf('\n', at - 1) + 1;
      const before = text.slice(start, at);
      const line = text.slice(start, end);
      if (
        /^\s*["'{[]/.test(line) ||
        unpaired(before + closing) ||
        unpaired(rest) ||
        CREDENTIAL.test(rest) ||
        (joined && CREDENTIAL.test(joined)) ||
        continuesDeeper(text, line, end) ||
        holdsSecret(line)
      )
        return whole;
      const sentence = maskSentence(redact(rest));
      return sentence === null || delimiters(sentence) !== delimiters(rest)
        ? whole
        : label + KEPT + (joined ? MARK : '') + closing + space + sentence;
    },
  );
}

/** Puts back the colon of every label `keepLabelledSentences` marked. */
export const restoreLabels = (text: string) => text.replace(KEPT_LABEL, ':');
