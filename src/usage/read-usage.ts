/**
 * ABOUTME: A run's token counts, read from its bundle only where the bundle proves the whole run's usage (spec 50
 * § 4.2): Claude Code's `result.modelUsage`, Codex's completed turns summed, or the proxy's `llm-usage.jsonl` when it
 * holds a row for every billed model response. The first source that proves coverage counts; with none, the run's
 * tokens are Unmeasured with the reason, and an early-stopped Claude Code run's input in the turns before the stop
 * goes beside it. Each count has one meaning everywhere: input neither read from nor written to the cache
 * (`freshInput`), cache reads, cache writes and output. No cost is read, Claude Code's estimate included.
 */

import { z } from 'zod';

import { requestLines, type RequestLine } from '../cli/inspect-read';
import type { AgentKind } from '../run/agent-kind';
import type { RunArtifactName, RunArtifacts } from '../run/sandbox-run';

export interface TokenCounts {
  freshInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  /** `freshInput`, `cacheRead` and `cacheWrite` together. */
  totalInput: number;
}

/**
 * One model's counts; `model` is null where the source doesn't name it, as Codex's turns don't when Codex ran its own
 * default model.
 */
export interface ModelTokens extends TokenCounts {
  model: string | null;
}

/** Where a run's counts came from, by the source rows of § 4.2's coverage table. */
export type UsageSource = 'claude-code-result' | 'codex-turns' | 'proxy';

/** Input counts without output, as an early-stopped Claude Code run's turns prove them. */
export type InputCounts = Omit<TokenCounts, 'output'>;

/**
 * A run's usage. An Unmeasured Claude Code run the early stop ended can have `beforeEarlyStop`: its input summed over
 * the turns its transcript recorded, which leaves out any turn the stop cut off and every output count.
 */
export type RunUsage =
  | { source: UsageSource; total: TokenCounts; models: ModelTokens[] }
  | { source: null; unmeasured: string; beforeEarlyStop?: InputCounts };

/** The artifacts the reader reads; no other is decoded. */
export const USAGE_ARTIFACTS = [
  'transcript.jsonl',
  'meta.json',
  'earlystop.json',
  'llm-usage.jsonl',
  'requests.jsonl',
  'requests-started.jsonl',
] as const satisfies readonly RunArtifactName[];

/** What the reader reads of a bundle: the agent the manifest names, its artifacts, and which ones were trimmed. */
export interface UsageInput {
  agent: AgentKind;
  /**
   * The model the agent was asked for, unset for the agent's own default. Codex runs every turn on the model it is
   * asked for (`codex exec -m`), so its turns' total is that model's.
   */
  model?: string;
  artifacts: RunArtifacts;
  truncated: ReadonlySet<RunArtifactName>;
}

/** A source's counts, or why it can't prove the whole run's usage, as a clause without its full stop. */
type SourceRead =
  | { models: ModelTokens[] }
  | { unmeasured: string; beforeEarlyStop?: InputCounts };

/**
 * The run's usage from the first source that proves coverage. With none, the reason is the agent's own transcript's
 * for Claude Code and Codex, which say most about why, and the proxy's for any other agent.
 */
export function readUsage(input: UsageInput): RunUsage {
  const transcript =
    input.agent === 'claude_code'
      ? { source: 'claude-code-result' as const, read: claudeUsage(input) }
      : input.agent === 'codex'
        ? { source: 'codex-turns' as const, read: codexUsage(input) }
        : null;
  if (transcript && 'models' in transcript.read)
    return measured(transcript.source, transcript.read.models);
  const proxy = proxyUsage(input);
  if ('models' in proxy) return measured('proxy', proxy.models);
  if (transcript && !('models' in transcript.read)) {
    const { unmeasured, beforeEarlyStop } = transcript.read;
    return {
      source: null,
      unmeasured,
      ...(beforeEarlyStop && { beforeEarlyStop }),
    };
  }
  return { source: null, unmeasured: proxy.unmeasured };
}

function measured(source: UsageSource, models: ModelTokens[]): RunUsage {
  return { source, total: sumCounts(models), models };
}

/** Counts added together, for a run's total or a set of runs. */
export function sumCounts(counts: TokenCounts[]): TokenCounts {
  return counts.reduce(
    (sum, each) => ({
      freshInput: sum.freshInput + each.freshInput,
      cacheRead: sum.cacheRead + each.cacheRead,
      cacheWrite: sum.cacheWrite + each.cacheWrite,
      output: sum.output + each.output,
      totalInput: sum.totalInput + each.totalInput,
    }),
    { freshInput: 0, cacheRead: 0, cacheWrite: 0, output: 0, totalInput: 0 },
  );
}

function counts(
  model: string | null,
  freshInput: number,
  cacheRead: number,
  cacheWrite: number,
  output: number,
): ModelTokens {
  return {
    model,
    freshInput,
    cacheRead,
    cacheWrite,
    output,
    totalInput: freshInput + cacheRead + cacheWrite,
  };
}

const count = z.number().int().nonnegative();
const objectSchema = z.record(z.string(), z.unknown());

/** A JSON-lines artifact's lines as objects, and how many don't read as one. */
function jsonLines(raw: string) {
  const lines: Record<string, unknown>[] = [];
  let unreadable = 0;
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const parsed = objectSchema.safeParse(JSON.parse(line));
      if (parsed.success) lines.push(parsed.data);
      else unreadable++;
    } catch {
      unreadable++;
    }
  }
  return { lines, unreadable };
}

/** An artifact's text, or why it can't be read whole: it's missing or was trimmed. */
function whole(
  input: UsageInput,
  name: RunArtifactName,
): { text: string } | { unmeasured: string } {
  const text = input.artifacts[name];
  if (text === undefined) return { unmeasured: `the bundle has no ${name}` };
  if (input.truncated.has(name))
    return { unmeasured: `${name} was cut short at its size limit` };
  return { text };
}

/** Whether the early stop killed the agent, from `earlystop.json`. */
function earlyStopped(input: UsageInput): boolean {
  const raw = input.artifacts['earlystop.json'];
  if (!raw?.trim()) return false;
  try {
    return z.object({ killed: z.literal(true) }).safeParse(JSON.parse(raw))
      .success;
  } catch {
    return false;
  }
}

/** Each model's counts in Claude Code's `modelUsage`; the cost estimates beside them are never read. */
const claudeModelUsageSchema = z.record(
  z.string(),
  z.object({
    inputTokens: count,
    cacheReadInputTokens: count,
    cacheCreationInputTokens: count,
    outputTokens: count,
  }),
);

/**
 * Claude Code's `result` event counts the whole run in `modelUsage`, subagents included; its `usage` counts only the
 * top-level loop, and a killed run writes no `result`. The last `result` counts.
 */
function claudeUsage(input: UsageInput): SourceRead {
  const transcript = whole(input, 'transcript.jsonl');
  if (!('text' in transcript)) return transcript;
  const { lines } = jsonLines(transcript.text);
  const result = lines.filter((line) => line.type === 'result').at(-1);
  if (!result) {
    if (!earlyStopped(input))
      return { unmeasured: 'Claude Code ended without reporting its usage' };
    const beforeEarlyStop = claudeTurnInput(lines);
    return {
      unmeasured: 'stopped before Claude Code reported its usage',
      ...(beforeEarlyStop && { beforeEarlyStop }),
    };
  }
  const usage = claudeModelUsageSchema.safeParse(result.modelUsage);
  if (!usage.success || Object.keys(usage.data).length === 0)
    return {
      unmeasured: "Claude Code's result event holds no usage per model",
    };
  return {
    models: Object.entries(usage.data).map(([model, u]) =>
      counts(
        model,
        u.inputTokens,
        u.cacheReadInputTokens,
        u.cacheCreationInputTokens,
        u.outputTokens,
      ),
    ),
  };
}

/** An assistant event's message: the id its content blocks share, and the usage each of them repeats. */
const claudeTurnSchema = z.object({
  message: z.object({ id: z.string().min(1), usage: z.unknown() }),
});

/**
 * The input of the turns an early-stopped Claude Code transcript recorded, summed once per message id, since Claude
 * Code writes an event per content block, each with its message's usage. A turn's input is whole when it starts, but
 * its output count is a placeholder (spec 50 § 4.3), so none is read. Undefined when no turn reported usage, or one
 * that did has no id or usage that doesn't read, which can't be told apart or counted.
 */
function claudeTurnInput(
  lines: Record<string, unknown>[],
): InputCounts | undefined {
  const turns = new Map<string, ModelTokens>();
  for (const line of lines) {
    if (line.type !== 'assistant') continue;
    const message = objectSchema.safeParse(line.message);
    if (!message.success || message.data.usage === undefined) continue;
    const turn = claudeTurnSchema.safeParse(line);
    if (!turn.success) return undefined;
    const usage = anthropicCounts(null, turn.data.message.usage);
    if (!usage) return undefined;
    turns.set(turn.data.message.id, usage);
  }
  if (turns.size === 0) return undefined;
  const { freshInput, cacheRead, cacheWrite, totalInput } = sumCounts([
    ...turns.values(),
  ]);
  return { freshInput, cacheRead, cacheWrite, totalInput };
}

/**
 * A cache count a provider leaves out when it read or wrote none, which reads as zero. Input and output, the counts every
 * response reports, have no default: without them a response reads as a gap.
 */
const cacheCount = count.default(0);

const codexTurnUsageSchema = z.object({
  input_tokens: count,
  cached_input_tokens: cacheCount,
  cache_write_input_tokens: cacheCount,
  output_tokens: count,
});

/** Exit codes of an agent stopped by a signal or its time limit: `timeout`'s 124, SIGKILL's 137 and SIGTERM's 143. */
const STOPPED_EXIT_CODES = new Set([124, 137, 143]);

/**
 * Codex's `turn.completed` events, summed, when every started turn completed and Codex wasn't stopped. Codex counts
 * input with cache reads and writes included, so fresh input is what's left of it, as the managed `freshInput` reads.
 */
function codexUsage(input: UsageInput): SourceRead {
  const transcript = whole(input, 'transcript.jsonl');
  if (!('text' in transcript)) return transcript;
  const meta = whole(input, 'meta.json');
  if (!('text' in meta)) return meta;
  const exit = z
    .object({ exitCode: z.number().nullable().optional() })
    .safeParse(parseJson(meta.text));
  if (!exit.success)
    return {
      unmeasured:
        "meta.json doesn't read, so whether Codex was stopped is Unmeasured",
    };
  if (earlyStopped(input) || STOPPED_EXIT_CODES.has(exit.data.exitCode ?? 0))
    return { unmeasured: 'Codex was stopped before it finished' };
  const { lines, unreadable } = jsonLines(transcript.text);
  if (unreadable > 0)
    return {
      unmeasured: `${unreadable} line${unreadable === 1 ? '' : 's'} of transcript.jsonl ${unreadable === 1 ? "doesn't" : "don't"} read`,
    };
  const started = lines.filter((line) => line.type === 'turn.started').length;
  const completed = lines.filter((line) => line.type === 'turn.completed');
  if (completed.length === 0) return { unmeasured: 'Codex reported no usage' };
  if (completed.length !== started)
    return {
      unmeasured: `${completed.length} of ${started} Codex turns completed`,
    };
  const turns = completed.map((line) =>
    codexTurnUsageSchema.safeParse(line.usage),
  );
  let freshInput = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let output = 0;
  for (const turn of turns) {
    if (!turn.success)
      return { unmeasured: "a Codex turn's usage doesn't read" };
    const cached = turn.data.cached_input_tokens;
    const written = turn.data.cache_write_input_tokens;
    freshInput += Math.max(0, turn.data.input_tokens - cached - written);
    cacheRead += cached;
    cacheWrite += written;
    output += turn.data.output_tokens;
  }
  return {
    models: [
      counts(input.model ?? null, freshInput, cacheRead, cacheWrite, output),
    ],
  };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** A host and path as the proxy logged them, with anything a terminal could act on removed, at most 100 characters. */
const printable = (url: string) =>
  url.replace(/[^\x21-\x7e]/g, '').slice(0, 100);

const OPENAI_MODEL_PATHS = ['/v1/responses', '/v1/chat/completions'];

/** A request's path without its query. */
const routeOf = (path: string) => path.replace(/\?[\s\S]*$/, '');

/**
 * A request the logger writes a usage row for once it finishes with a 2xx (`LOGGER_PY` in `assets/static-scripts.ts`):
 * an Anthropic Messages POST, an OpenAI Responses or Chat Completions POST (or a remote compaction), or a model request
 * on Codex's WebSocket.
 */
function isLoggedModelRequest({ method, host, path }: RequestLine): boolean {
  const route = routeOf(path);
  if (host === 'api.anthropic.com')
    return method === 'POST' && route === '/v1/messages';
  if (host !== 'api.openai.com') return false;
  if (method === 'WS') return OPENAI_MODEL_PATHS.includes(route);
  return (
    method === 'POST' &&
    [...OPENAI_MODEL_PATHS, '/v1/responses/compact'].includes(route)
  );
}

/** The generation endpoints of the Anthropic, OpenAI and OpenAI-compatible APIs, on any host, such as a base URL's. */
const GENERATION_ROUTE =
  /^\/v1\/(?:messages|responses(?:\/compact)?|chat\/completions|completions)$/;

/**
 * A request that returns model output, on any host: a POST (or a message on a WebSocket) to a generation endpoint, a
 * Gemini generate call, or Codex's ChatGPT backend, whose WebSocket the proxy sees only as its opening GET. Model and
 * plugin lists, telemetry, file downloads and token counting return no model output, so they aren't.
 */
function isGenerationRequest({ method, host, path }: RequestLine): boolean {
  const route = routeOf(path);
  if (host === 'chatgpt.com')
    return (
      ['GET', 'POST', 'WS'].includes(method) &&
      route.startsWith('/backend-api/codex/responses')
    );
  if (method !== 'POST' && method !== 'WS') return false;
  if (host === 'generativelanguage.googleapis.com')
    return /:(?:generateContent|streamGenerateContent)$/.test(route);
  if (host === 'openrouter.ai')
    return GENERATION_ROUTE.test(route.replace(/^\/api/, ''));
  return GENERATION_ROUTE.test(route);
}

const anthropicUsageSchema = z.object({
  input_tokens: count,
  cache_read_input_tokens: cacheCount,
  cache_creation_input_tokens: count.optional(),
  cache_creation: z
    .object({
      ephemeral_5m_input_tokens: cacheCount,
      ephemeral_1h_input_tokens: cacheCount,
    })
    .default({ ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 }),
  output_tokens: count,
});
const NO_CACHE = { cached_tokens: 0, cache_write_tokens: 0 };

/** An Anthropic Messages usage object's counts, or undefined when it doesn't read. */
function anthropicCounts(
  model: string | null,
  usage: unknown,
): ModelTokens | undefined {
  const u = anthropicUsageSchema.safeParse(usage);
  if (!u.success) return undefined;
  const { cache_creation: split } = u.data;
  // Older responses report only the flat total; newer ones split it by cache lifetime too.
  const write =
    u.data.cache_creation_input_tokens ??
    split.ephemeral_5m_input_tokens + split.ephemeral_1h_input_tokens;
  return counts(
    model,
    u.data.input_tokens,
    u.data.cache_read_input_tokens,
    write,
    u.data.output_tokens,
  );
}

const openAiUsageSchema = z.object({
  input_tokens: count.optional(),
  prompt_tokens: count.optional(),
  output_tokens: count.optional(),
  completion_tokens: count.optional(),
  input_tokens_details: z
    .object({
      cached_tokens: cacheCount,
      cache_write_tokens: cacheCount,
    })
    .nullish(),
  prompt_tokens_details: z
    .object({
      cached_tokens: cacheCount,
      cache_write_tokens: cacheCount,
    })
    .nullish(),
});
const usageRowSchema = z.object({
  model: z.string().nullish(),
  provider: z.literal('openai').optional(),
  usage: z.unknown(),
});

/**
 * One `llm-usage.jsonl` row's counts, or null for a gap: an OpenAI row without usage, or an Anthropic one without
 * output, which every Anthropic response reports.
 */
function usageRowCounts(line: Record<string, unknown>): ModelTokens | null {
  const row = usageRowSchema.safeParse(line);
  if (!row.success) return null;
  const model = row.data.model ?? null;
  if (row.data.provider === undefined) {
    const u = anthropicCounts(model, row.data.usage);
    return u && u.output > 0 ? u : null;
  }
  const u = openAiUsageSchema.safeParse(row.data.usage);
  if (!u.success) return null;
  const input = u.data.input_tokens ?? u.data.prompt_tokens;
  const output = u.data.output_tokens ?? u.data.completion_tokens;
  if (input === undefined || output === undefined) return null;
  const { cached_tokens: cached, cache_write_tokens: written } =
    u.data.input_tokens_details ?? u.data.prompt_tokens_details ?? NO_CACHE;
  return counts(
    model,
    Math.max(0, input - cached - written),
    cached,
    written,
    output,
  );
}

/**
 * The proxy's usage rows, when they cover every model call: every model endpoint the run called is one the logger
 * writes usage for, no billed call was cut off or ended in an error, there is a row for each billed response that
 * finished and no other, no row is a gap, and none of the three logs was trimmed.
 */
function proxyUsage(input: UsageInput): SourceRead {
  const usageLog = whole(input, 'llm-usage.jsonl');
  if (!('text' in usageLog)) return usageLog;
  const finishedLog = whole(input, 'requests.jsonl');
  if (!('text' in finishedLog)) return finishedLog;
  const startedLog = whole(input, 'requests-started.jsonl');
  if (!('text' in startedLog)) return startedLog;
  const finished = requestLines(finishedLog.text, { finished: true });
  const started = requestLines(startedLog.text);
  for (const [name, log] of [
    ['requests.jsonl', finished],
    ['requests-started.jsonl', started],
  ] as const)
    if (log.unreadable > 0)
      return {
        unmeasured: `${log.unreadable} line${log.unreadable === 1 ? '' : 's'} of ${name} ${log.unreadable === 1 ? "doesn't" : "don't"} read as a request`,
      };
  const elsewhere = [...started.requests, ...finished.requests].find(
    (request) => isGenerationRequest(request) && !isLoggedModelRequest(request),
  );
  if (elsewhere)
    return {
      unmeasured: `the agent called a model at ${printable(`${elsewhere.host}${routeOf(elsewhere.path)}`)}, whose usage the proxy doesn't record`,
    };
  const ended = new Set(finished.requests.map((request) => request.id));
  const cutOff =
    started.requests.some(
      (request) => isLoggedModelRequest(request) && !ended.has(request.id),
    ) ||
    finished.requests.some(
      (request) => isLoggedModelRequest(request) && request.status === null,
    );
  if (cutOff)
    return {
      unmeasured:
        'a model call was cut off or failed before its usage was recorded',
    };
  const billed = finished.requests.filter(
    (request) =>
      isLoggedModelRequest(request) &&
      request.status !== null &&
      request.status >= 200 &&
      request.status < 300,
  ).length;
  const { lines, unreadable } = jsonLines(usageLog.text);
  const rows = lines.map(usageRowCounts).filter((row) => row !== null);
  if (unreadable > 0 || rows.length !== lines.length)
    return {
      unmeasured: 'the proxy recorded a model response without its usage',
    };
  if (rows.length === 0)
    return { unmeasured: 'the proxy recorded no model usage' };
  if (rows.length !== billed)
    return {
      unmeasured: `the proxy recorded usage for ${rows.length} model response${rows.length === 1 ? '' : 's'}, and ${billed} finished`,
    };
  const byModel = new Map<string | null, ModelTokens[]>();
  for (const row of rows)
    byModel.set(row.model, [...(byModel.get(row.model) ?? []), row]);
  return {
    models: [...byModel].map(([model, each]) => ({
      model,
      ...sumCounts(each),
    })),
  };
}
