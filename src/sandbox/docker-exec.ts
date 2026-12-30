/**
 * ABOUTME: How a command runs in a Docker sandbox: as root, each environment variable forwarded by name so its value
 * never reaches a process listing, and, when limited, under `timeout` with a wrapper that also stops what the command
 * moved to a session of its own.
 */
import { randomUUID } from 'node:crypto';

import { KILL_MARKED_SH } from '../assets/agent-session';
import { script } from '../assets/script';
import type { SandboxExecOptions } from './provider';

/** Seconds `timeout` waits after its signal before it kills the command outright. */
export const KILL_AFTER_SEC = 10;

/** Marks every process a limited command starts, so its `setsid` descendants can be found. */
const EXEC_MARK_ENV = 'AGENTPICKS_EXEC_ID';

/**
 * `bash -c <this> agentpicks-timeout <kill-after> <limit> <command>`: runs the command under
 * `timeout`, which stops only the command's own process group. When the limit ends it (124, or
 * 137 once the kill follows), every process still carrying this exec's mark is killed: the
 * descendants that `setsid` moved to a session of their own, which would otherwise outlive the
 * command and hold its output open. The wrapper carries the mark too, and `kill_marked` spares
 * the shell that calls it.
 */
const TIMEOUT_WRAPPER_SH =
  KILL_MARKED_SH +
  script`timeout -k "$1" "$2" bash -lc "$3"
code=$?
if [ "$code" = 124 ] || [ "$code" = 137 ]; then
  kill_marked "AGENTPICKS_EXEC_ID=$AGENTPICKS_EXEC_ID"
fi
exit "$code"`;

/**
 * Runs as root, forwarding each env var by name: the value travels in the `docker`
 * client's own environment, so it never appears in a process listing. A limited command
 * also gets a fresh mark (see `TIMEOUT_WRAPPER_SH`), which is no secret.
 */
export function execFlags(options: SandboxExecOptions): string[] {
  return [
    '--user',
    'root',
    ...Object.keys(options.env ?? {}).flatMap((key) => ['--env', key]),
    ...(options.timeoutSec === undefined
      ? []
      : ['--env', `${EXEC_MARK_ENV}=${randomUUID()}`]),
  ];
}

/**
 * `bash -lc <command>`, under `timeout` when limited: it stops the command's process group,
 * and `TIMEOUT_WRAPPER_SH` then stops what the command moved out of it with `setsid`.
 */
export function bashLc(command: string, options: SandboxExecOptions): string[] {
  return options.timeoutSec === undefined
    ? ['bash', '-lc', command]
    : [
        'bash',
        '-c',
        TIMEOUT_WRAPPER_SH,
        'agentpicks-timeout',
        String(KILL_AFTER_SEC),
        String(options.timeoutSec),
        command,
      ];
}
