/** ABOUTME: Looks up a committed starter, or the agent tools, by key. */
import { createHash } from 'node:crypto';

import { LOCKED_STARTERS } from '../locks';
import { type LockedStarter, packEntries } from '../locks/locked-files';

/** The committed starter (or agent tools) by key; a missing one is a catalogue bug. */
export function lockedStarter(key: string): LockedStarter {
  const locked = LOCKED_STARTERS[key];
  if (!locked)
    throw new Error(
      `No committed starter ${key}: run pnpm --filter web agent-picks:lock-environments`,
    );
  return locked;
}

/** SHA-256 of a starter's committed files and lockfiles, as a run uploads them. */
export function starterLockDigest(starter: string): string {
  const locked = lockedStarter(starter);
  return createHash('sha256')
    .update(`${packEntries(locked.files)}\0${packEntries(locked.locks)}`)
    .digest('hex');
}
