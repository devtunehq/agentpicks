/** ABOUTME: What a `use` run's success check runs under its setup's check, and the digest that marks a change to it. */
import { createHash } from 'node:crypto';

import type {
  CustomSuccessCheck,
  SuccessCheckLimits,
} from '../assets/success-check';
import {
  checksCreatedWork,
  CREATED_WORK_CHECK,
  CUSTOM_CHECK_LIMIT_SEC,
  defaultSuccessCheck,
  SUCCESS_CHECK_LIMIT_SEC,
  SUCCESS_CHECK_VERSION,
  type DefaultSuccessCheck,
  type SuccessCheckStep,
} from '../catalogue/success-checks';
import type { SetupCheck } from '../setup/rules';
import type { WorkingCall } from './test-keys';

/**
 * A `use` run's success check as the run pins it before its baseline, so both phases run it and its record describes
 * it whatever a later release changes in the catalogue: the test app's default check (`steps` empty when the setup
 * turned it off or the test app has none), the files both phases hash (`dependsOn`: the default check's and the
 * setup's listed files), the listed files alone (`files`, absent with none), the digest of the steps and the
 * customer's command, the runner version and the default steps' time limit, and the command with its own limit
 * (`custom`, absent with none).
 */
export interface SuccessCheckDefinition extends DefaultSuccessCheck {
  files?: string[];
  commandDigest: string;
  version: string;
  timeLimitSec: number;
  custom?: { command: string; timeLimitSec: number };
}

/**
 * What a check's test keys and working call add to its digest (spec 53 §4.2): the keys' names, never their values, and
 * the working call's graded fields. Its label is left out, since rewording it changes nothing a run is graded on.
 */
export interface SuccessCheckKeyed {
  values?: Record<string, string>;
  keys?: readonly string[];
  workingCall?: Pick<
    WorkingCall,
    'host' | 'method' | 'path_prefix' | 'status' | 'counts'
  > | null;
}

function canonicalRunValues(values?: Record<string, string>) {
  if (!values || !Object.keys(values).length) return undefined;
  return Object.fromEntries(
    Object.keys(values)
      .sort()
      .map((name) => [name, values[name]]),
  );
}

export function runValuesDigest(values?: Record<string, string>) {
  const sorted = canonicalRunValues(values);
  return (
    sorted && createHash('sha256').update(JSON.stringify(sorted)).digest('hex')
  );
}

/**
 * Digest of the check's default steps and the customer's command, so a changed command is a series marker, with its
 * sorted key names, working call and sorted run values when present. Empty inputs keep the previous digest.
 */
export function successCheckDigest(
  steps: readonly SuccessCheckStep[],
  command: string | null,
  keyed: SuccessCheckKeyed = {},
) {
  const values = canonicalRunValues(keyed.values);
  const keys = [...(keyed.keys ?? [])].sort();
  const line = keyed.workingCall;
  const plain = command === null ? steps : { steps, command };
  return createHash('sha256')
    .update(
      JSON.stringify(
        keys.length === 0 && !line && !values
          ? plain
          : {
              steps,
              command,
              keys,
              values,
              // Hashed under finishLine, the working call's name when these digests were first recorded, so a keyed
              // check keeps its command_digest across agentpicks versions.
              finishLine: line
                ? {
                    host: line.host,
                    method: line.method,
                    path_prefix: line.path_prefix,
                    status: line.status,
                    counts: line.counts,
                  }
                : null,
            },
      ),
    )
    .digest('hex');
}

/**
 * The success check a `use` run of test app `slug` runs, hosted or self-run, under its setup's check (`pinned`, null
 * for the default): the test app's default check unless the job turned it off, and the setup's command under its
 * time limit or CUSTOM_CHECK_LIMIT_SEC, whichever is shorter. `false` with neither, which a run records as
 * `not_configured` without running a phase. Its `dependsOn` is the default check's, then each file the setup lists
 * as its command's (`files`) hashed whole, so an agent that edits, deletes or creates one reads `check_edited`, ahead
 * of the command's program not being found (exit 127). The listed files stay out of `commandDigest`, as the default check's own do: they decide which runs are measured, not what the check
 * measures. The setup's test key names and working call (`keyed`) join `commandDigest`. A test app that starts empty
 * runs its default check only for a job with no command of its own: a setup file's omitted `default` is saved as true,
 * so a job with a command never asked for one.
 */
export function successCheckDefinition(
  slug: string,
  pinned: Pick<SetupCheck, 'default' | 'command' | 'timeout' | 'files'> | null,
  keyed: SuccessCheckKeyed = {},
): SuccessCheckDefinition | false {
  const command = pinned?.command ?? null;
  const own = pinned?.default === false ? null : defaultSuccessCheck(slug);
  const check = own === CREATED_WORK_CHECK && command !== null ? null : own;
  if (!check && command === null) return false;
  const steps = check?.steps ?? [];
  const files = pinned?.files ?? [];
  return {
    steps,
    dependsOn: [
      ...(check?.dependsOn ?? []),
      ...files.map((path) => ({ path })),
    ],
    ...(files.length ? { files } : {}),
    commandDigest: successCheckDigest(steps, command, keyed),
    version: SUCCESS_CHECK_VERSION,
    timeLimitSec: SUCCESS_CHECK_LIMIT_SEC,
    ...(command === null
      ? {}
      : {
          custom: {
            command,
            timeLimitSec: Math.min(
              pinned?.timeout ?? CUSTOM_CHECK_LIMIT_SEC,
              CUSTOM_CHECK_LIMIT_SEC,
            ),
          },
        }),
  };
}

/**
 * What a definition's phases run: its default steps when it has any, and its command when it has one, with the files
 * the setup lists for it (`listed`), whose hashes are keyed by their paths.
 */
export function successCheckParts(definition: SuccessCheckDefinition | null) {
  return {
    default: definition !== null && definition.steps.length > 0,
    custom: definition?.custom !== undefined,
    listed: definition?.files ?? [],
    created: definition !== null && checksCreatedWork(definition.steps),
  };
}

/** The runner version and limit a phase of `definition` runs its default steps under, and its command with its own. */
export function definitionLimits(
  definition: SuccessCheckDefinition,
): [SuccessCheckLimits, CustomSuccessCheck | undefined] {
  return [
    { version: definition.version, limitSec: definition.timeLimitSec },
    definition.custom && {
      command: definition.custom.command,
      limitSec: definition.custom.timeLimitSec,
    },
  ];
}
