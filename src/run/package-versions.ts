/**
 * ABOUTME: Keeps a package's version, and the call that loads or sets one up, in a run's shown text where the package or
 * variable has a name like a credential's (`better-auth`, `cookieParser`), which the rules for such a name would hide.
 * Those rules hide more than a value: the rest of its line, the lines below it, a whole object. So a name is kept only
 * where all of that reads as versions.
 */
import { continuesDeeper } from './labelled-sentences';
import { looksRandom } from './session-values';
import { sensitive } from './trace-credentials';

const MARK = '[redacted]';
/** Stand for the separator after a name whose value is kept, so no rule for a credential's name reads it as one. */
const KEPT = { ':': '\uE001', '=': '\uE002' } as const;

const NUMBER = String.raw`\d{1,5}`;
/** What follows a version's numbers: a named release, never other letters, which could be a value's. */
const RELEASE = String.raw`(?:-(?:alpha|beta|rc|canary|next|dev|pre|preview|nightly|snapshot)(?:[.-]?\d{1,8}){0,2})?`;
const VERSION = String.raw`${NUMBER}\.${NUMBER}\.${NUMBER}${RELEASE}`;
/** A version, a part of one with a dot in it or, after an operator, any part. */
const BOUND = String.raw`(?:${VERSION}|${NUMBER}\.(?:${NUMBER}|[x*])|(?:[~^]|[<>~=!]=|[<>=]|===)[ ]?${NUMBER}(?:\.(?:${NUMBER}|[x*])){0,2}${RELEASE})`;
const RANGE = String.raw`(?:(?:workspace:|npm:)?(?:${BOUND}(?:(?:[ ]?\|\|[ ]?|,[ ]?|[ ]-[ ]|[ ])${BOUND}){0,5}|latest|next|beta|canary|\*)|catalog:)`;
const PACKAGE = String.raw`(?:@[a-z0-9][\w.-]{0,60}\/)?[a-z0-9][\w.-]{0,60}`;
/** The packages pnpm resolved a version beside, in brackets after it. */
const PEERS = String.raw`(?:\(+${PACKAGE}@${VERSION}\)*){0,50}`;
/** The end of a line, which only a newline or the end of the text is. */
const LINE_END = String.raw`[ \t]*(?:[,;][ \t]*)?\r?(?![^\n])`;

const IS_VERSION = new RegExp(`^(?:${RANGE})$`);
const IS_PACKAGE_VERSION = new RegExp(`^${PACKAGE}@(?:${RANGE})$`);
const IS_INTEGRITY = /^sha512-[A-Za-z0-9+/]{86}==$/;
const AT_LINE_END = new RegExp(LINE_END, 'y');

/** What a package's name is followed by: its version, or a lock file's record of it. */
const PACKAGE_VALUE = [
  String.raw`(?<quote>["'])${RANGE}\k<quote>(?![^\s,;}\])])`,
  `(?<plain>${RANGE}${PEERS})${LINE_END}`,
  String.raw`(?<entry>\r?\n(?<deep>[+-]?[ \t]+)specifier:[ ]["']?${RANGE}["']?\r?(?:\n\k<deep>version:[ ]["']?${RANGE}${PEERS}["']?\r?)?)(?![^\n])`,
  String.raw`(?<json>(?:\[\s?"${PACKAGE}@|\{\s?"version":)[^\n]{0,2000})(?![^\n])`,
].join('|');
/** A package loaded by its name, or a function given its settings, whose own names are then read one by one. */
const CALL = [
  String.raw`(?:await[ ])?(?:require|import)\((?<by>["'])${PACKAGE}(?:\/[\w./-]{1,60})?\k<by>\)${LINE_END}`,
  String.raw`(?:await[ ])?[A-Za-z_$]{1,60}\(\{(?=\s)`,
].join('|');
const FIELD = new RegExp(
  String.raw`(?<![\w.-])(?<around>["']?)(?<name>[\w.-]{1,100})\k<around>[ \t]{0,8}(?<separator>[:=])(?=(?<gap>[ \t]{0,8})(?<value>(?<call>${CALL})|${PACKAGE_VALUE}))`,
  'g',
);

/** A name, after the mark of a line a diff removes. */
const PACKAGE_NAME = /^-?(?:@[\w.-]+\/)?[a-z0-9][a-z0-9.-]*$/;
/** A credential's name by itself, whose value is hidden even where it reads as a version. */
const CREDENTIAL_NAME =
  /^(?:x|api|access|auth|secret|private|public|session|refresh|client|user|admin|app|bearer)*(?:key|token|secret|password|passwd|credential|auth|authentication|authorization|bearer)s?$/;
/** An environment variable's, whose whole line is its value. */
const ENVIRONMENT_NAME = /^[A-Z][A-Z0-9_]*$/;

const isPackageName = (name: string) =>
  PACKAGE_NAME.test(name) && !CREDENTIAL_NAME.test(name.replace(/[.-]/g, ''));

/** Whether a word where a name is expected reads as a value a program made up. */
const holdsMadeUp = (text: string) => text.split(/[^\w-]+/).some(looksRandom);

/** A package's record with every value but versions masked, and whole where a field's name could be a value. */
function onlyVersions(value: unknown, depth = 0): unknown {
  if (value === null || value === '' || typeof value === 'boolean')
    return value;
  if (typeof value === 'string')
    return IS_VERSION.test(value) ||
      IS_INTEGRITY.test(value) ||
      (IS_PACKAGE_VERSION.test(value) && !holdsMadeUp(value))
      ? value
      : MARK;
  if (typeof value !== 'object' || depth > 8) return MARK;
  if (Array.isArray(value))
    return value.map((item) => onlyVersions(item, depth + 1));
  const fields = Object.entries(value);
  return fields.every(
    ([name]) =>
      (PACKAGE_NAME.test(name) || /^[A-Za-z]{1,30}$/.test(name)) &&
      !holdsMadeUp(name),
  )
    ? Object.fromEntries(
        fields.map(([name, item]) => [name, onlyVersions(item, depth + 1)]),
      )
    : MARK;
}

/** What is shown of a decoded record's field that is a package: its version, or npm's record of it; null for any other. */
export function packageVersions(name: string, value: unknown): unknown {
  if (!isPackageName(name.replace(/^(?:.*\/)?node_modules\//, ''))) return null;
  if (typeof value === 'string') return IS_VERSION.test(value) ? value : null;
  const version = (value as { version?: unknown } | null)?.version;
  return typeof version === 'string' && IS_VERSION.test(version)
    ? onlyVersions(value)
    : null;
}

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function lineEndAfter(text: string, at: number): number {
  const end = text.indexOf('\n', at);
  return end < 0 ? text.length : end;
}

const count = (text: string, char: string) => text.split(char).length;

/** Whether a record is written as `json` says, and not with a field twice, of which reading it keeps the last alone. */
export const isWrittenOnce = (text: string, json: string) =>
  count(text.replaceAll('\\u0022', '"'), '"') === count(json, '"');

/** Whether the rest of a line is a record, or a list, that holds versions alone. */
function holdsOnlyVersions(rest: string): boolean {
  const record = parsed(rest.replace(/,?\s*$/, ''));
  if (record === undefined) return false;
  const json = JSON.stringify(record);
  return (
    JSON.stringify(onlyVersions(record)) === json && isWrittenOnce(rest, json)
  );
}

/**
 * Marks the separator after each such name, for `restoreSeparators`. A line that is a whole JSON record stays as it is,
 * since it is read by its fields, and so does one that holds a secret of the run's own.
 */
export function keepPackageVersions(
  text: string,
  holdsSecret: (line: string) => boolean,
): string {
  // The line read last, as one line can hold many names.
  let line = '';
  let lineStart = 0;
  let lineEnd = -1;
  let asItIs = false;
  return text.replace(FIELD, (whole: string, ...match: unknown[]) => {
    const groups = match.at(-1) as Record<string, string | undefined>;
    const at = match.at(-3) as number;
    const { around, call, entry, json, plain, quote } = groups;
    const name = groups.name!;
    const separator = groups.separator as ':' | '=';
    const value = groups.value!;
    if (
      !sensitive.test(name) ||
      (call
        ? separator !== '=' || ENVIRONMENT_NAME.test(name)
        : !isPackageName(name)) ||
      (!json && holdsMadeUp(value)) ||
      (json && !(around === '"' && separator === ':'))
    )
      return whole;
    const valueEnd = at + whole.length + groups.gap!.length + value.length;
    if (quote && !around) {
      AT_LINE_END.lastIndex = valueEnd;
      if (!AT_LINE_END.test(text)) return whole;
    }
    if (count(value, '(') !== count(value, ')') && !call) return whole;
    if (at >= lineEnd) {
      lineEnd = lineEndAfter(text, at);
      lineStart = text.lastIndexOf('\n', at - 1) + 1;
      line = text.slice(lineStart, lineEnd);
      asItIs = parsed(line) !== undefined || holdsSecret(line);
    }
    return asItIs ||
      (entry && !/^[\s+-]*$/.test(text.slice(lineStart, at))) ||
      ((plain || entry) &&
        continuesDeeper(text, line, lineEndAfter(text, valueEnd))) ||
      (json && !holdsOnlyVersions(json))
      ? whole
      : whole.slice(0, -1) + KEPT[separator];
  });
}

/** Whether a text holds one of these marks itself, as written or escaped in JSON, so that none can be told apart. */
export const holdsMark = (text: string) =>
  /[\uE000-\uE002]|\\ue00[0-2]/i.test(text);

/** Puts back every separator `keepPackageVersions` marked. */
export const restoreSeparators = (text: string) =>
  text.replaceAll(KEPT[':'], ':').replaceAll(KEPT['='], '=');
