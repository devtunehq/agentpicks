/**
 * ABOUTME: Standard output that a reader may close early (`agentpicks inspect <id> --diff | head`). A command that only
 * prints what it reads ends at once with exit 0; any other command stops writing and finishes its work, so `run` still
 * writes its bundles, uploads them and removes its sandboxes, and exits with its own status.
 */

/**
 * Commands that only read local files and print, and never print to standard output before failing, so ending one
 * early with exit 0 loses nothing and hides no failure. Left out: `list` and `whoami`, which can renew a DevTune
 * sign-in, and exiting before the renewed one is saved loses it (`loginSaved` in devtune-login.ts); and `doctor` and
 * `validate`, which print to standard output before returning 1.
 */
const PRINT_ONLY = new Set([
  undefined,
  '--version',
  '-v',
  '--help',
  '-h',
  'help',
  'inspect',
  'results',
  'catalogue',
  'schema',
]);

/**
 * Writes to `stream` until its reader goes away, for the command `command` names (argv's first word). On a closed pipe
 * (`EPIPE`) a print-only command calls `exit(0)`; any other command's later writes are dropped. Any other stream error
 * is thrown, as Node would without a handler.
 */
export function closableOutput(
  stream: Pick<NodeJS.WritableStream, 'on' | 'write'>,
  command: string | undefined,
  exit: (code: number) => void,
): (text: string) => void {
  let closed = false;
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
    if (PRINT_ONLY.has(command)) exit(0);
    closed = true;
  });
  return (text) => {
    if (!closed) stream.write(text);
  };
}
