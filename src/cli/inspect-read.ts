/**
 * ABOUTME: What `agentpicks inspect` reads out of a bundle's raw logs: the agent's transcript as one list of
 * messages, commands, searches, fetches and edits, from Claude Code's `stream-json` or Codex's `exec --json`
 * lines, and the requests the agent made outside package registries and model APIs, from the proxy's logs.
 */

import { stripVTControlCharacters } from 'node:util';

import { z } from 'zod';

import { benignExit } from './benign-exit';
import { agentSlug } from './self-run-agents';

/** One step of a transcript, in the agent's order: what it said, ran, searched, fetched, edited or called. */
export interface TranscriptEntry {
  kind: 'message' | 'command' | 'search' | 'fetch' | 'edit' | 'tool';
  text: string;
  /**
   * A command's nonzero exit with the start of its output; `benign` when the exit was a probe's miss or a teardown's
   * signal (`benignExit`), which the transcript keeps and the page's Failures leaves out.
   */
  failure?: { exitCode: number; output: string[]; benign: boolean };
}

export type Transcript =
  // The `--agent` name of the agent whose transcript shape it has, as every --json output names agents.
  | { format: string; entries: TranscriptEntry[] }
  | { format: null; reason: string };

const objectSchema = z.record(z.string(), z.unknown());

/** A JSON line's object, or null for a line that isn't one. */
function parseLine(line: string): Record<string, unknown> | null {
  try {
    return objectSchema.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    return null;
  }
}

/** A field's object, or an empty one for a field that isn't one, so a reader can look inside it. */
const record = (value: unknown): Record<string, unknown> =>
  objectSchema.safeParse(value).data ?? {};
const text = (value: unknown): string =>
  typeof value === 'string' ? value : '';

/**
 * A transcript as entries, read by its lines' shape rather than the agent the run names, so a Claude Code or Codex
 * transcript reads whichever agent wrote it. Any other transcript reads as null, with why.
 */
export function readTranscript(raw: string | undefined): Transcript {
  if (raw === undefined || raw.trim() === '')
    return {
      format: null,
      reason: 'the bundle has no transcript.',
    };
  const lines = raw
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map(parseLine)
    .filter((line) => line !== null);
  if (lines.some((line) => line.type === 'assistant' || line.type === 'user')) {
    const failures = claudeFailures(lines);
    return {
      format: agentSlug('claude_code'),
      entries: lines.flatMap((line) => claudeEntries(line, failures)),
    };
  }
  if (lines.some((line) => text(line.type).startsWith('item.')))
    return { format: agentSlug('codex'), entries: lines.flatMap(codexEntries) };
  return {
    format: null,
    reason:
      "transcript.jsonl isn't a Claude Code or Codex transcript, the formats inspect reads.",
  };
}

/** A failed tool's output for the transcript, bounded to three short lines. */
function errorExcerpt(output: string): string[] {
  const lines = stripVTControlCharacters(output).trim().split(/\r?\n/, 4);
  if (!lines[0]) return [];
  const excerpt = lines
    .slice(0, 3)
    .map((line) => (line.length > 240 ? `${line.slice(0, 239)}…` : line));
  if (lines.length > 3) excerpt.push('…');
  return excerpt;
}

/** Claude Code reports command exits in separate user events. Join them to their tool calls by id. */
function claudeFailures(lines: Record<string, unknown>[]) {
  const failures = new Map<
    string,
    Omit<NonNullable<TranscriptEntry['failure']>, 'benign'>
  >();
  for (const line of lines) {
    if (line.type !== 'user') continue;
    const content = record(line.message).content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      const result = record(block);
      const id = text(result.tool_use_id);
      if (!id || result.type !== 'tool_result' || result.is_error !== true)
        continue;
      const output = Array.isArray(result.content)
        ? result.content.map((part) => text(record(part).text)).join('\n')
        : text(result.content);
      const exit = /^Exit code (-?\d+)(?:\r?\n|$)/.exec(output);
      if (!exit) continue;
      const exitCode = Number(exit[1]);
      if (exitCode === 0) continue;
      failures.set(id, {
        exitCode,
        output: errorExcerpt(output.slice(exit[0].length)),
      });
    }
  }
  return failures;
}

/** A Claude Code `stream-json` line's entries: each text block and tool call of an assistant message. */
function claudeEntries(
  line: Record<string, unknown>,
  failures: ReturnType<typeof claudeFailures>,
): TranscriptEntry[] {
  if (line.type !== 'assistant') return [];
  const content = record(line.message).content;
  if (!Array.isArray(content)) return [];
  return content.flatMap((block): TranscriptEntry[] => {
    const part = record(block);
    if (part.type === 'text' && text(part.text).trim())
      return [{ kind: 'message', text: text(part.text).trim() }];
    if (part.type !== 'tool_use') return [];
    const entry = claudeTool(part);
    const failure =
      entry.kind === 'command' ? failures.get(text(part.id)) : undefined;
    return [
      failure
        ? {
            ...entry,
            failure: {
              ...failure,
              benign: benignExit(entry.text, failure.exitCode),
            },
          }
        : entry,
    ];
  });
}

/** The display text for one Claude Code tool call. */
function claudeTool(part: Record<string, unknown>): TranscriptEntry {
  const input = record(part.input);
  const name = text(part.name);
  if (name === 'Bash') return { kind: 'command', text: text(input.command) };
  if (name === 'WebSearch') return { kind: 'search', text: text(input.query) };
  if (name === 'WebFetch') return { kind: 'fetch', text: text(input.url) };
  if (['Write', 'Edit', 'MultiEdit', 'NotebookEdit'].includes(name))
    return {
      kind: 'edit',
      text: appPath(text(input.file_path) || text(input.notebook_path)),
    };
  const first = Object.values(input).find((value) => typeof value === 'string');
  return { kind: 'tool', text: `${name}${first ? ` ${first}` : ''}` };
}

/** A Codex `exec --json` line's entries: each completed message, command, web search and file change. */
function codexEntries(line: Record<string, unknown>): TranscriptEntry[] {
  if (line.type !== 'item.completed') return [];
  const item = record(line.item);
  switch (item.type) {
    case 'agent_message':
      return text(item.text).trim()
        ? [{ kind: 'message', text: text(item.text).trim() }]
        : [];
    case 'command_execution': {
      const entry: TranscriptEntry = {
        kind: 'command',
        text: unwrapShell(text(item.command)),
      };
      if (typeof item.exit_code === 'number' && item.exit_code !== 0)
        entry.failure = {
          exitCode: item.exit_code,
          output: errorExcerpt(text(item.aggregated_output)),
          benign: benignExit(entry.text, item.exit_code),
        };
      return [entry];
    }
    case 'web_search':
      return [{ kind: 'search', text: text(item.query) }];
    case 'file_change': {
      const changes = Array.isArray(item.changes) ? item.changes : [];
      return [
        {
          kind: 'edit',
          text: changes
            .map((change) => appPath(text(record(change).path)))
            .join(', '),
        },
      ];
    }
    default:
      return [];
  }
}

/** A path in the sandbox's project, `/work/app`, as a path in the app, the way the diffstat shows it. */
const appPath = (path: string) => path.replace(/^\/work\/app\//, '');

/** Codex runs each command as `/bin/bash -lc '<command>'`; the command alone reads better. */
function unwrapShell(command: string): string {
  const m = /^\/bin\/(?:ba)?sh -lc (["'])([\s\S]*)\1$/.exec(command);
  if (!m) return command;
  return m[1] === '"' ? m[2]!.replace(/\\(["\\$`])/g, '$1') : m[2]!;
}

/** Hosts that serve packages, whose requests are the install rather than anything the agent chose to read. */
const REGISTRY_HOSTS = [
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'pypi.org',
  'files.pythonhosted.org',
  'rubygems.org',
];

/**
 * The model APIs and agent backends the agents talk to, by host and the paths on it that are API calls rather than
 * pages: a request to one of these, or a POST to a model endpoint (`MODEL_ENDPOINT`) on any host, such as a gateway
 * set by a base URL, is the agent thinking, not reading. Any other path on the same host stays in the list.
 */
const MODEL_APIS: { host: RegExp; path: RegExp }[] = [
  { host: /^api\.(?:anthropic|openai)\.com$/, path: /^\// },
  { host: /^chatgpt\.com$/, path: /^\/backend-api\// },
  { host: /^ab\.chatgpt\.com$/, path: /^\// },
  { host: /\.oaiusercontent\.com$/, path: /^\// },
  { host: /^generativelanguage\.googleapis\.com$/, path: /^\// },
  { host: /^openrouter\.ai$/, path: /^\/api\// },
  { host: /^ai-gateway\.vercel\.sh$/, path: /^\/v1\// },
];
const MODEL_ENDPOINT =
  /^\/v1\/(?:messages|responses|chat\/completions|completions)(?:[/?]|$)/;

const isModelCall = ({ method, host, path }: RequestLine) =>
  (method === 'POST' && MODEL_ENDPOINT.test(path)) ||
  // A failed tunnel to a known backend never reaches an HTTP path.
  MODEL_APIS.some(
    (api) =>
      api.host.test(host) && (method === 'CONNECT' || api.path.test(path)),
  );

const under = (host: string, domains: string[]) =>
  domains.some((domain) => host === domain || host.endsWith(`.${domain}`));

/** What `requests.jsonl` and `requests-started.jsonl` hold for one request. */
export interface RequestLine {
  id: string;
  method: string;
  host: string;
  path: string;
  /** The response status `requests.jsonl` records; null when the line has none. */
  status: number | null;
  error: string;
  /** When the proxy wrote the line, in Unix seconds; null when the line has no time. */
  t: number | null;
}

/**
 * The record the proxy's `tls_failed_client` hook writes to `requests.jsonl` (static-scripts.ts:626), exactly:
 * `{"t": <time>, "tls_failed_client": "<sni>", "error": "<error>"}`.
 */
function isClientTlsFailure(line: Record<string, unknown>): boolean {
  return (
    Object.keys(line).length === 3 &&
    typeof line.t === 'number' &&
    typeof line.tls_failed_client === 'string' &&
    typeof line.error === 'string'
  );
}

/**
 * A log's requests, and how many of its lines don't read as one: a line that isn't JSON, or a record without the
 * id, host and path a request is matched and shown by. In the finished log, a client's failed TLS handshake is a
 * record of its own, with no request, so it counts as neither (`isClientTlsFailure`).
 */
export function requestLines(
  raw: string | undefined,
  { finished = false } = {},
) {
  const requests: RequestLine[] = [];
  let unreadable = 0;
  for (const entry of (raw ?? '').split('\n')) {
    if (entry.trim() === '') continue;
    const line = parseLine(entry);
    if (
      line &&
      typeof line.id === 'string' &&
      line.id !== '' &&
      typeof line.host === 'string' &&
      typeof line.path === 'string'
    )
      requests.push({
        id: line.id,
        method: text(line.method),
        host: line.host,
        path: line.path,
        status: typeof line.status === 'number' ? line.status : null,
        error: text(line.error),
        t: typeof line.t === 'number' ? line.t : null,
      });
    else if (!(finished && line && isClientTlsFailure(line))) unreadable++;
  }
  return { requests, unreadable };
}

export interface OutsideRequests {
  /** Each finished request's host and path without its query, once, in the order first made. */
  finished: string[];
  /**
   * Requests whose id only the started log holds, the same way: ones that never finished, such as one the agent was
   * stopped during, when `requests.jsonl` reads in full; otherwise their finish is Unmeasured, for the reason in
   * `unread`. A host and path can be in both lists, when one request to it finished and another didn't.
   */
  unfinished: string[];
  /**
   * Why the lists can't be whole: `requests.jsonl` or `requests-started.jsonl` is missing, has lines that don't read,
   * or was cut short; null when both read in full.
   */
  unread: string | null;
}

/** One outside request as `inspect --json` lists it in `requestList`, and its failed ones under `failures`. */
export interface OutsideRequest {
  method: string;
  host: string;
  /** The path without its query, as the lines show it. */
  path: string;
  status: number | null;
  error: string | null;
  /** An error, a status of 400 or more, or a CONNECT that didn't get a 2xx. */
  failed: boolean;
  /**
   * Whether `requests.jsonl` holds the request's end; false for one only the started log holds, which never finished
   * when `unread` is null.
   */
  finished: boolean;
  /**
   * Seconds from the run's start to when a finished request ended, or an unfinished one started, from the proxy's
   * logs; null when the line has no time or one before the run's start.
   */
  elapsedSec: number | null;
}

/**
 * The same requests as lines, one per method, host and path, and status: `GET host/path 200` for a finished one, and
 * `POST host/path` for one only the started log holds, so each line pairs a method with the status it got.
 */
export interface OutsideRequestLines {
  finished: string[];
  unfinished: string[];
  failed: string[];
  /** Whether `requests.jsonl` reads in full, so a request only the started log holds never finished. */
  finishKnown: boolean;
  /** How many requests only the started log holds, by id: two to one URL count as two, though they share a line. */
  unfinishedCount: number;
  /**
   * Seconds from the run's start to each request a finished line joins, in order, as `OutsideRequest.elapsedSec`
   * reads them; a request with no time is left out.
   */
  elapsed: Map<string, number[]>;
  /** The same for each unfinished line. */
  unfinishedElapsed: Map<string, number[]>;
}

const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];

/** Whether a finished request failed: an error, a status of 400 or more, or a CONNECT that didn't get a 2xx. */
const requestFailed = ({ method, status, error }: RequestLine) =>
  Boolean(error) ||
  (status !== null &&
    (status >= 400 ||
      (method === 'CONNECT' && (status < 200 || status >= 300))));

/** Adds a request's time to the times of the line that shows it, when it has one. */
function addTime(
  times: Map<string, number[]>,
  line: string,
  sec: number | null,
) {
  if (sec !== null) times.set(line, [...(times.get(line) ?? []), sec]);
}

/** Render finished requests with the status or error that ended them, and the times of the requests each line joins. */
function finishedRequestLines(
  requests: RequestLine[],
  url: (request: RequestLine) => string,
  elapsedSec: (request: RequestLine) => number | null,
) {
  const lines = [];
  const failed = [];
  const elapsed = new Map<string, number[]>();
  const fontTimes: number[] = [];
  let fontCount = 0;
  let fontIndex = 0;
  for (const request of requests) {
    const { method, status, host, error } = request;
    const isFailure = requestFailed(request);
    if (
      !isFailure &&
      method === 'GET' &&
      status !== null &&
      FONT_HOSTS.includes(host)
    ) {
      if (fontCount === 0) fontIndex = lines.length;
      fontCount++;
      const sec = elapsedSec(request);
      if (sec !== null) fontTimes.push(sec);
      continue;
    }
    const label = [method, url(request), status]
      .filter((part) => part !== '' && part !== null)
      .join(' ');
    const display = error
      ? `${label} (failed: ${stripVTControlCharacters(error).replace(/\s+/g, ' ').trim()})`
      : isFailure
        ? `${label} (failed)`
        : label;
    lines.push(display);
    addTime(elapsed, display, elapsedSec(request));
    if (isFailure) failed.push(display);
  }
  if (fontCount > 0) {
    const fontLine = `Google Fonts (${fontCount} request${fontCount === 1 ? '' : 's'})`;
    lines.splice(fontIndex, 0, fontLine);
    if (fontTimes.length > 0) elapsed.set(fontLine, fontTimes);
  }
  return {
    finished: [...new Set(lines)],
    failed: [...new Set(failed)],
    elapsed,
  };
}

/**
 * The requests the agent made outside package registries and model APIs, as host and path for `--json`, each request
 * whole (`list`), and as method, host and path, and status for the lines (`lines`). The proxy logs a request in
 * `requests-started.jsonl` as it starts and in `requests.jsonl` once it ends, so only the started log holds one that
 * never ended. The check before and after a use run logs to its own files, so every request here is the agent's.
 * `startSec` is the run's start in Unix seconds, which each request's time is counted from.
 */
export function outsideRequests(
  finishedRaw: string | undefined,
  startedRaw: string | undefined,
  {
    startedCut = false,
    startSec = null,
  }: { startedCut?: boolean; startSec?: number | null } = {},
): OutsideRequests & { lines: OutsideRequestLines; list: OutsideRequest[] } {
  const { requests: finished, unreadable } = requestLines(finishedRaw, {
    finished: true,
  });
  const { requests: started, unreadable: startedUnreadable } =
    requestLines(startedRaw);
  const url = ({ host, path }: RequestLine) => `${host}${path.split('?')[0]}`;
  const elapsedSec = ({ t }: RequestLine) =>
    t === null || startSec === null || t < startSec
      ? null
      : Math.round((t - startSec) * 10) / 10;
  const outside = (requests: RequestLine[]) =>
    requests.filter(
      (request) =>
        !isModelCall(request) && !under(request.host, REGISTRY_HOSTS),
    );
  const once = (values: string[]) => [...new Set(values)];
  // Completion is by request id: a POST that never finished stays listed when a GET to the same path did.
  const ended = new Set(finished.map((request) => request.id));
  const unended = outside(started.filter((request) => !ended.has(request.id)));
  const done = outside(finished);
  const finishUnread = logUnread('requests.jsonl', finishedRaw, unreadable);
  const startedUnread = startedCut
    ? 'requests-started.jsonl was cut short at its size limit, so the list may miss requests that never finished'
    : logUnread('requests-started.jsonl', startedRaw, startedUnreadable);
  const unread = [finishUnread, startedUnread].filter(Boolean).join('; ');
  const finishedLines = finishedRequestLines(done, url, elapsedSec);
  // A request that never finished has no status, whatever its started line says.
  const unendedLine = (request: RequestLine) =>
    [request.method, url(request)].filter(Boolean).join(' ');
  const unfinishedElapsed = new Map<string, number[]>();
  for (const request of unended)
    addTime(unfinishedElapsed, unendedLine(request), elapsedSec(request));
  const entry = (request: RequestLine, ended: boolean): OutsideRequest => ({
    method: request.method,
    host: request.host,
    path: request.path.split('?')[0]!,
    status: ended ? request.status : null,
    error: ended ? request.error || null : null,
    failed: ended && requestFailed(request),
    finished: ended,
    elapsedSec: elapsedSec(request),
  });
  return {
    lines: {
      ...finishedLines,
      unfinished: once(unended.map(unendedLine)),
      finishKnown: finishUnread === null,
      unfinishedCount: new Set(unended.map((request) => request.id)).size,
      unfinishedElapsed,
    },
    list: [
      ...done.map((request) => entry(request, true)),
      ...unended.map((request) => entry(request, false)),
    ],
    finished: once(done.map(url)),
    unfinished: once(unended.map(url)),
    unread: unread ? `${unread}.` : null,
  };
}

/** Why one request log can't be read whole, as a clause: it's missing or has lines that don't read; null when it reads. */
function logUnread(
  name: string,
  raw: string | undefined,
  unreadable: number,
): string | null {
  if (raw === undefined) return `the bundle has no ${name}`;
  if (unreadable === 0) return null;
  return `${unreadable} line${unreadable === 1 ? '' : 's'} of ${name} ${unreadable === 1 ? "doesn't" : "don't"} read as a request, so the list may miss requests`;
}
