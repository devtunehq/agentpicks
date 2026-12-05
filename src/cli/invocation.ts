/** ABOUTME: The command prefix used in CLI help and recovery instructions. */

import type { HostIo } from './host';

/** npm exec, including npx, exports npm_command=exec when launching the CLI. */
export function agentpicksInvocation(env: HostIo['env'] = process.env): string {
  return env.npm_command === 'exec' ? 'npx @devtune/agentpicks' : 'agentpicks';
}
