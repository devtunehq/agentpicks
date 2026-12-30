/**
 * ABOUTME: A use run's check in results' own words: what its cell shows, why it didn't pass or reads Unmeasured, and
 * what a passing check of an app that started empty covered.
 */
import type { BundleCheck, CheckStatus } from '../bundle/schema';
import {
  CHECKED_WORK,
  type CheckedWork,
  unreadWork,
} from '../catalogue/created-work';
import { COMMAND_NOT_FOUND_EXIT } from '../run/success-check';
import { checkTimeLimit, timedOutLimitSec } from '../setup/rules';
import { UNMEASURED } from './results-working-call';

/**
 * A use run's check as results shows it: its status (`not_run` with --no-check), the CHECK cell, and why. A
 * check_edited check whose bundle names the files the agent changed has them in `editedFiles`.
 */
export interface ResultCheck {
  status: CheckStatus | 'not_run';
  shown: 'passed' | 'failed' | 'timed out' | typeof UNMEASURED;
  reason: string | null;
  editedFiles?: string[];
  /** What a passing check of an app that started empty covered. */
  checked?: CheckedWork;
}

/** A check's time limit in words: "20 seconds", "1 minute", "7 minutes". */
function limitWords(sec: number) {
  const { unit, count } = checkTimeLimit(sec);
  return `${count} ${count === 1 ? unit.slice(0, -1) : unit}`;
}

/** Why a failed check failed, by the step that failed. */
const FAILED_STEPS: Record<NonNullable<BundleCheck['failureKind']>, string> = {
  build: 'the build failed',
  typecheck: 'the typecheck failed',
  custom: 'your check command failed',
  other: 'the check failed',
};

/** Up to three files by name, then how many more: `a.js, b.js, c.js and 2 more`. */
export function fileList(files: string[]) {
  const named = files.slice(0, 3);
  const rest = files.length - named.length;
  const last = rest > 0 ? `${rest} more` : named.pop()!;
  return named.length ? `${named.join(', ')} and ${last}` : last;
}

const midSentence = (text: string) => text[0]!.toLowerCase() + text.slice(1);

/** What a passing check covered, to follow "passed: "; null when its bundle doesn't say. */
export const checkedWords = ({ checked }: ResultCheck) =>
  checked ? midSentence(CHECKED_WORK[checked]) : null;

/** A use run's check as the bundle recorded it, read as spec 49 §3.3 shows each status. */
export function resultCheck(check: BundleCheck | undefined): ResultCheck {
  const unmeasured = (
    status: ResultCheck['status'],
    reason: string,
  ): ResultCheck => ({ status, shown: UNMEASURED, reason });
  if (!check)
    return unmeasured('not_run', 'no success check ran (--no-check).');
  switch (check.status) {
    case 'passed':
      return {
        status: 'passed',
        shown: 'passed',
        reason: null,
        ...(check.checked ? { checked: check.checked } : {}),
      };
    case 'failed':
      return {
        status: 'failed',
        shown: 'failed',
        reason:
          check.reason ?? `${FAILED_STEPS[check.failureKind ?? 'other']}.`,
      };
    case 'timed_out': {
      const limit = timedOutLimitSec(check);
      return {
        status: 'timed_out',
        shown: 'timed out',
        reason: `the check didn't finish in ${limit === null ? 'its time limit' : limitWords(limit)}.`,
      };
    }
    case 'baseline_failed':
      return unmeasured(
        'baseline_failed',
        check.baselineStatus === 'timed_out'
          ? "the test app's own check doesn't finish before the agent starts."
          : "the test app doesn't pass its own check before the agent starts.",
      );
    case 'not_configured': {
      const unread = unreadWork(check);
      return unmeasured(
        'not_configured',
        check.exitCode === COMMAND_NOT_FOUND_EXIT
          ? 'check command not found. Fix check.command in the job.'
          : unread
            ? `${midSentence(unread)} Add check.command to the job to check it yourself.`
            : 'no check for this test app. Add check.command to the job.',
      );
    }
    case 'check_edited':
      return check.editedFiles
        ? {
            ...unmeasured(
              'check_edited',
              `the agent changed ${fileList(check.editedFiles)}.`,
            ),
            editedFiles: check.editedFiles,
          }
        : unmeasured('check_edited', 'the agent changed the check.');
    case 'needs_key':
      return unmeasured(
        'needs_key',
        'this check needs a key. Use a test mode or a mock in your check command.',
      );
    case 'error':
      return unmeasured(
        'error',
        check.reason ?? "the check couldn't run in the sandbox.",
      );
  }
}
