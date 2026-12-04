/**
 * ABOUTME: The lines `agentpicks init` ends with, saying how to run the setup it wrote: signed out,
 * as it is, since bundles then stay on this machine; with --no-upload where a credential here can't
 * upload, or where AGENTPICKS_REQUIRE_UPLOAD makes a signed-out run refuse; signed in, with how to
 * check the sign-in first; and that uploads need a git remote when the repository has none.
 */
import { devtuneConfigured, devtuneLogin } from './devtune-login';
import type { CliContext } from './main';

/**
 * How to run setup `name`, as `invocation` runs it. `custom` is a setup DevTune holds no copy of,
 * which needs `push` before its runs upload; `noRemote` is a repository setup with no git remote.
 */
export function runHint(
  io: CliContext['io'],
  {
    name,
    invocation,
    custom,
    noRemote,
  }: { name: string; invocation: string; custom: boolean; noRemote: boolean },
): string[] {
  const run = `${invocation} run ${name}`;
  const nextRun = `Next: ${run}`;
  const signIn = `run ${invocation} login${custom ? `, then ${invocation} push ${name}` : ''}`;
  if (io.env.AGENTPICKS_NO_UPLOAD) return [nextRun];
  if (!devtuneConfigured(io) && io.env.AGENTPICKS_REQUIRE_UPLOAD)
    return [
      `${nextRun} --no-upload`,
      `AGENTPICKS_REQUIRE_UPLOAD is set, so ${invocation} run requires a DevTune sign-in. To upload runs, ${signIn}.`,
    ];
  if (!devtuneConfigured(io))
    return [
      nextRun,
      noRemote
        ? 'Not signed in to DevTune: bundles stay on this machine. Uploads also require a git remote with a network address.'
        : `Not signed in to DevTune: bundles stay on this machine. To upload runs, ${signIn}.`,
    ];
  if (noRemote)
    return [
      `${nextRun} --no-upload`,
      'Uploads require a git remote with a network address.',
    ];
  if (!signedIn(io))
    return [
      `${nextRun} --no-upload`,
      `The DevTune sign-in here can't upload. Run ${invocation} whoami to check it before uploading.`,
    ];
  return [
    custom
      ? `To upload runs, run ${invocation} push ${name}, then ${run}. To keep bundles on this machine, run ${run} --no-upload.`
      : nextRun,
    `Runs upload to DevTune. Run ${invocation} whoami to check the sign-in first.`,
  ];
}

/**
 * Whether `run` would upload here without --no-upload. Any refusal (no sign-in, or an API address
 * or key that doesn't read) means it wouldn't, and the file is already written, so none fails init.
 */
function signedIn(io: CliContext['io']): boolean {
  try {
    devtuneLogin(io);
    return true;
  } catch {
    return false;
  }
}
