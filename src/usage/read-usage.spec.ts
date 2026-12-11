/**
 * ABOUTME: The token reader over copies of the six review bundles (spec 50 § 4.2's mapping table) and over proxy logs
 * built to each coverage rule: a run's tokens count only where a source proves the whole run's usage, and otherwise
 * read Unmeasured with why, never zero.
 */
import { describe, expect, it } from 'vitest';

import { REVIEW_BUNDLES } from '../__fixtures__/usage-bundles';
import type { RunArtifactName, RunArtifacts } from '../run/sandbox-run';
import { readUsage, type RunUsage, type UsageInput } from './read-usage';

const review = (prefix: string) => {
  const bundle = REVIEW_BUNDLES.find(({ runId }) => runId.startsWith(prefix));
  if (!bundle) throw new Error(`no review bundle ${prefix}`);
  return bundle;
};

const usageOf = (prefix: string) => {
  const { agent, artifacts } = review(prefix);
  return readUsage({ agent: agent.kind, artifacts, truncated: new Set() });
};

const total = (usage: RunUsage) =>
  usage.source === null ? usage : { source: usage.source, ...usage.total };

describe('the review bundles', () => {
  it('reads Codex turns with fresh input apart from cache reads, as § 4.2 maps 1f5a759c', () => {
    expect(total(usageOf('1f5a759c'))).toEqual({
      source: 'codex-turns',
      freshInput: 39_345,
      cacheRead: 781_056,
      cacheWrite: 0,
      totalInput: 820_401,
      output: 4_393,
    });
    expect(total(usageOf('95a123de'))).toEqual({
      source: 'codex-turns',
      freshInput: 37_192,
      cacheRead: 163_712,
      cacheWrite: 0,
      totalInput: 200_904,
      output: 2_514,
    });
  });

  it("reads Claude Code's modelUsage for the whole run, as § 4.2 maps 280d9b61, per model", () => {
    const usage = usageOf('280d9b61');
    expect(total(usage)).toEqual({
      source: 'claude-code-result',
      freshInput: 18,
      cacheRead: 175_788,
      cacheWrite: 10_995,
      totalInput: 186_801,
      output: 4_504,
    });
    expect(usage.source !== null && usage.models).toEqual([
      {
        model: 'claude-opus-5-5',
        freshInput: 18,
        cacheRead: 175_788,
        cacheWrite: 10_995,
        totalInput: 186_801,
        output: 4_504,
      },
    ]);
  });

  it('reads each early-stopped Claude Code run as Unmeasured, with no turns counted where the messages have no ids', () => {
    for (const prefix of ['740e305f', 'b3369d1e', 'e34119c7'])
      expect(usageOf(prefix)).toEqual({
        source: null,
        unmeasured: 'stopped before Claude Code reported its usage',
      });
  });
});

/** A Claude Code transcript ending in a result with `modelUsage`. */
const claudeResult = (modelUsage: unknown) =>
  `${JSON.stringify({ type: 'assistant', message: { content: [] } })}\n${JSON.stringify({ type: 'result', subtype: 'success', modelUsage, total_cost_usd: 1.5 })}\n`;

const modelCounts = (
  input: number,
  read: number,
  write: number,
  out: number,
) => ({
  inputTokens: input,
  cacheReadInputTokens: read,
  cacheCreationInputTokens: write,
  outputTokens: out,
  costUSD: 0.5,
});

const input = (
  agent: UsageInput['agent'],
  artifacts: RunArtifacts,
  truncated: RunArtifactName[] = [],
): UsageInput => ({ agent, artifacts, truncated: new Set(truncated) });

describe('Claude Code', () => {
  it('counts every model in modelUsage, subagents and helpers included, and totals them', () => {
    const usage = readUsage(
      input('claude_code', {
        'transcript.jsonl': claudeResult({
          'claude-opus-5-5': modelCounts(10, 1000, 200, 300),
          'claude-haiku-5-5': modelCounts(5, 50, 0, 20),
        }),
      }),
    );
    expect(usage).toEqual({
      source: 'claude-code-result',
      total: {
        freshInput: 15,
        cacheRead: 1050,
        cacheWrite: 200,
        totalInput: 1265,
        output: 320,
      },
      models: [
        {
          model: 'claude-opus-5-5',
          freshInput: 10,
          cacheRead: 1000,
          cacheWrite: 200,
          totalInput: 1210,
          output: 300,
        },
        {
          model: 'claude-haiku-5-5',
          freshInput: 5,
          cacheRead: 50,
          cacheWrite: 0,
          totalInput: 55,
          output: 20,
        },
      ],
    });
  });

  it('reads Unmeasured with why when the result is missing, its modelUsage is, or the transcript was trimmed', () => {
    const transcript = claudeResult({
      'claude-opus-5-5': modelCounts(1, 2, 3, 4),
    });
    expect(
      readUsage(
        input('claude_code', { 'transcript.jsonl': '{"type":"assistant"}\n' }),
      ),
    ).toEqual({
      source: null,
      unmeasured: 'Claude Code ended without reporting its usage',
    });
    expect(
      readUsage(
        input('claude_code', { 'transcript.jsonl': '{"type":"result"}\n' }),
      ),
    ).toEqual({
      source: null,
      unmeasured: "Claude Code's result event holds no usage per model",
    });
    expect(
      readUsage(
        input('claude_code', {
          'transcript.jsonl': claudeResult({
            'claude-opus-5-5': { inputTokens: 1 },
          }),
        }),
      ),
    ).toEqual({
      source: null,
      unmeasured: "Claude Code's result event holds no usage per model",
    });
    expect(
      readUsage(
        input('claude_code', { 'transcript.jsonl': transcript }, [
          'transcript.jsonl',
        ]),
      ),
    ).toEqual({
      source: null,
      unmeasured: 'transcript.jsonl was cut short at its size limit',
    });
    expect(readUsage(input('claude_code', {}))).toEqual({
      source: null,
      unmeasured: 'the bundle has no transcript.jsonl',
    });
  });
});

/**
 * An assistant event as Claude Code's stream-json writes one per content block: the message's id and usage, with the
 * placeholder output count a turn reports before it finishes.
 */
const assistant = (id: string | undefined, read: number, write: number) =>
  JSON.stringify({
    type: 'assistant',
    message: {
      ...(id && { id }),
      model: 'claude-opus-5-5',
      content: [],
      usage: {
        input_tokens: 2,
        cache_creation_input_tokens: write,
        cache_read_input_tokens: read,
        cache_creation: {
          ephemeral_5m_input_tokens: write,
          ephemeral_1h_input_tokens: 0,
        },
        output_tokens: 8,
      },
    },
  });

const STOPPED = '{"killed":true,"graceSec":60}';

describe("an early-stopped Claude Code run's turns", () => {
  const turns = [
    assistant('msg_1', 25_612, 1_197),
    assistant('msg_1', 25_612, 1_197),
    '{"type":"user","message":{"role":"user","content":[]}}',
    assistant('msg_2', 26_809, 400),
    '{"type":"system","subtype":"init"}',
  ].join('\n');

  it('sums the input of each message once and reads no output, beside the Unmeasured run', () => {
    expect(
      readUsage(
        input('claude_code', {
          'transcript.jsonl': `${turns}\n`,
          'earlystop.json': STOPPED,
        }),
      ),
    ).toEqual({
      source: null,
      unmeasured: 'stopped before Claude Code reported its usage',
      beforeEarlyStop: {
        freshInput: 4,
        cacheRead: 52_421,
        cacheWrite: 1_597,
        totalInput: 54_022,
      },
    });
  });

  it("reads the result's whole-run usage when there is one, and no turns for a run the early stop didn't end", () => {
    const finished = `${turns}\n${JSON.stringify({ type: 'result', modelUsage: { 'claude-opus-5-5': modelCounts(4, 52_421, 1_597, 900) } })}\n`;
    expect(
      readUsage(
        input('claude_code', {
          'transcript.jsonl': finished,
          'earlystop.json': STOPPED,
        }),
      ).source,
    ).toBe('claude-code-result');
    expect(
      readUsage(input('claude_code', { 'transcript.jsonl': `${turns}\n` })),
    ).toEqual({
      source: null,
      unmeasured: 'Claude Code ended without reporting its usage',
    });
  });

  it("keeps Unmeasured alone when no turn reported usage, a turn has no id or its usage doesn't read, or the transcript was trimmed", () => {
    const stopped = (transcript: string, truncated: RunArtifactName[] = []) =>
      readUsage(
        input(
          'claude_code',
          { 'transcript.jsonl': transcript, 'earlystop.json': STOPPED },
          truncated,
        ),
      );
    const alone = {
      source: null,
      unmeasured: 'stopped before Claude Code reported its usage',
    };
    expect(stopped('{"type":"assistant","message":{"content":[]}}\n')).toEqual(
      alone,
    );
    expect(stopped(`${turns}\n${assistant(undefined, 1, 1)}\n`)).toEqual(alone);
    expect(
      stopped(
        `${turns}\n${JSON.stringify({ type: 'assistant', message: { id: 'msg_3', usage: { input_tokens: 1 } } })}\n`,
      ),
    ).toEqual(alone);
    expect(stopped(`${turns}\n`, ['transcript.jsonl'])).toEqual({
      source: null,
      unmeasured: 'transcript.jsonl was cut short at its size limit',
    });
  });

  it("reads the proxy's whole-run usage first when its capture covers every call", () => {
    const artifacts = {
      ...proxyLogs(COVERED, COVERED_ROWS),
      'transcript.jsonl': `${turns}\n`,
      'earlystop.json': STOPPED,
    };
    expect(readUsage(input('claude_code', artifacts)).source).toBe('proxy');
  });
});

const turn = (usage: Record<string, number>) =>
  `{"type":"turn.started"}\n${JSON.stringify({ type: 'turn.completed', usage })}\n`;

describe('Codex', () => {
  const finished = { 'meta.json': '{"exitCode": 0}' };

  it('sums every completed turn, taking cache reads and writes out of its input', () => {
    const usage = readUsage(
      input('codex', {
        ...finished,
        'transcript.jsonl':
          turn({
            input_tokens: 1000,
            cached_input_tokens: 600,
            cache_write_input_tokens: 100,
            output_tokens: 50,
          }) +
          turn({
            input_tokens: 500,
            cached_input_tokens: 400,
            output_tokens: 20,
          }),
      }),
    );
    expect(usage).toEqual({
      source: 'codex-turns',
      total: {
        freshInput: 400,
        cacheRead: 1000,
        cacheWrite: 100,
        totalInput: 1500,
        output: 70,
      },
      models: [
        {
          model: null,
          freshInput: 400,
          cacheRead: 1000,
          cacheWrite: 100,
          totalInput: 1500,
          output: 70,
        },
      ],
    });
  });

  it('names the model Codex was asked for, and none for its own default', () => {
    const artifacts = {
      ...finished,
      'transcript.jsonl': turn({ input_tokens: 10, output_tokens: 5 }),
    };
    const modelOf = (usage: RunUsage) =>
      usage.source === null ? usage : usage.models.map((m) => m.model);
    expect(
      modelOf(readUsage({ ...input('codex', artifacts), model: 'gpt-6-luna' })),
    ).toEqual(['gpt-6-luna']);
    expect(modelOf(readUsage(input('codex', artifacts)))).toEqual([null]);
  });

  it('reads Unmeasured when a turn never completed, Codex was stopped, a turn is malformed or the logs are cut', () => {
    const done = turn({ input_tokens: 10, output_tokens: 5 });
    const cases: [RunArtifacts, RunArtifactName[], string][] = [
      [
        { ...finished, 'transcript.jsonl': `${done}{"type":"turn.started"}\n` },
        [],
        '1 of 2 Codex turns completed',
      ],
      [
        { ...finished, 'transcript.jsonl': '{"type":"thread.started"}\n' },
        [],
        'Codex reported no usage',
      ],
      [
        {
          'meta.json': '{"exitCode": 143}',
          'earlystop.json': '{"reason":"install","killed":true}',
          'transcript.jsonl': done,
        },
        [],
        'Codex was stopped before it finished',
      ],
      [
        { 'meta.json': '{"exitCode": 124}', 'transcript.jsonl': done },
        [],
        'Codex was stopped before it finished',
      ],
      [{ 'transcript.jsonl': done }, [], 'the bundle has no meta.json'],
      [
        { ...finished, 'transcript.jsonl': turn({ input_tokens: 10 }) },
        [],
        "a Codex turn's usage doesn't read",
      ],
      [
        { ...finished, 'transcript.jsonl': done },
        ['transcript.jsonl'],
        'transcript.jsonl was cut short at its size limit',
      ],
    ];
    for (const [artifacts, truncated, unmeasured] of cases)
      expect(readUsage(input('codex', artifacts, truncated))).toEqual({
        source: null,
        unmeasured,
      });
  });
});

/** One request in both proxy logs, finished with `end` (a status or an error), or only started when `end` is null. */
interface Call {
  id: string;
  method?: string;
  host?: string;
  path?: string;
  end?: { status: number } | { error: string } | null;
}

function proxyLogs(calls: Call[], usage: unknown[]): RunArtifacts {
  const line = ({
    id,
    method = 'POST',
    host = 'api.anthropic.com',
    path = '/v1/messages?beta=true',
  }: Call) => ({
    t: 1,
    id,
    method,
    host,
    path,
  });
  const jsonl = (rows: unknown[]) =>
    rows.map((row) => `${JSON.stringify(row)}\n`).join('');
  return {
    'requests-started.jsonl': jsonl(calls.map(line)),
    'requests.jsonl': jsonl(
      calls.flatMap((call) => {
        const end = call.end === undefined ? { status: 200 } : call.end;
        return end === null ? [] : [{ ...line(call), ...end }];
      }),
    ),
    'llm-usage.jsonl': jsonl(usage),
  };
}

const anthropicRow = (output = 40) => ({
  t: 1,
  model: 'claude-sonnet-5-5',
  usage: {
    input_tokens: 10,
    cache_read_input_tokens: 1000,
    cache_creation_input_tokens: 100,
    output_tokens: output,
  },
});
const openAiRow = (
  usage: unknown = {
    input_tokens: 500,
    input_tokens_details: { cached_tokens: 300 },
    output_tokens: 25,
  },
) => ({
  provider: 'openai',
  model: 'gpt-6-luna',
  usage,
  t: 1,
});

/** Two Anthropic calls and an OpenAI Responses call, every one finished with its usage row. */
const COVERED: Call[] = [
  { id: 'a1' },
  { id: 'a2' },
  { id: 'o1', host: 'api.openai.com', path: '/v1/responses' },
  // Not a model call: a registry fetch writes no usage row.
  { id: 'n1', method: 'GET', host: 'registry.npmjs.org', path: '/next' },
];
const COVERED_ROWS = [anthropicRow(), anthropicRow(), openAiRow()];

describe('the proxy', () => {
  it('counts a capture holding a usage row for every billed response, per model', () => {
    expect(
      readUsage(input('opencode', proxyLogs(COVERED, COVERED_ROWS))),
    ).toEqual({
      source: 'proxy',
      total: {
        freshInput: 220,
        cacheRead: 2300,
        cacheWrite: 200,
        totalInput: 2720,
        output: 105,
      },
      models: [
        {
          model: 'claude-sonnet-5-5',
          freshInput: 20,
          cacheRead: 2000,
          cacheWrite: 200,
          totalInput: 2220,
          output: 80,
        },
        {
          model: 'gpt-6-luna',
          freshInput: 200,
          cacheRead: 300,
          cacheWrite: 0,
          totalInput: 500,
          output: 25,
        },
      ],
    });
  });

  it("counts Codex's model calls on its WebSocket, one usage row each", () => {
    const calls: Call[] = [
      {
        id: 'ws',
        method: 'GET',
        host: 'api.openai.com',
        path: '/v1/responses',
        end: { status: 101 },
      },
      {
        id: 'ws#1',
        method: 'WS',
        host: 'api.openai.com',
        path: '/v1/responses',
      },
    ];
    expect(readUsage(input('pi', proxyLogs(calls, [openAiRow()]))).source).toBe(
      'proxy',
    );
  });

  it("counts an API-key Codex run's capture beside its ChatGPT model list, plugin list and telemetry", () => {
    const calls: Call[] = [
      {
        id: 'm',
        method: 'GET',
        host: 'chatgpt.com',
        path: '/backend-api/codex/models?client_version=0.174.0',
      },
      {
        id: 'p',
        method: 'GET',
        host: 'chatgpt.com',
        path: '/backend-api/plugins/featured',
      },
      {
        id: 'x',
        host: 'ab.chatgpt.com',
        path: '/otlp/v1/metrics',
        end: { status: 202 },
      },
      {
        id: 'ws',
        method: 'GET',
        host: 'api.openai.com',
        path: '/v1/responses',
        end: { status: 101 },
      },
      {
        id: 'ws#1',
        method: 'WS',
        host: 'api.openai.com',
        path: '/v1/responses',
      },
    ];
    const artifacts = {
      ...proxyLogs(calls, [openAiRow()]),
      'meta.json': '{"exitCode": 0}',
      // A turn that never completed sends Codex's usage to the proxy.
      'transcript.jsonl': '{"type":"turn.started"}\n',
    };
    expect(readUsage(input('codex', artifacts))).toEqual({
      source: 'proxy',
      total: {
        freshInput: 200,
        cacheRead: 300,
        cacheWrite: 0,
        totalInput: 500,
        output: 25,
      },
      models: [
        {
          model: 'gpt-6-luna',
          freshInput: 200,
          cacheRead: 300,
          cacheWrite: 0,
          totalInput: 500,
          output: 25,
        },
      ],
    });
  });

  it('counts a capture beside token counting, which returns no model output', () => {
    const calls: Call[] = [
      ...COVERED,
      { id: 'c1', path: '/v1/messages/count_tokens' },
    ];
    expect(
      readUsage(input('opencode', proxyLogs(calls, COVERED_ROWS))).source,
    ).toBe('proxy');
  });

  it('counts a Claude Code run stopped before its result, when its capture covers every call', () => {
    const artifacts = {
      ...proxyLogs(COVERED, COVERED_ROWS),
      'transcript.jsonl': '{"type":"assistant"}\n',
      'earlystop.json': '{"killed":true}',
    };
    expect(readUsage(input('claude_code', artifacts)).source).toBe('proxy');
  });

  it('reads Unmeasured for each gap in coverage', () => {
    const cases: [RunArtifacts, RunArtifactName[], string][] = [
      [
        proxyLogs([...COVERED, { id: 'a3', end: null }], COVERED_ROWS),
        [],
        'a model call was cut off or failed before its usage was recorded',
      ],
      [
        proxyLogs(
          [...COVERED, { id: 'a3', end: { error: 'Client disconnected.' } }],
          COVERED_ROWS,
        ),
        [],
        'a model call was cut off or failed before its usage was recorded',
      ],
      [
        proxyLogs([...COVERED, { id: 'a3' }], COVERED_ROWS),
        [],
        'the proxy recorded usage for 3 model responses, and 4 finished',
      ],
      [
        proxyLogs(COVERED, [anthropicRow(), anthropicRow(), openAiRow(null)]),
        [],
        'the proxy recorded a model response without its usage',
      ],
      [
        proxyLogs(COVERED, [anthropicRow(), anthropicRow(0), openAiRow()]),
        [],
        'the proxy recorded a model response without its usage',
      ],
      [
        proxyLogs(
          [...COVERED, { id: 'g1', host: 'llm-gateway.example.test' }],
          COVERED_ROWS,
        ),
        [],
        "the agent called a model at llm-gateway.example.test/v1/messages, whose usage the proxy doesn't record",
      ],
      [
        proxyLogs(
          [
            {
              id: 'g1',
              host: 'chatgpt.com',
              path: '/backend-api/codex/responses',
              method: 'GET',
              end: { status: 101 },
            },
          ],
          [],
        ),
        [],
        "the agent called a model at chatgpt.com/backend-api/codex/responses, whose usage the proxy doesn't record",
      ],
      [
        proxyLogs(
          [
            ...COVERED,
            { id: 'l1', host: 'api.openai.com', path: '/v1/completions' },
          ],
          COVERED_ROWS,
        ),
        [],
        "the agent called a model at api.openai.com/v1/completions, whose usage the proxy doesn't record",
      ],
      ...[':generateContent', ':streamGenerateContent'].map(
        (call): [RunArtifacts, RunArtifactName[], string] => [
          proxyLogs(
            [
              ...COVERED,
              {
                id: 'g1',
                host: 'generativelanguage.googleapis.com',
                path: `/v1beta/models/gemini-3-flash${call}?alt=sse`,
              },
            ],
            COVERED_ROWS,
          ),
          [],
          `the agent called a model at generativelanguage.googleapis.com/v1beta/models/gemini-3-flash${call}, whose usage the proxy doesn't record`,
        ],
      ),
      [proxyLogs([], []), [], 'the proxy recorded no model usage'],
      [
        { ...proxyLogs(COVERED, COVERED_ROWS), 'requests.jsonl': '{"id":\n' },
        [],
        "1 line of requests.jsonl doesn't read as a request",
      ],
      ...(
        ['llm-usage.jsonl', 'requests.jsonl', 'requests-started.jsonl'] as const
      ).map((name): [RunArtifacts, RunArtifactName[], string] => [
        proxyLogs(COVERED, COVERED_ROWS),
        [name],
        `${name} was cut short at its size limit`,
      ]),
      [
        Object.fromEntries(
          Object.entries(proxyLogs(COVERED, COVERED_ROWS)).filter(
            ([name]) => name !== 'llm-usage.jsonl',
          ),
        ),
        [],
        'the bundle has no llm-usage.jsonl',
      ],
    ];
    for (const [artifacts, truncated, unmeasured] of cases)
      expect(
        readUsage(input('opencode', artifacts, truncated)),
        unmeasured,
      ).toEqual({ source: null, unmeasured });
  });

  it("gives the agent's own reason when neither its transcript nor the proxy covers the run", () => {
    const { artifacts } = review('e34119c7');
    expect(readUsage(input('claude_code', artifacts))).toEqual({
      source: null,
      unmeasured: 'stopped before Claude Code reported its usage',
    });
    expect(readUsage(input('muse_code', artifacts))).toEqual({
      source: null,
      unmeasured:
        "the agent called a model at llm-gateway.example.test/v1/messages, whose usage the proxy doesn't record",
    });
  });
});
