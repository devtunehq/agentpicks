/**
 * ABOUTME: Where an unpublished npm package may hold a credential its published version doesn't, by the pinned gitleaks
 * ABOUTME: signatures. It names the file and line, never the value, and can miss one.
 */
import { RE2JS } from 're2js';

import { type PackageArchive, PackageArchiveError } from './package-archive';
import { fieldHead } from './trace-redaction';
import { GITLEAKS_RULES } from './trace-rules.generated';

export interface SecretPlace {
  file: string;
  line: number;
}

/** What a credential's value is written in. */
const VALUE = /[\w+/=~.-]{14}[\w+/=~.-]*/g;
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[\w+/=\\]{16}/g;
/** How much is read before a value, for the name of its field, and of the value itself. */
const BEFORE = 120;
const WITHIN = 4000;
const MOST_PLACES = 20;

/**
 * The most work one package's scan may take, in nanoseconds by the costs below. 41 MB of ordinary code takes three
 * quarters of it, and a 150 KB upload can unpack to text that would otherwise take half an hour.
 */
const MOST_WORK = 3e9;
/** What each step costs at about its slowest, for text written to slow it down. */
const COST = {
  /** A character of a file, read for its values and for every keyword. */
  text: 25,
  /** A keyword found. */
  keyword: 100,
  /** A value. */
  value: 150,
  /** A character of a value's window, tested for one of `NEEDS`. */
  need: 8,
  /** The same for a field's name and what must follow it. */
  fieldNeed: 45,
  /** A character of a window, read by a rule. */
  rule: 450,
  /** The same for `kubernetes-secret-yaml`, which tries several hundred characters from every place. */
  kubernetes: 2700,
  /** A published byte, searched for a value's start. */
  published: 4,
  /** Starting a search of a published file, and comparing what it finds with the whole value. */
  search: 200,
  /** A character of the value, compared. */
  compared: 0.1,
};
type Rule = (typeof GITLEAKS_RULES)[number];
/** Part of every match of a rule whose keyword is common in code, or that is slow: a window without it needs no run. */
const NEEDS: Partial<Record<Rule['id'], RegExp>> = {
  jwt: /\bey[a-zA-Z0-9]{17}[a-zA-Z0-9]*\.ey/,
  'kubernetes-secret-yaml': /kind:[ \t]*["']?secret/iu,
  'twilio-api-key': /SK[0-9a-fA-F]{32}/,
  'vault-service-token': /hvs\.[\w-]{90}|s\.[a-z0-9]{24}/iu,
};

/** How much of a value is searched for before the whole of it is compared. */
const VALUE_START = 16;

type Spend = (work: number) => void;

/** The first few places, in the order of the package's files. Throws `too_large` for a package that takes too long. */
export function packageSecrets(
  candidate: PackageArchive,
  published: PackageArchive,
): SecretPlace[] {
  const places: SecretPlace[] = [];
  let work = 0;
  const spend: Spend = (more) => {
    work += more;
    if (work > MOST_WORK) throw new PackageArchiveError('too_large');
  };
  const isPublished = publishedValues(published, spend);
  for (const [file, { data }] of candidate.files) {
    if (data.includes(0) || published.files.get(file)?.data.equals(data))
      continue;
    const text = data.toString();
    let line = 1;
    let read = 0;
    for (const at of credentials(text, isPublished, spend)) {
      for (; read < at; read++) if (text[read] === '\n') line++;
      if (places.at(-1)?.file === file && places.at(-1)?.line === line)
        continue;
      places.push({ file, line });
      if (places.length === MOST_PLACES) return places;
    }
  }
  return places;
}

/** Whether the published package holds a value, anywhere in a file. */
function publishedValues({ files }: PackageArchive, spend: Spend) {
  const answers = new Map<string, boolean>();
  const holds = (data: Buffer, value: Buffer) => {
    const start = value.subarray(0, VALUE_START);
    for (let from = 0; ; ) {
      spend(COST.search + value.length * COST.compared);
      const at = data.indexOf(start, from);
      spend(((at < 0 ? data.length : at) - from) * COST.published);
      if (at < 0) return false;
      if (data.subarray(at, at + value.length).equals(value)) return true;
      from = at + 1;
    }
  };
  return (value: string) => {
    let answer = answers.get(value);
    if (answer === undefined) {
      const bytes = Buffer.from(value);
      answer = [...files.values()].some(({ data }) => holds(data, bytes));
      answers.set(value, answer);
    }
    return answer;
  };
}

/** The gitleaks rules by keyword, compiled on first use, as it takes tens of milliseconds. */
let compiledRules: ReturnType<typeof compileRules> | undefined;
type PackageRule = ReturnType<typeof compileRules>['rules'][number];
function compileRules() {
  const rules = GITLEAKS_RULES.map(({ id, keywords, regex }) => ({
    keywords,
    // What may come before a field's name may also be nothing, and looking for it takes most of a rule's time.
    pattern: RE2JS.compile(regex.replaceAll(String.raw`[\w.-]{0,50}?`, '')),
    need: NEEDS[id] ?? fieldHead({ id, regex }),
    needCost: id in NEEDS ? COST.need : COST.fieldNeed,
    cost: id === 'kubernetes-secret-yaml' ? COST.kubernetes : COST.rule,
  }));
  // The longest first, so the one found at a place starts with every other keyword there.
  const keywords = [
    ...new Set<string>(rules.flatMap((rule) => rule.keywords)),
  ].sort((a, b) => b.length - a.length);
  const escaped = keywords.map((keyword) =>
    keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
  );
  return {
    rules,
    /** Finds each place a keyword starts, those inside another too. */
    keyword: new RegExp(`(?=(${escaped.join('|')}))`, 'g'),
    byKeyword: new Map(
      keywords.map((found) => [
        found,
        rules.filter((rule) =>
          rule.keywords.some((keyword) => found.startsWith(keyword)),
        ),
      ]),
    ),
  };
}

/** Where each new credential of `text` starts, in order. */
function* credentials(
  text: string,
  isPublished: (value: string) => boolean,
  spend: Spend,
) {
  const keys = [...text.matchAll(PRIVATE_KEY)]
    .filter(([key]) => !isPublished(key))
    .map(({ index }) => index);
  let nextKey = 0;
  const { keyword, byKeyword } = (compiledRules ??= compileRules());
  spend(text.length * COST.text);
  // The one letter that lower case makes two of, which would move every place after it.
  const found = text.replaceAll('\u0130', 'i').toLowerCase().matchAll(keyword);
  let next = found.next();
  /** Where each rule's keyword was last found. */
  const last = new Map<PackageRule, number>();
  for (const { 0: value, index } of text.matchAll(VALUE)) {
    // Counted, not removed: taking the first of a million moves all the rest.
    for (; nextKey < keys.length && keys[nextKey]! <= index; nextKey++)
      yield keys[nextKey]!;
    spend(COST.value);
    const start = Math.max(0, index - BEFORE);
    // Up to the value's own end and what closes it.
    const end = index + Math.min(value.length, WITHIN) + 2;
    for (; !next.done && next.value.index < end; next = found.next()) {
      spend(COST.keyword);
      for (const rule of byKeyword.get(next.value[1]!)!)
        last.set(rule, next.value.index);
    }
    let isCredential = false;
    for (const [rule, at] of last) {
      if (at < start) last.delete(rule);
      else if (matches(rule, text.slice(start, end), index - start, spend)) {
        isCredential = true;
        break;
      }
    }
    if (isCredential && !isPublished(value)) yield index;
  }
  yield* keys.slice(nextKey);
}

/** Whether a rule's match ends after `from`, where the value starts. */
function matches(
  { need, needCost, pattern, cost }: PackageRule,
  near: string,
  from: number,
  spend: Spend,
) {
  if (need) {
    spend(near.length * needCost);
    if (!need.test(near)) return false;
  }
  spend(near.length * cost);
  const matcher = pattern.matcher(near);
  while (matcher.find()) if (matcher.end() > from) return true;
  return false;
}
