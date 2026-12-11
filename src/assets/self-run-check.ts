/**
 * ABOUTME: What a self-run's success check needs beyond the shared runner (`run/success-check.ts`), which defines,
 * runs, reads, decides and records it as a hosted run does: how much longer the local sandbox must live for both
 * phases, and a phase whose sandbox failed reading as one that wrote no result.
 */
import {
  runSuccessCheck,
  type CheckPhaseRead,
  type SuccessCheckDefinition,
} from '../run/success-check';
import type { Sandbox } from '../sandbox/provider';
import { successCheckCommand, type SuccessCheckPhase } from './success-check';

/** Minutes a `use` run's sandbox outlives a plain run's: both check phases to the provider's kill deadline. */
export function checkSandboxMinutes(definition: SuccessCheckDefinition) {
  const { timeoutSec } = successCheckCommand(
    'after',
    definition.timeLimitSec,
    definition.custom?.timeLimitSec,
  );
  return Math.ceil((2 * timeoutSec) / 60);
}

/**
 * Runs one phase of `definition` in the local sandbox and waits for it (`runSuccessCheck`), an after phase with the
 * run's test key placeholders (`keys`). Null when it wrote no result or the sandbox failed, which the run's check
 * reads as `error`.
 */
export async function runCheckPhase(
  box: Sandbox,
  definition: SuccessCheckDefinition,
  phase: SuccessCheckPhase,
  keys?: Record<string, string>,
): Promise<CheckPhaseRead | null> {
  try {
    return await runSuccessCheck(box, definition, phase, keys);
  } catch {
    return null;
  }
}
