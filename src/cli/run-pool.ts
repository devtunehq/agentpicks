/**
 * ABOUTME: How `agentpicks run` goes through its queue of runs several at a time: `runPool` takes the runs in queue
 * order with up to n workers, and `uploadQueue` sends their bundles one at a time in that same order, whichever run
 * finishes first. A run whose upload's turn has come sends it before its worker takes the next run, so one run at a
 * time keeps today's order: run, upload, next run. A refused upload stops every later upload; bundles written after
 * it stay on this machine.
 */

/**
 * Calls `work` for each of `runs` in order, with its index, at most `concurrency` at once. No run starts once
 * `stopped()` holds. A run that throws stops new runs too; once the running ones settle, its error is rethrown.
 */
export async function runPool<Run>(
  runs: Run[],
  concurrency: number,
  work: (run: Run, index: number) => Promise<void>,
  stopped: () => boolean,
): Promise<void> {
  const queue = runs.entries();
  const failures: unknown[] = [];
  const worker = async () => {
    while (failures.length === 0 && !stopped()) {
      const next = queue.next();
      if (next.done) return;
      const [index, run] = next.value;
      try {
        await work(run, index);
      } catch (error) {
        failures.push(error);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, runs.length) }, worker),
  );
  if (failures.length > 0) throw failures[0];
}

/** One run's bundle, to send: `send` resolves whether DevTune took it; `kept` says it stays here after a refusal. */
export interface QueuedUpload {
  send(): Promise<boolean>;
  kept(): void;
}

/** Bundles sent to DevTune one at a time, in run order. */
export function uploadQueue() {
  const settled = new Map<number, QueuedUpload | null>();
  let next = 0;
  let sending = false;
  let refused = false;
  return {
    /** Whether DevTune refused an upload, after which nothing more is sent and no further runs start. */
    refused: () => refused,
    /**
     * Records how run `index` ended: its bundle's upload, or null for none. Unless another run is sending, sends every
     * upload whose turn has come, in run order; resolves once they are sent. Every run calls it exactly once.
     */
    async settle(index: number, upload: QueuedUpload | null): Promise<void> {
      settled.set(index, upload);
      if (sending) return;
      sending = true;
      try {
        while (settled.has(next)) {
          const turn = settled.get(next);
          settled.delete(next);
          next++;
          if (!turn) continue;
          if (refused) turn.kept();
          else if (!(await turn.send())) refused = true;
        }
      } finally {
        sending = false;
      }
    },
  };
}
