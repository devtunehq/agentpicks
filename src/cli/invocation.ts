/** ABOUTME: The command prefix used in CLI help and recovery instructions. */

import type { HostIo } from './host';

/**
 * The command that launches agentpicks the way this process was launched. npm exec, npx and pnpm exec all export
 * npm_command=exec; pnpm names itself first in npm_config_user_agent (`pnpm/12.21.0 npm/? node/? linux x64`). Anything
 * else, such as a global install, gets the bare command.
 */
export function agentpicksInvocation(env: HostIo['env'] = process.env): string {
  const [agent = ''] = (env.npm_config_user_agent ?? '').split(' ');
  const pnpm = agent.split('/')[0] === 'pnpm';
  if (env.npm_command !== 'exec') return 'agentpicks';
  return pnpm ? 'pnpm exec agentpicks' : 'npx @devtune/agentpicks';
}
