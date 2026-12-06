/**
 * ABOUTME: What `capacityRefusal` says for `run --concurrency <n>`: the limiting resource, what the runs at once need
 * and what Docker has, then the most that fit; nothing when they fit or only one goes at once.
 */
import { describe, expect, it } from 'vitest';

import { capacityRefusal } from './docker-capacity';

describe('capacityRefusal', () => {
  const capacity = {
    cpus: 16,
    memoryBytes: 64e9,
    freeBytes: 200e9,
    builds: 0,
  };

  it('names the limiting resource, what the runs need and what Docker has', () => {
    expect(
      capacityRefusal(4, { ...capacity, memoryBytes: 15.6e9 }, 'img'),
    ).toBe(
      '--concurrency 4 needs 20 GB of Docker memory, and Docker has 15.6 GB. Use --concurrency 3 or less.',
    );
    expect(capacityRefusal(4, { ...capacity, cpus: 6 }, 'img')).toBe(
      '--concurrency 4 needs 8 CPUs, and Docker has 6. Use --concurrency 3 or less.',
    );
    // 3 × 15 GB + 5 GB spare + 0.6 GB for one agent image still to build.
    expect(
      capacityRefusal(3, { ...capacity, freeBytes: 40e9, builds: 1 }, 'img'),
    ).toBe(
      "--concurrency 3 needs 50.6 GB free on Docker's disk, and Docker has 40 GB free. Use --concurrency 2 or less.",
    );
  });

  it('checks only as many runs as go at once', () => {
    expect(capacityRefusal(4, { ...capacity, cpus: 4 }, 'img', 2)).toBeNull();
    expect(capacityRefusal(4, { ...capacity, cpus: 4 }, 'img', 1)).toBeNull();
    expect(capacityRefusal(8, { ...capacity, cpus: 4 }, 'img', 3)).toBe(
      '3 runs at once need 6 CPUs, and Docker has 4. Use --concurrency 2 or less.',
    );
  });

  it('allows what fits, and says to run one at a time when not even two fit', () => {
    expect(capacityRefusal(8, capacity, 'img')).toBeNull();
    expect(capacityRefusal(1, { ...capacity, cpus: null }, 'img')).toBeNull();
    expect(capacityRefusal(2, { ...capacity, cpus: 3 }, 'img')).toBe(
      '--concurrency 2 needs 4 CPUs, and Docker has 3. Use --concurrency 1.',
    );
  });
});
