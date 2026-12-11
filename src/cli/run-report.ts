/**
 * ABOUTME: What `agentpicks run --json` prints once its runs end: one object with the --out directory, how many runs
 * were asked for, written and uploaded, and each written bundle in run order as `results --json` prints its row (run
 * id, bundle directory, pick, a use run's check, tokens). `runPlan` in run-command.ts reports to it as it goes.
 */
import { resultRow, type ResultRow } from './results';

/** The object `run --json` prints. */
export interface RunSummary {
  /** The --out directory, absolute. */
  out: string;
  /** The runs asked for: each test with each agent, --runs times. */
  total: number;
  /** The runs that wrote a bundle. */
  written: number;
  /** The bundles uploaded to DevTune; null when the runs don't upload. */
  uploaded: number | null;
  /** Each written bundle, in run order, as `results --json` reads it. */
  runs: ResultRow[];
}

export type RunReport = ReturnType<typeof runReport>;

/** Collects what `run` did for --json; `summary` is null until the runs start, such as when a check refuses first. */
export function runReport() {
  let started: { out: string; total: number; uploads: boolean } | null = null;
  const bundles = new Map<number, string>();
  let uploaded = 0;
  return {
    /** The runs are about to start: `out` is the --out directory, `uploads` whether each bundle uploads. */
    start(out: string, total: number, uploads: boolean) {
      started = { out, total, uploads };
    },
    /** Run `index` (from 0) wrote its bundle to `dir`. */
    written(index: number, dir: string) {
      bundles.set(index, dir);
    },
    uploaded() {
      uploaded++;
    },
    summary(): RunSummary | null {
      if (!started) return null;
      return {
        out: started.out,
        total: started.total,
        written: bundles.size,
        uploaded: started.uploads ? uploaded : null,
        runs: [...bundles]
          .sort(([a], [b]) => a - b)
          .map(([, dir]) => resultRow(dir)),
      };
    },
  };
}
