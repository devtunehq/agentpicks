/**
 * ABOUTME: Keeps what a web address can let someone in with out of a run's request logs (`requests.jsonl` and
 * `requests-started.jsonl`): the query is dropped, whatever is in it, for a short hash that still tells the request a
 * redirect led to, and a part of the path that looks like a key becomes a hash too. A log is cleaned before it is
 * stored or bundled, and again as it is read, so one stored before this was reads as it would have been written,
 * except that one with a part hidden already keeps the end of a path cut short.
 */
import { createHash } from 'node:crypto';

import { isPathToken } from './path-token';

/** The two artifacts that log requests. */
export const REQUEST_LOGS = [
  'requests.jsonl',
  'requests-started.jsonl',
] as const;

/** The most of a path the sandbox's logger writes, which an uploaded log may not keep to. */
const PATH_LIMIT = 500;
/** More than a path cut to that grows to once its parts are hidden. */
const HIDDEN_PATH_LIMIT = 5 * PATH_LIMIT;

/** Registries, whose packages' names and files, digests in them, a run's package versions are read from. */
const REGISTRY =
  /^(?:registry\.npmjs\.org|registry\.yarnpkg\.com|files\.pythonhosted\.org|(?:index\.)?rubygems\.org)$/;
const PACKAGE =
  /^\/(?:@[^/]+(?:\/|%2f))?[\w.-]+$|\.(?:tgz|whl|gem|zip|tar\.gz)$/i;

/** A part of a path already hidden, which can be longer than it was. */
const HIDDEN = /\[redacted-[0-9a-f]{8}\]/;

/** A redirect's destination: its scheme, its host without a login, and the rest. */
const LOCATION = /^(https?:\/\/)(?:[^/?#]*@)?([^/?#@]+)([\s\S]*)$/i;

const shortHash = (text: string) =>
  createHash('sha256').update(text).digest('hex').slice(0, 8);

const hide = (text: string) => `[redacted-${shortHash(text)}]`;

/** The parts of a path between its slashes, with a hash for each that looks like a key. */
const hiddenParts = (page: string) =>
  page.split('/').map((part) => (isPathToken(part) ? hide(part) : part));

/** A query, without its `?`, as the logs keep it and as the sandbox's logger writes a redirect's `location_query`. */
export const queryHash = (query: string) => query && shortHash(query);

/** A request's path as the logs keep it: no query or fragment, and a hash for each part that looks like a key. */
export function loggedPath(host: string, path: string): string {
  const limit = HIDDEN.test(path) ? HIDDEN_PATH_LIMIT : PATH_LIMIT;
  let page = path.slice(0, limit).split(/[?#]/, 1)[0]!;
  if (REGISTRY.test(host) && PACKAGE.test(page)) return page;
  // The start of a key cut short may not look like one, so a part the cut may have gone through is dropped.
  if (page.length === limit) page = page.slice(0, page.lastIndexOf('/') + 1);
  return hiddenParts(page).join('/');
}

/** The most of a path a live call's row holds, less one: an older row cut to fit holds the whole 2,048. */
const CALL_PATH_LIMIT = 2047;

/**
 * A live call's path as it is stored, served and compared: no query or fragment, and a hash for each part that looks
 * like a key, on a registry's host too. What doesn't fit becomes one hash of all of it, so a cut path never reads as the
 * folder it was in or as another path. A path this has been through comes back unchanged.
 */
export function callPath(path: string): string {
  const page = path.split(/[?#]/, 1)[0]!;
  const parts = hiddenParts(page);
  const whole = parts.join('/');
  if (page.length <= CALL_PATH_LIMIT && whole.length <= CALL_PATH_LIMIT)
    return whole;
  let kept = 0;
  let room = CALL_PATH_LIMIT - hide('').length;
  // The last part is hashed even where the rest leaves room: the cut of an older row may have gone through it.
  while (kept < parts.length - 1 && parts[kept]!.length < room)
    room -= parts[kept++]!.length + 1;
  const rest = page.split('/').slice(kept).join('/');
  return [...parts.slice(0, kept), hide(rest)].join('/');
}

type LogRecord = Record<string, unknown>;

/** A log's record without what `loggedPath` drops, and its query's hash as `query`. The same record when it holds none. */
export function cleanRequest(record: LogRecord): LogRecord {
  const clean = { ...record };
  const host = typeof record.host === 'string' ? record.host : '';
  if (typeof record.path === 'string') {
    clean.path = loggedPath(host, record.path);
    const at = record.path.indexOf('?');
    if (at >= 0) clean.query = queryHash(record.path.slice(at + 1));
  } else delete clean.path;
  if (typeof record.location === 'string') {
    // Its host stays as written: redaction finds a run's secrets that way, and a URL parser lowers it.
    const [, origin, to, path] = LOCATION.exec(record.location) ?? [];
    if (to) clean.location = origin + to + loggedPath(to, path!);
    else delete clean.location;
  }
  // The proxy's own words for a failure, which can name the address.
  if (typeof record.error === 'string')
    clean.error = record.error.split('?', 1)[0]!;
  const keys = Object.keys({ ...record, ...clean });
  return keys.every((key) => clean[key] === record[key]) ? record : clean;
}

/** A log with every record cleaned. A line that is no record is emptied to `{`, so a reader still finds it unreadable. */
export const cleanRequestLog = (text: string) =>
  text
    .split('\n')
    .map((line) => {
      if (!line.trim()) return line;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        return '{';
      }
      if (!record || typeof record !== 'object' || Array.isArray(record))
        return '{';
      const clean = cleanRequest(record as LogRecord);
      return clean === record ? line : JSON.stringify(clean);
    })
    .join('\n');

/** A run's artifacts with its request logs cleaned. */
export function cleanRequestLogs<
  T extends Partial<Record<(typeof REQUEST_LOGS)[number], string>>,
>(artifacts: T): T {
  const clean = { ...artifacts };
  for (const name of REQUEST_LOGS)
    if (clean[name] !== undefined) clean[name] = cleanRequestLog(clean[name]);
  return clean;
}
