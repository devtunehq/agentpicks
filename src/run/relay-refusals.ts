/** ABOUTME: Adds the refusals a relay recorded during a check to the phase's own, for a client that went around its proxy. */
import { CHECK_REFUSED_CAP } from '../assets/success-check';
import type { CheckPhaseRead } from './success-check';
import type { LiveCall } from './test-keys';

/**
 * The after phase with the refusals a relay recorded during the check (a 401 or 403 from a key's host, which a client
 * that went around the check's own proxy leaves out of the proxy's log), from a self-run's relay container or DevTune's
 * hosted relay, each given to the part that made it: the command's when it was recorded once the command had started
 * (`customStartedAt`), else the default steps'. A phase with a command but no start time, from a runner before it
 * recorded one, gives them all to the command. Distinct and capped, as the proxy's own are.
 */
export function withRelayRefusals(
  after: CheckPhaseRead | null,
  calls: readonly Pick<LiveCall, 'phase' | 'host' | 'status' | 'at'>[] | null,
): CheckPhaseRead | null {
  const relayed = (calls ?? []).flatMap(({ phase, host, status, at }) =>
    phase === 'check' && (status === 401 || status === 403)
      ? [{ host, status, at }]
      : [],
  );
  if (!after || relayed.length === 0) return after;
  const { custom, customStartedAt } = after.result;
  const byCommand = (at: string) =>
    custom !== undefined &&
    (customStartedAt === undefined || Date.parse(at) >= customStartedAt);
  const merge = (
    seen: { host: string; status: number }[] = [],
    refusals: { host: string; status: number }[],
  ) =>
    [
      ...seen,
      ...refusals.filter(
        (refusal, i) =>
          !seen.some(
            (s) => s.host === refusal.host && s.status === refusal.status,
          ) &&
          refusals.findIndex(
            (r) => r.host === refusal.host && r.status === refusal.status,
          ) === i,
      ),
    ].slice(0, CHECK_REFUSED_CAP);
  const part = (command: boolean) =>
    relayed
      .filter(({ at }) => byCommand(at) === command)
      .map(({ host, status }) => ({ host, status }));
  const toDefault = part(false);
  const toCommand = part(true);
  return {
    ...after,
    result: {
      ...after.result,
      ...(toDefault.length
        ? { refused: merge(after.result.refused, toDefault) }
        : {}),
      ...(toCommand.length
        ? { customRefused: merge(after.result.customRefused, toCommand) }
        : {}),
    },
  };
}
