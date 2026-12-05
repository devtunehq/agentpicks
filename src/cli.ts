/**
 * ABOUTME: The `agentpicks` executable's entry point, bundled to dist/cli.js. The sandbox
 * Dockerfile ships beside dist in the package's docker directory.
 */
import { join } from 'node:path';

import { closableOutput } from './cli/closed-output';
import { defaultContext, main } from './cli/main';

const argv = process.argv.slice(2);
// A reader that closes early (`agentpicks inspect <id> --diff | head`) ends the output without a stack trace for the
// broken pipe; `run` and `upload` finish their work and exit with their own status.
const stdout = closableOutput(process.stdout, argv[0], (code) =>
  process.exit(code),
);

void main(argv, defaultContext(join(__dirname, '..', 'docker'), stdout)).then(
  (code) => {
    process.exitCode = code;
  },
);
