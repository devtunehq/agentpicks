/**
 * ABOUTME: How `agentpicks results` shows a use run's working call (spec 53 §4.2): met, not met, or Unmeasured with why,
 * as the run's bundle graded it.
 */
import type { BundleWorkingCall } from '../bundle/schema';
import type { WorkingCallUnmeasured } from '../run/test-keys';

export const UNMEASURED = 'Unmeasured' as const;

/** A use run's working call as results shows it: its label, the WORKING CALL cell, and why it reads Unmeasured. */
export interface ResultWorkingCall {
  label: string;
  shown: 'met' | 'not met' | typeof UNMEASURED;
  reason: string | null;
}

/** Why a self-run can't add a key the setup names as stored in DevTune. */
export const storedKeyNote = (name: string) =>
  `${name} is stored in DevTune; self-runs need it defined in the file.`;

/** Why a graded working call reads Unmeasured, as results says it. */
const WORKING_CALL_UNMEASURED_REASONS: Record<
  WorkingCallUnmeasured,
  (line: BundleWorkingCall) => string
> = {
  key_not_set: ({ unsetKeys, storedKeys = [] }) =>
    [
      ...storedKeys.map(storedKeyNote),
      ...((unset) =>
        unset.length
          ? [
              `${unset.join(', ')} ${unset.length === 1 ? "wasn't" : "weren't"} set.`,
            ]
          : [])(unsetKeys.filter((name) => !storedKeys.includes(name))),
    ].join(' '),
  working_call_host_unkeyed: ({ host }) =>
    `no key the file defines covers ${host}.`,
  relay_failed: () => 'the relay failed before a call met it.',
  check_not_run: () => "the check after the agent didn't run.",
};

/**
 * A working call as the bundle graded it (spec 53 §4.2): met, not met, or Unmeasured because a key wasn't set where
 * the run ran, no key the file defines covers its host, the relay failed before a call met it, or the check it counts
 * didn't run.
 */
export function resultWorkingCall(line: BundleWorkingCall): ResultWorkingCall {
  if (line.met !== null)
    return {
      label: line.label,
      shown: line.met ? 'met' : 'not met',
      reason: null,
    };
  return {
    label: line.label,
    shown: UNMEASURED,
    reason:
      WORKING_CALL_UNMEASURED_REASONS[line.unmeasured ?? 'relay_failed'](line),
  };
}
