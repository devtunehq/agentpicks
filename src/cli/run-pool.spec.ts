/**
 * ABOUTME: `runPool` and `uploadQueue` without the CLI: runs taken in queue order while uploads wait their turn, a
 * refusal that keeps every later bundle and starts no further run, and a run's error rethrown once the rest settle.
 */
import { describe, expect, it } from 'vitest';

import { runPool, uploadQueue } from './run-pool';

describe('runPool and uploadQueue', () => {
  it("takes the next run while an earlier run's upload waits for its turn, and uploads in run order", async () => {
    const queue = uploadQueue();
    const sent: number[] = [];
    const first = Promise.withResolvers<void>();
    const startedAt: number[] = [];
    await runPool(
      [0, 1, 2],
      2,
      async (index) => {
        startedAt.push(index);
        if (index === 0) await first.promise;
        // Run 1 ends while run 0 still goes: its worker takes run 2 without waiting for run 0's upload.
        if (index === 2) first.resolve();
        await queue.settle(index, {
          send: async () => (sent.push(index), true),
          kept: () => {},
        });
      },
      queue.refused,
    );
    expect(startedAt).toEqual([0, 1, 2]);
    expect(sent).toEqual([0, 1, 2]);
  });

  it('keeps every later bundle after a refusal, and starts no further run', async () => {
    const queue = uploadQueue();
    const kept: number[] = [];
    const startedAt: number[] = [];
    await runPool(
      [0, 1, 2, 3],
      1,
      async (index) => {
        startedAt.push(index);
        await queue.settle(index, {
          send: async () => index !== 1,
          kept: () => kept.push(index),
        });
      },
      queue.refused,
    );
    expect(startedAt).toEqual([0, 1]);
    expect(queue.refused()).toBe(true);
    expect(kept).toEqual([]);
  });

  it('rethrows a run’s error once the running ones settle, starting none after it', async () => {
    const settledRuns: number[] = [];
    const slow = Promise.withResolvers<void>();
    const pool = runPool(
      [0, 1, 2],
      2,
      async (index) => {
        if (index === 1) throw new Error('Docker has gone');
        await slow.promise;
        settledRuns.push(index);
      },
      () => false,
    );
    slow.resolve();
    await expect(pool).rejects.toThrow('Docker has gone');
    expect(settledRuns).toEqual([0]);
  });
});
