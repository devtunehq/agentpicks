/**
 * ABOUTME: How one part of an Integrate check can go on its own. Alone in its file so that DevTune's API reference, which
 * the docs check builds, loads no more of the package than this.
 */

/**
 * How one part of a check went on its own, after both goes when it ran twice: `unmeasured` when its result can't be
 * told (a check file changed, the untouched app failed it, its program wasn't found, its goes disagreed or it couldn't
 * run).
 */
export const CHECK_PART_STATUSES = [
  'passed',
  'failed',
  'timed_out',
  'needs_key',
  'unmeasured',
] as const;
export type CheckPartStatus = (typeof CHECK_PART_STATUSES)[number];
