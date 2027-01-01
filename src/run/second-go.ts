/** ABOUTME: The success check's second go on a clean machine: when a failure needs one, and the outcome of both. */
import type { CheckPartStatus } from '../bundle/check-parts';
import {
  type CheckParts,
  type CheckPhaseRead,
  type SuccessCheckOutcome,
  successCheckOutcome,
} from './success-check';
import {
  type SuccessCheckDefinition,
  successCheckParts,
} from './success-check-definition';

/** Whether a part of a check failed or ran out of time, which counts only once a second go says the same. */
const partFailed = (part: CheckPartStatus | null) =>
  part === 'failed' || part === 'timed_out';

/**
 * What the after phase of `definition` runs a second time, on a clean machine, before a failure on what the agent left
 * counts: all of it when a part failed or timed out, null when none did. One that may need a key repeats too, since
 * only the outcome, with the change, tells. The customer's command never repeats in a run with their test keys
 * (`keyed`), since it calls their product with them, so there the default steps repeat alone, and only when they failed.
 */
export function secondGo(
  definition: SuccessCheckDefinition,
  baseline: CheckPhaseRead | null,
  after: CheckPhaseRead,
  keyed: boolean,
): SuccessCheckDefinition | null {
  const { defaultStatus, commandStatus } = successCheckOutcome({
    configured: true,
    ran: successCheckParts(definition),
    baseline,
    after,
    change: { patch: '', whole: false },
    brandDomains: [],
  });
  if (keyed && definition.custom)
    return partFailed(defaultStatus)
      ? { ...definition, custom: undefined }
      : null;
  return partFailed(defaultStatus) || partFailed(commandStatus)
    ? definition
    : null;
}

/** How many of the first go's last lines the note of a second go keeps. */
const FIRST_GO_LINES = 3;
/** Lines that say nothing of an error: the command's echo, stack frames, Node's version and carets, npm's summary. */
const BESIDE_ERROR =
  /^(?:\$ |at |Node\.js v|\^+$|npm (?:error|ERR!)(?:$| +(?:code (?:ELIFECYCLE|\d+)$|(?:errno|path|command|workspace|location|signal)\b|Lifecycle script|A complete log|\S+-debug-\d+\.log)))/;

/** One part of a check that ran twice, `second` undefined when its second go couldn't run: only a failure needs one. */
function confirmedPart(
  first: CheckPartStatus | null,
  second: CheckPartStatus | null | undefined,
): CheckPartStatus | null {
  const confirmed =
    second === undefined ? !partFailed(first) : second === first;
  return confirmed ? first : 'unmeasured';
}

/**
 * The outcome of a check that ran twice, and the go it is `from`: the second's, on a clean machine, when it failed the
 * same way as the first. Otherwise the check has no result (`error`), and a note keeps what each go said and the last
 * telling lines of the first (`firstTail`, its output). A `second` that is null or an `error` couldn't run, which
 * leaves a first go that needs a key or found no command as it reads: that isn't a failure to confirm. A second go of
 * the default steps alone (`buildAlone`) confirms only them: what the command said, and a status it decided, stay the
 * first go's. Each part is settled on its own, so a build that passed twice stays passed when only the command's goes
 * disagree, and one that failed at another step the second time has no result.
 */
export function confirmedOutcome(
  first: SuccessCheckOutcome,
  second: SuccessCheckOutcome | null,
  firstTail: string,
  buildAlone = false,
): { outcome: SuccessCheckOutcome; from: 'first' | 'second' } {
  const ran = second?.status === 'error' ? null : second;
  const parts: CheckParts = {
    defaultStatus:
      ran && ran.failedStep !== first.failedStep
        ? 'unmeasured'
        : confirmedPart(first.defaultStatus, ran?.defaultStatus),
    commandStatus: buildAlone
      ? first.commandStatus
      : confirmedPart(first.commandStatus, ran?.commandStatus),
  };
  const same =
    ran?.status === first.status &&
    ran.failureKind === first.failureKind &&
    ran.timedOut === first.timedOut;
  if (same && !buildAlone)
    return { outcome: { ...ran, ...parts }, from: 'second' };
  const failed = first.status === 'failed' || first.status === 'timed_out';
  if (same || ((!ran || buildAlone) && !failed))
    return { outcome: { ...first, ...parts }, from: 'first' };
  const said = (go: string, outcome: SuccessCheckOutcome | null) => {
    if (!outcome) return `${go}: could not run`;
    const part = outcome.failureKind ?? outcome.timedOut;
    return `${go}: ${outcome.status.replaceAll('_', ' ')}${part ? ` (${part})` : ''}`;
  };
  const lines = firstTail
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const telling = lines.filter((line) => !BESIDE_ERROR.test(line));
  return {
    outcome: {
      ...first,
      ...parts,
      status: 'error',
      failureKind: null,
      incomplete: null,
      notes: [
        ...(first.notes ?? []),
        {
          kind: 'second_try',
          detail: [
            said('First', first),
            said('Second', ran),
            ...(telling.length ? telling : lines).slice(-FIRST_GO_LINES),
          ],
        },
      ],
    },
    from: 'first',
  };
}
