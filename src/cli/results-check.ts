/**
 * ABOUTME: A use run's check in results' own words: what its cell shows, why it didn't pass or reads Unmeasured, and
 * what a passing check of an app that started empty covered.
 */
import type { CheckPartStatus } from '../bundle/check-parts';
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
  /** How the default check and the job's own command each went; absent when the bundle records neither. */
  parts?: { default?: CheckPartStatus; command?: CheckPartStatus };
  editedFiles?: string[];
  /** What a passing check of an app that started empty covered. */
  checked?: CheckedWork;
  /** What a passing check noted beside its result. */
  notes?: BundleCheck['notes'];
}

/** A check's time limit in words: "20 seconds", "1 minute", "7 minutes". */
function limitWords(sec: number) {
  const { unit, count } = checkTimeLimit(sec);
  return `${count} ${count === 1 ? unit.slice(0, -1) : unit}`;
}

/** Why a failed check failed, by the step that failed. */
export const FAILED_STEPS: Record<
  NonNullable<BundleCheck['failureKind']>,
  string
> = {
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

/** What a check that passed only once TypeScript's style rules were off said of them; null for any other. */
function styleWords(notes: ResultCheck['notes']) {
  const note = notes?.find(({ kind }) => kind === 'style_rules');
  if (!note) return null;
  const [first, ...rest] = note.detail;
  return `it stopped on a TypeScript style rule and passed with those rules off${first ? `: ${first.replace(/\.$/, '')}${rest.length ? ` and ${rest.length} more` : ''}` : ''}.`;
}

/** The secrets a passing check set to a random value, since the app says to make them up; null with none. */
function secretWords(notes: ResultCheck['notes']) {
  const note = notes?.find(({ kind }) => kind === 'made_up_secret');
  return note?.detail.length
    ? `it set a random value for a secret the app says to make up: ${fileList(note.detail)}.`
    : null;
}

/** The config files the agent edited without turning the check off, for a passing check; null with none. */
function configWords(notes: ResultCheck['notes']) {
  const note = notes?.find(({ kind }) => kind === 'edited_config');
  return note?.detail.length
    ? `the agent edited ${fileList(note.detail)}, which the check uses. Nothing found in those edits turns the check off, so it still counts.`
    : null;
}

/** What each go of a check that failed and ran again said, with the first's last lines; null for any other. */
function goWords(notes: ResultCheck['notes']) {
  const note = notes?.find(({ kind }) => kind === 'second_try');
  return note ? `${note.detail.join('; ')}.` : null;
}

/** What a passing check covered and noted, to follow "passed: "; null when its bundle says neither. */
export const checkedWords = ({ checked, notes }: ResultCheck) =>
  [
    checked && midSentence(CHECKED_WORK[checked]),
    styleWords(notes),
    secretWords(notes),
    configWords(notes),
  ]
    .filter(Boolean)
    .join(' ') || null;

/** How a part of a check went, where it has a result. */
const PART_WORDS: Partial<Record<CheckPartStatus, string>> = {
  passed: 'passed',
  failed: 'failed',
  timed_out: "didn't finish",
};

/**
 * How the parts of a check that its reason doesn't name went, for a check with a default check and a command: " The
 * default check passed." after "your check command failed."
 */
function otherPart(check: BundleCheck) {
  const { defaultStatus, commandStatus, failureKind, status } = check;
  if (!defaultStatus || !commandStatus) return '';
  const named =
    status !== 'failed'
      ? null
      : failureKind === 'custom'
        ? 'command'
        : 'default';
  return (
    [
      ['default', 'The default check', defaultStatus],
      ['command', 'Your check command', commandStatus],
    ] as const
  )
    .filter(([part, , went]) => part !== named && PART_WORDS[went])
    .map(([, name, went]) => ` ${name} ${PART_WORDS[went]}.`)
    .join('');
}

/** A use run's check as the bundle recorded it: its result, and how the default check and the job's own command each went. */
export function resultCheck(check: BundleCheck | undefined): ResultCheck {
  const result = settledCheck(check);
  if (!check?.defaultStatus && !check?.commandStatus) return result;
  return {
    ...result,
    reason: result.reason && `${result.reason}${otherPart(check)}`,
    parts: {
      ...(check.defaultStatus ? { default: check.defaultStatus } : {}),
      ...(check.commandStatus ? { command: check.commandStatus } : {}),
    },
  };
}

/** A check's result as spec 49 §3.3 shows each status. */
function settledCheck(check: BundleCheck | undefined): ResultCheck {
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
        ...(check.notes ? { notes: check.notes } : {}),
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
      const add = (words: string) =>
        check.source === 'default' ? ` ${words}` : '';
      return unmeasured(
        'not_configured',
        check.exitCode === COMMAND_NOT_FOUND_EXIT
          ? 'check command not found. Fix check.command in the job.'
          : unread
            ? `${midSentence(unread)}${add('Add check.command to the job to check it yourself.')}`
            : `no check for this test app.${add('Add check.command to the job.')}`,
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
        [
          check.reason ?? "the check couldn't run in the sandbox.",
          goWords(check.notes),
        ]
          .filter(Boolean)
          .join(' '),
      );
  }
}
