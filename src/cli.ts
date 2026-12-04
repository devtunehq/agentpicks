/**
 * ABOUTME: The `agentpicks` executable's entry point, bundled to dist/cli.js. The sandbox
 * Dockerfile ships beside dist in the package's docker directory.
 */
import { join } from 'node:path';

import { defaultContext, main } from './cli/main';

// A reader that closes early (`agentpicks inspect <id> --diff | head`) ends the output; exit
// quietly instead of printing a stack trace for the broken pipe.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EPIPE') process.exit(0);
  throw error;
});

void main(
  process.argv.slice(2),
  defaultContext(join(__dirname, '..', 'docker')),
).then((code) => {
  process.exitCode = code;
});
