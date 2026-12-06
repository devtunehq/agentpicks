/**
 * ABOUTME: Covers where run-agent.sh's logging proxy listens: on loopback only, for every agent's run script, managed
 * and self-run, so nothing else on the sandbox's network can send traffic through it.
 */
import { describe, expect, it } from 'vitest';

import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import type { AgentKind } from '../run/agent-kind';
import { buildSandboxAssets } from './sandbox-assets';
import { RUN_AGENT_SH } from './static-scripts';

const AGENTS: (AgentKind | undefined)[] = [
  undefined,
  'claude_code',
  'codex',
  'opencode',
  'pi',
  'muse_code',
  'antigravity',
];

/** The command that starts the proxy: the one line that runs mitmdump in the background. */
function proxyStart(runAgent: string): string {
  const lines = runAgent
    .split('\n')
    .filter((line) => line.startsWith('$S/bin/mitmdump '));
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

describe("run-agent.sh's proxy", () => {
  it('listens on 127.0.0.1 at the port the agent is pointed at', () => {
    const start = proxyStart(RUN_AGENT_SH);
    expect(start).toContain(' --set listen_host=127.0.0.1 -p 18080 ');
    expect(RUN_AGENT_SH).toContain(
      'export HTTPS_PROXY=http://127.0.0.1:18080 ',
    );
  });

  it.each(AGENTS)('%s: every run script starts it on loopback', (agent) => {
    const environment = findEnvironment('nextjs')!;
    const signals = { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! };
    for (const selfRun of [false, true])
      for (const architecture of ['x86_64', 'aarch64'] as const) {
        const runAgent = buildSandboxAssets(environment, signals, agent, {
          selfRun,
          architecture,
        }).find((asset) => asset.path.endsWith('/run-agent.sh'))!.content;
        expect(proxyStart(runAgent)).toContain('--set listen_host=127.0.0.1');
      }
  });
});
