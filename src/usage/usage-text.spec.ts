/**
 * ABOUTME: How `results`, `inspect` and `run` show tokens, over copies of the six review bundles: `results`' table is
 * unchanged and gains one `Tokens:` line summing the measured runs only, `--json` rows carry `usage`, inspect's
 * `Usage` section shows each model's counts or Unmeasured with why, and cost always reads Unmeasured.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  REVIEW_BUNDLES,
  writeReviewBundles,
} from '../__fixtures__/usage-bundles';
import { fakeHost } from '../cli/fake-host';
import { main, type CliContext } from '../cli/main';
import { readUsage } from './read-usage';
import {
  resultsTokensLine,
  tokensWords,
  unmeasuredUsage,
  usageDetail,
  usageSection,
  type UsageRow,
} from './usage-text';

let dir: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-usage-'));
  await writeReviewBundles(join(dir, 'agentpicks-runs'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function output(argv: string[]) {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({}),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: dir,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
  };
  expect(await main(argv, ctx), errors.join('\n')).toBe(0);
  return lines;
}

/** `results`' table and counts over the six bundles as agentpicks printed them before it read tokens. */
const TABLE = [
  'RUN       SETUP           STACK    INTENT  AGENT        MODEL        TIME   PICK',
  'e34119c7  error-tracking  nextjs   add     claude-code  opus[1m]     3m46s  Unmeasured',
  '1f5a759c  error-tracking  nextjs   add     codex        gpt-6.1-sol  4m54s  Unmeasured',
  'b3369d1e  error-tracking  nextjs   add     claude-code  opus[1m]     2m54s  Unmeasured',
  '95a123de  error-tracking  express  add     codex        gpt-6-luna   1m44s  Unmeasured',
  '740e305f  error-tracking  express  add     claude-code  opus[1m]     1m40s  Unmeasured',
  '280d9b61  error-tracking  express  add     claude-code  opus[1m]     1m38s  Unmeasured',
  '',
  'error-tracking: Unmeasured 6 (6 runs)',
  '  claude-code on express: Unmeasured 2 (2 runs)',
  '  claude-code on nextjs: Unmeasured 2 (2 runs)',
  '  codex on express: Unmeasured 1 (1 run)',
  '  codex on nextjs: Unmeasured 1 (1 run)',
];
const NOTES = REVIEW_BUNDLES.map(
  ({ runId }) =>
    `${runId.slice(0, 8)} is Unmeasured: the dependency manifests are missing; the diff is missing`,
);
const TOKENS = 'Tokens: 1.2M input, 11k output over 3 of 6 runs; 3 Unmeasured.';

describe('results', () => {
  it('keeps the table and counts, then sums the three measured runs and counts the three Unmeasured', async () => {
    const order = [
      'e34119c7',
      '1f5a759c',
      'b3369d1e',
      '95a123de',
      '740e305f',
      '280d9b61',
    ];
    const notes = order.map((id) => NOTES.find((note) => note.startsWith(id)));
    expect(await output(['results'])).toEqual([
      ...TABLE,
      '',
      TOKENS,
      '',
      ...notes,
    ]);
  });

  it('prints the same line as a paragraph of its own in Markdown, after the unchanged table and counts', async () => {
    const lines = await output(['results', '--markdown']);
    expect(lines.slice(0, 16)).toEqual([
      '## Agent Picks results',
      '',
      '| Run | Setup | Stack | Intent | Agent | Model | Time | Pick |',
      '| --- | --- | --- | --- | --- | --- | --- | --- |',
      '| `e34119c7` | `error-tracking` | `nextjs` | `add` | `claude-code` | `opus[1m]` | `3m46s` | `Unmeasured` |',
      '| `1f5a759c` | `error-tracking` | `nextjs` | `add` | `codex` | `gpt-6.1-sol` | `4m54s` | `Unmeasured` |',
      '| `b3369d1e` | `error-tracking` | `nextjs` | `add` | `claude-code` | `opus[1m]` | `2m54s` | `Unmeasured` |',
      '| `95a123de` | `error-tracking` | `express` | `add` | `codex` | `gpt-6-luna` | `1m44s` | `Unmeasured` |',
      '| `740e305f` | `error-tracking` | `express` | `add` | `claude-code` | `opus[1m]` | `1m40s` | `Unmeasured` |',
      '| `280d9b61` | `error-tracking` | `express` | `add` | `claude-code` | `opus[1m]` | `1m38s` | `Unmeasured` |',
      '',
      '- `error-tracking`: `Unmeasured` 6 (6 runs)',
      '  - `claude-code` on `express`: `Unmeasured` 2 (2 runs)',
      '  - `claude-code` on `nextjs`: `Unmeasured` 2 (2 runs)',
      '  - `codex` on `express`: `Unmeasured` 1 (1 run)',
      '  - `codex` on `nextjs`: `Unmeasured` 1 (1 run)',
    ]);
    expect(lines.slice(16, 19)).toEqual(['', TOKENS, '']);
  });

  it('gives each --json row its usage: the four counts and their input sum, or nulls and why', async () => {
    const rows = JSON.parse(
      (await output(['results', '--json'])).join('\n'),
    ) as {
      runId: string;
      usage: UsageRow;
    }[];
    const usage = Object.fromEntries(
      rows.map((row) => [row.runId.slice(0, 8), row.usage]),
    );
    expect(usage['280d9b61']).toEqual({
      freshInput: 18,
      cacheRead: 175_788,
      cacheWrite: 10_995,
      output: 4_504,
      totalInput: 186_801,
      source: 'claude-code-result',
      unmeasured: null,
      beforeEarlyStop: null,
    });
    expect(usage['1f5a759c']).toEqual({
      freshInput: 39_345,
      cacheRead: 781_056,
      cacheWrite: 0,
      output: 4_393,
      totalInput: 820_401,
      source: 'codex-turns',
      unmeasured: null,
      beforeEarlyStop: null,
    });
    expect(usage['740e305f']).toEqual(
      unmeasuredUsage('stopped before Claude Code reported its usage'),
    );
  });
});

describe('the Tokens line under results', () => {
  const measured = (totalInput: number, output: number): UsageRow => ({
    freshInput: totalInput,
    cacheRead: 0,
    cacheWrite: 0,
    output,
    totalInput,
    source: 'proxy',
    unmeasured: null,
    beforeEarlyStop: null,
  });
  const gap = unmeasuredUsage('the proxy recorded no model usage');
  const stopped: UsageRow = {
    ...unmeasuredUsage('stopped before Claude Code reported its usage'),
    beforeEarlyStop: {
      freshInput: 24,
      cacheRead: 244_637,
      cacheWrite: 13_212,
      totalInput: 257_873,
    },
  };

  it('says how many runs it sums in each state, and never counts an Unmeasured run as zero', () => {
    expect(resultsTokensLine([])).toBeNull();
    expect(resultsTokensLine([measured(950, 40)])).toBe(
      'Tokens: 950 input, 40 output over 1 run.',
    );
    expect(
      resultsTokensLine([measured(186_801, 4_504), measured(820_401, 4_393)]),
    ).toBe('Tokens: 1M input, 8.9k output over 2 runs.');
    expect(resultsTokensLine([measured(186_801, 4_504), gap])).toBe(
      'Tokens: 190k input, 4.5k output over 1 of 2 runs; 1 Unmeasured.',
    );
    expect(resultsTokensLine([gap])).toBe('Tokens: Unmeasured over 1 run.');
    expect(resultsTokensLine([gap, gap])).toBe(
      'Tokens: Unmeasured over 2 runs.',
    );
  });

  it("counts an early-stopped run as Unmeasured and sums its turns' input apart, never with whole runs", () => {
    expect(resultsTokensLine([measured(186_801, 4_504), stopped, gap])).toBe(
      "Tokens: 190k input, 4.5k output over 1 of 3 runs; 2 Unmeasured. 260k input in the turns before 1 run's early stop.",
    );
    expect(resultsTokensLine([stopped, stopped])).toBe(
      "Tokens: Unmeasured over 2 runs. 520k input in the turns before 2 runs' early stops.",
    );
  });
});

describe("a run's Tokens line", () => {
  it('shows all input with its cache reads and writes, then output, or Unmeasured with why', () => {
    expect(
      tokensWords({
        freshInput: 18,
        cacheRead: 175_788,
        cacheWrite: 10_995,
        output: 4_504,
        totalInput: 186_801,
        source: 'claude-code-result',
        unmeasured: null,
        beforeEarlyStop: null,
      }),
    ).toBe(
      '186,801 input (175,788 cache read, 10,995 cache write), 4,504 output',
    );
    expect(
      tokensWords(
        unmeasuredUsage('stopped before Claude Code reported its usage'),
      ),
    ).toBe('Unmeasured (stopped before Claude Code reported its usage)');
  });

  it("labels an early-stopped Claude Code run's input as its turns before the stop, with output Unmeasured", () => {
    expect(
      tokensWords({
        ...unmeasuredUsage('stopped before Claude Code reported its usage'),
        beforeEarlyStop: {
          freshInput: 24,
          cacheRead: 244_637,
          cacheWrite: 13_212,
          totalInput: 257_873,
        },
      }),
    ).toBe(
      '257,873 input (244,637 cache read, 13,212 cache write) in the turns before the early stop, output Unmeasured (stopped before Claude Code reported its usage)',
    );
  });
});

describe('inspect', () => {
  const section = (lines: string[]) =>
    lines.slice(lines.indexOf('Usage'), lines.indexOf('Changes') - 1);
  const COST =
    "  Cost: Unmeasured (agentpicks counts tokens; your provider's billing shows the cost)";

  it("shows each model's counts and the source, and the cost as Unmeasured", async () => {
    expect(section(await output(['inspect', '280d9b61']))).toEqual([
      'Usage',
      "  Source: Claude Code's result event",
      '  MODEL            FRESH INPUT  CACHE READ  CACHE WRITE  OUTPUT',
      '  claude-opus-5-5           18     175,788       10,995   4,504',
      COST,
    ]);
    expect(section(await output(['inspect', '1f5a759c']))).toEqual([
      'Usage',
      "  Source: Codex's completed turns",
      '  MODEL        FRESH INPUT  CACHE READ  CACHE WRITE  OUTPUT',
      '  gpt-6.1-sol       39,345     781,056            0   4,393',
      COST,
    ]);
  });

  it("labels a Codex run's total Unmeasured only when Codex ran its own default model", () => {
    const { artifacts } = REVIEW_BUNDLES.find(({ runId }) =>
      runId.startsWith('1f5a759c'),
    )!;
    const row = (model?: string) =>
      usageSection(
        usageDetail(
          readUsage({
            agent: 'codex',
            artifacts,
            truncated: new Set(),
            ...(model ? { model } : {}),
          }),
        ),
        (text) => text,
      )[3];
    expect(row()).toBe(
      '  Unmeasured       39,345     781,056            0   4,393',
    );
    expect(row('gpt-6.1-sol')).toBe(
      '  gpt-6.1-sol       39,345     781,056            0   4,393',
    );
  });

  it('shows why an early-stopped run is Unmeasured', async () => {
    expect(section(await output(['inspect', 'e34119c7']))).toEqual([
      'Usage',
      '  Tokens: Unmeasured (stopped before Claude Code reported its usage)',
      COST,
    ]);
  });

  it('prints usage with each model and the cost in --json', async () => {
    const run = JSON.parse(
      (await output(['inspect', '280d9b61', '--json'])).join('\n'),
    ) as {
      usage: unknown;
      result: { usage: UsageRow };
    };
    expect(run.usage).toEqual({
      ...run.result.usage,
      models: [
        {
          model: 'claude-opus-5-5',
          freshInput: 18,
          cacheRead: 175_788,
          cacheWrite: 10_995,
          output: 4_504,
          totalInput: 186_801,
        },
      ],
      cost: null,
      costUnmeasured:
        "agentpicks counts tokens; your provider's billing shows the cost.",
    });
    const codex = JSON.parse(
      (await output(['inspect', '1f5a759c', '--json'])).join('\n'),
    ) as { usage: { models: { model: string | null }[] } };
    expect(codex.usage.models.map((model) => model.model)).toEqual([
      'gpt-6.1-sol',
    ]);
  });
});
