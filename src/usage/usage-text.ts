/**
 * ABOUTME: A bundle's token usage as each command shows it: the `usage` object `results --json` and `inspect --json`
 * print, the `Tokens:` line under a run's pick, the `Tokens:` line under `results`' counts, and inspect's `Usage`
 * section with each model's counts. A run whose usage the bundle can't prove reads `Unmeasured` with why, and is
 * never counted as zero; an early-stopped Claude Code run's input in the turns before the stop shows beside it, labelled,
 * and is never summed with whole runs. Cost always reads `Unmeasured`.
 */

import type { BundleOnDisk } from '../cli/upload';
import type { RunArtifactName } from '../run/sandbox-run';
import {
  readUsage,
  USAGE_ARTIFACTS,
  sumCounts,
  type InputCounts,
  type ModelTokens,
  type RunUsage,
  type UsageSource,
} from './read-usage';

/** A run's usage as `--json` prints it: the four counts and their input sum, or nulls with the reason. */
export interface UsageRow {
  freshInput: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  output: number | null;
  totalInput: number | null;
  source: UsageSource | null;
  /** Why the counts are Unmeasured; null when they are measured. */
  unmeasured: string | null;
  /**
   * An Unmeasured Claude Code run the early stop ended: its input summed over the turns before the stop, with no
   * output count. Null for any other run.
   */
  beforeEarlyStop: InputCounts | null;
}

/** Inspect's usage: the row, each model's counts, and the cost, which agentpicks never measures. */
export interface UsageDetail extends UsageRow {
  models: ModelTokens[];
  cost: null;
  costUnmeasured: string;
}

const COST_UNMEASURED =
  "agentpicks counts tokens; your provider's billing shows the cost";

/** The usage of a bundle `readBundle` already read and checked. */
export function bundleUsage(bundle: BundleOnDisk): RunUsage {
  const { kind, model } = bundle.manifest.agent;
  return readUsage({
    agent: kind,
    ...(model === 'default' ? {} : { model }),
    artifacts: Object.fromEntries(
      USAGE_ARTIFACTS.flatMap((name) => {
        const bytes = bundle.contents.get(name);
        return bytes ? [[name, bytes.toString('utf8')]] : [];
      }),
    ),
    truncated: new Set<RunArtifactName>(
      bundle.manifest.artifacts
        .filter(({ truncation }) => truncation !== undefined)
        .map(({ name }) => name),
    ),
  });
}

export function usageRow(usage: RunUsage): UsageRow {
  if (usage.source === null)
    return {
      ...unmeasuredUsage(usage.unmeasured),
      beforeEarlyStop: usage.beforeEarlyStop ?? null,
    };
  return {
    ...usage.total,
    source: usage.source,
    unmeasured: null,
    beforeEarlyStop: null,
  };
}

/** The row of a run whose usage can't be read, such as one whose bundle doesn't read. */
export function unmeasuredUsage(reason: string): UsageRow {
  return {
    freshInput: null,
    cacheRead: null,
    cacheWrite: null,
    output: null,
    totalInput: null,
    source: null,
    unmeasured: reason,
    beforeEarlyStop: null,
  };
}

export function usageDetail(usage: RunUsage): UsageDetail {
  return {
    ...usageRow(usage),
    models: usage.source === null ? [] : usage.models,
    cost: null,
    costUnmeasured: `${COST_UNMEASURED}.`,
  };
}

const exact = new Intl.NumberFormat('en-US');
const compact = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumSignificantDigits: 2,
});

/** A count in two significant figures, as `results` sums runs: `1.2M`, `11k`, `950`. */
const short = (n: number) => compact.format(n).replace(/K$/, 'k');

/** A reason inside parentheses: one line, without its full stop. */
const clause = (reason: string) =>
  reason.replace(/\s+/g, ' ').trim().replace(/\.$/, '');

/** Input with the cache reads and writes among it: `186,801 input (175,788 cache read, 10,995 cache write)`. */
const inputWords = ({
  totalInput,
  cacheRead,
  cacheWrite,
}: Omit<InputCounts, 'freshInput'>) =>
  `${exact.format(totalInput)} input (${exact.format(cacheRead)} cache read, ${exact.format(cacheWrite)} cache write)`;

/**
 * The text after `Tokens:` under a run's pick: `186,801 input (175,788 cache read, 10,995 cache write), 4,504
 * output`, or `Unmeasured (<why>)`. An early-stopped Claude Code run with turns before the stop reads `<input> in the
 * turns before the early stop, output Unmeasured (<why>)`.
 */
export function tokensWords(row: UsageRow): string {
  const { totalInput, cacheRead, cacheWrite, output } = row;
  const why = `(${clause(row.unmeasured ?? 'no reason recorded')})`;
  if (row.beforeEarlyStop)
    return `${inputWords(row.beforeEarlyStop)} in the turns before the early stop, output Unmeasured ${why}`;
  if (
    totalInput === null ||
    cacheRead === null ||
    cacheWrite === null ||
    output === null
  )
    return `Unmeasured ${why}`;
  return `${inputWords({ totalInput, cacheRead, cacheWrite })}, ${exact.format(output)} output`;
}

const runsWord = (n: number) => `${n} run${n === 1 ? '' : 's'}`;

/**
 * The line under `results`' counts: the measured runs' input and output summed, and how many runs are Unmeasured,
 * which add nothing to the sums; then the input of Unmeasured runs' turns before an early stop, summed apart. No line
 * for no runs.
 */
export function resultsTokensLine(rows: UsageRow[]): string | null {
  if (rows.length === 0) return null;
  const measured = rows.flatMap((row) =>
    row.totalInput !== null && row.output !== null
      ? [{ input: row.totalInput, output: row.output }]
      : [],
  );
  const stopped = rows.flatMap((row) =>
    row.beforeEarlyStop ? [row.beforeEarlyStop.totalInput] : [],
  );
  const beforeStops =
    stopped.length === 0
      ? ''
      : ` ${short(stopped.reduce((sum, input) => sum + input, 0))} input in the turns before ${stopped.length === 1 ? "1 run's early stop" : `${stopped.length} runs' early stops`}.`;
  if (measured.length === 0)
    return `Tokens: Unmeasured over ${runsWord(rows.length)}.${beforeStops}`;
  const input = measured.reduce((sum, run) => sum + run.input, 0);
  const output = measured.reduce((sum, run) => sum + run.output, 0);
  const sums = `${short(input)} input, ${short(output)} output`;
  const unmeasured = rows.length - measured.length;
  return unmeasured === 0
    ? `Tokens: ${sums} over ${runsWord(rows.length)}.`
    : `Tokens: ${sums} over ${measured.length} of ${runsWord(rows.length)}; ${unmeasured} Unmeasured.${beforeStops}`;
}

const SOURCE_WORDS: Record<UsageSource, string> = {
  'claude-code-result': "Claude Code's result event",
  'codex-turns': "Codex's completed turns",
  proxy: "the proxy's usage log",
};

/**
 * Inspect's `Usage` section: where the counts came from and a row of the four counts per model, with a total when
 * there are several, or why they're Unmeasured; then the cost. `name` puts bundle text on one line.
 */
export function usageSection(
  detail: UsageDetail,
  name: (text: string) => string,
): string[] {
  const cost = `  Cost: Unmeasured (${COST_UNMEASURED})`;
  if (detail.source === null)
    return ['Usage', `  Tokens: ${tokensWords(detail)}`, cost];
  const rows = [
    ...detail.models.map((model) => ({
      ...model,
      label: model.model === null ? 'Unmeasured' : name(model.model),
    })),
    ...(detail.models.length > 1
      ? [{ ...sumCounts(detail.models), label: 'Total' }]
      : []),
  ];
  const header = [
    'MODEL',
    'FRESH INPUT',
    'CACHE READ',
    'CACHE WRITE',
    'OUTPUT',
  ];
  const cells = rows.map((row) => [
    row.label,
    ...[row.freshInput, row.cacheRead, row.cacheWrite, row.output].map((n) =>
      exact.format(n),
    ),
  ]);
  const widths = header.map((title, i) =>
    Math.max(title.length, ...cells.map((cell) => cell[i]!.length)),
  );
  const line = (cell: string[]) =>
    `  ${cell.map((text, i) => (i === 0 ? text.padEnd(widths[i]!) : text.padStart(widths[i]!))).join('  ')}`;
  return [
    'Usage',
    `  Source: ${SOURCE_WORDS[detail.source]}`,
    line(header),
    ...cells.map(line),
    cost,
  ];
}
