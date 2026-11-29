/**
 * ABOUTME: The digest of what a setup file says DevTune holds: its content without the fields that
 * stay on this machine, as canonical JSON. Sync states compare it with what pull or push last saw,
 * and resolve uses it to tell a linked file's job line apart from one edited since. The digest of
 * what a run tests is narrower, so a kept run still matches once a push has filled in the rest.
 */
import { createHash } from 'node:crypto';

import type { SetupFile } from './schema';

/** Fields that stay on this machine: DevTune setups test stacks, and a run's count is the runner's. */
export const LOCAL_ONLY = ['id', 'synced', 'repo', 'runs'] as const;

/** JSON with keys sorted at every depth, so a digest doesn't depend on the order a file lists them in. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * The digest of what a file says DevTune holds: its parsed content without id, synced, repo and
 * runs, so formatting, comments and local-only fields don't count as a change.
 */
export function fileDigest(file: SetupFile): string {
  const content: Record<string, unknown> = { ...file };
  for (const key of LOCAL_ONLY) delete content[key];
  return createHash('sha256').update(canonical(content)).digest('hex');
}

/**
 * Whether a linked file says what its link last saw (`synced.file`), or, `apartFromCheck`, that with a check DevTune
 * doesn't hold, which a link leaves out of what it saw: such a file reads local_changed until DevTune holds its check.
 */
export function saysWhatLinkSaw(
  file: SetupFile,
  apartFromCheck: boolean,
): boolean {
  const seen = file.synced?.file;
  return (
    seen !== undefined &&
    (fileDigest(file) === seen ||
      (apartFromCheck && fileDigest({ ...file, check: undefined }) === seen))
  );
}

/**
 * The digest of what a run of the file tests: the category it inherits, its tools, and its add request, or for a
 * `use` run (`run --only use`) its use request and success check. `upload` compares a kept run's with its file's once
 * pushed, so what push needs and a run doesn't, such as the recommend request, the job line, agents or stacks, can be
 * added in between. An add run's digest is the one it was before setups held a use request or a check.
 */
export function runDigest(
  file: SetupFile,
  intent: 'add' | 'use' = 'add',
): string {
  const tested =
    intent === 'use'
      ? {
          from: file.from,
          use: file.requests?.use,
          check: file.check,
          tools: file.tools,
        }
      : {
          from: file.from,
          add: file.requests?.add,
          tools: file.tools,
        };
  return createHash('sha256').update(canonical(tested)).digest('hex');
}
