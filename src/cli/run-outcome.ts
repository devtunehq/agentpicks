/**
 * ABOUTME: What `agentpicks run` and `upload` print about a finished run and its bundle: how the run ended, the
 * tool the agent picked (read as `agentpicks results` reads it), its tokens where the bundle proves the whole run's
 * usage, a use run's check, and the bundle in one line
 * (`upload --verbose` lists each of its files with its size instead). Also the line after the last run naming the
 * commands that look closer.
 */

import { basename } from 'node:path';

import { shellArg } from '../assets/script';
import { tokensWords } from '../usage/usage-text';
import { DEFAULT_OUT_DIR } from './args';
import type { WrittenBundle } from './bundle';
import type { HostIo } from './host';
import { agentpicksInvocation } from './invocation';
import {
  oneLine,
  resultRow,
  shown as pickCell,
  type ResultRow,
} from './results';
import type { SelfRunOutcome } from './self-run';

/**
 * The lines printed for one run: how it ended, then for a written bundle its pick, its tokens, a use run's check,
 * and the bundle in one line.
 */
export function describeOutcome(
  outcome: SelfRunOutcome,
  { agent }: { agent: string },
): string[] {
  const { run, bundle } = outcome;
  const seconds = Math.round(run.timing.totalMs / 1000);
  if (!bundle)
    return [
      `  Failed at ${run.failedStage ?? 'an unknown stage'} after ${seconds} s: ${run.error ?? 'no error recorded'}`,
      ...outcome.agentError,
      '  No bundle written.',
    ];
  const row = resultRow(bundle.dir);
  const meta = parseJsonObject(run.artifacts['meta.json']);
  const early = parseJsonObject(run.artifacts['earlystop.json']);
  const ending =
    early?.killed === true
      ? row.reason
        ? `Stopped ${String(early.graceSec)} s after the early-stop watcher fired.`
        : `Stopped ${String(early.graceSec)} s after ${agent} made its pick.`
      : `Agent exited ${String(meta?.exitCode ?? 'unknown')}.`;
  return [
    `  Finished in ${seconds} s. ${ending}`,
    `  Pick: ${pickShown(row)}`,
    `  Tokens: ${tokensWords(row.usage)}`,
    ...(row.check
      ? [`  Check: ${checkShown(row.check, outcome.check?.durationMs)}`]
      : []),
    bundleLine(bundle),
  ];
}

/**
 * The line after the last run: where to compare the runs, and how to look closer at one, by the first eight
 * characters of its run id as `results` shows it. Both commands read ./agentpicks-runs unless told otherwise, so
 * another --out directory is named.
 */
export function nextStepLine(
  out: string,
  lastBundleDir: string,
  env: HostIo['env'] = process.env,
): string {
  const dir = out === DEFAULT_OUT_DIR ? '' : ` ${shellArg(out)}`;
  const invocation = agentpicksInvocation(env);
  return `Run ${invocation} results${dir} to compare runs, or ${invocation} inspect ${basename(lastBundleDir).slice(0, 8)}${dir} to inspect the last run.`;
}

/** A bundle in one line: its directory, total size, file count and redactions. */
export function bundleLine(
  bundle: Pick<WrittenBundle, 'dir' | 'files' | 'redactions'>,
): string {
  const redactions = bundle.redactions.total;
  return `  Bundle: ${bundle.dir} (${bundleSize(bundle)}, ${redactions} redaction${redactions === 1 ? '' : 's'})`;
}

/** A bundle's total size and file count: "199.7 KB, 22 files". */
export function bundleSize(bundle: Pick<WrittenBundle, 'files'>): string {
  const bytes = bundle.files.reduce((sum, f) => sum + f.bytes, 0);
  const files = bundle.files.length;
  return `${formatBytes(bytes)}, ${files} file${files === 1 ? '' : 's'}`;
}

/** A bundle's directory, each file with its size, and the redactions it holds: what `upload --verbose` prints. */
export function describeBundle(
  bundle: Pick<WrittenBundle, 'dir' | 'files' | 'redactions'>,
): string[] {
  const width = Math.max(...bundle.files.map((f) => f.path.length));
  const { redactions } = bundle;
  return [
    `  Bundle: ${bundle.dir}`,
    ...bundle.files.map(
      (f) => `    ${f.path.padEnd(width)}  ${formatBytes(f.bytes)}`,
    ),
    `  Redactions: ${redactions.total}${
      redactions.total
        ? ` (${Object.entries(redactions.byArtifact)
            .map(([name, n]) => `${name} ${n}`)
            .join(', ')})`
        : ''
    }`,
  ];
}

export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${(bytes / 1e3).toFixed(1)} KB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

/** The pick as the PICK column of `results` shows it, with why when it is Unmeasured. */
function pickShown(row: ResultRow): string {
  const cell = oneLine(pickCell(row));
  // Only a run that reads Unmeasured has a reason.
  if (row.reason) return `${cell} (${oneLine(withoutStop(row.reason))})`;
  // A tool named from its packages shows them too: `sentry (@sentry/nextjs)`.
  const packages = row.packages?.join(' + ');
  return packages && packages !== cell
    ? `${cell} (${oneLine(packages)})`
    : cell;
}

/** A use run's check as `results` reads it, with how long it took where its record says. */
function checkShown(
  check: NonNullable<ResultRow['check']>,
  ms: number | null | undefined,
) {
  if (check.status === 'not_run') return 'not run (--no-check)';
  const shown =
    check.status === 'needs_key'
      ? 'needs a key'
      : check.shown === 'Unmeasured'
        ? null
        : check.shown;
  if (shown === null)
    return `Unmeasured (${withoutStop(check.reason ?? 'no reason recorded')})`;
  return typeof ms === 'number' ? `${shown} (${formatSeconds(ms)})` : shown;
}

function formatSeconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** A sentence without its full stop, to sit inside parentheses. */
function withoutStop(text: string): string {
  return text.replace(/\.$/, '');
}

function parseJsonObject(
  text: string | undefined,
): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text ?? '');
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
