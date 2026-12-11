/**
 * ABOUTME: Covers where the sandbox's three mitmproxy listeners listen: setup.sh's CA-bootstrap proxy, run-agent.sh's
 * logging proxy and the success check's proxy. Each binds 127.0.0.1 only, for every agent's scripts, managed and
 * self-run, so nothing else on the sandbox's network can send traffic through them.
 */
import { describe, expect, it } from 'vitest';

import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import type { AgentKind } from '../run/agent-kind';
import { buildSandboxAssets, type SandboxAssetOptions } from './sandbox-assets';
import { RUN_AGENT_SH, SETUP_SH } from './static-scripts';
import { CHECK_SH } from './success-check';

const AGENTS: (AgentKind | undefined)[] = [
  undefined,
  'claude_code',
  'codex',
  'opencode',
  'pi',
  'muse_code',
  'antigravity',
];

/** A managed run's scripts, a self-run's on a sandbox that installs the agent, and a self-run's from its agent image. */
const RUNS: Pick<SandboxAssetOptions, 'selfRun' | 'agentInstalled'>[] = [
  {},
  { selfRun: true },
  { selfRun: true, agentInstalled: true },
];

/** The command that starts a proxy: the one line of `script` that runs mitmdump. */
function proxyStart(script: string): string {
  const lines = script
    .split('\n')
    .filter((line) => line.includes('$S/bin/mitmdump '));
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

/** Every script a run of `agent` uploads, for each kind of run and architecture, by path. */
function everyRunsScripts(agent: AgentKind | undefined) {
  const environment = findEnvironment('nextjs')!;
  const signals = { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! };
  return RUNS.flatMap((run) =>
    (['x86_64', 'aarch64'] as const).map(
      (architecture) =>
        new Map(
          buildSandboxAssets(environment, signals, agent, {
            ...run,
            architecture,
          }).map((asset) => [asset.path, asset.content]),
        ),
    ),
  );
}

const scriptAt = (scripts: Map<string, string>, name: string) =>
  [...scripts].find(([path]) => path.endsWith(`/${name}`))![1];

describe("setup.sh's CA-bootstrap proxy", () => {
  it('listens on 127.0.0.1', () => {
    expect(proxyStart(SETUP_SH)).toContain(
      ' --set listen_host=127.0.0.1 -p 18999 ',
    );
  });

  it.each(AGENTS)('%s: every setup.sh starts it on loopback', (agent) => {
    for (const scripts of everyRunsScripts(agent))
      expect(proxyStart(scriptAt(scripts, 'setup.sh'))).toContain(
        ' --set listen_host=127.0.0.1 -p 18999 ',
      );
  });
});

describe("run-agent.sh's proxy", () => {
  it('listens on 127.0.0.1 at the port the agent is pointed at', () => {
    const start = proxyStart(RUN_AGENT_SH);
    expect(start).toContain(' --set listen_host=127.0.0.1 -p 18080 ');
    expect(RUN_AGENT_SH).toContain(
      'export HTTPS_PROXY=http://127.0.0.1:18080 ',
    );
  });

  it.each(AGENTS)('%s: every run script starts it on loopback', (agent) => {
    for (const scripts of everyRunsScripts(agent))
      expect(proxyStart(scriptAt(scripts, 'run-agent.sh'))).toContain(
        ' --set listen_host=127.0.0.1 -p 18080 ',
      );
  });
});

describe("the success check's proxy", () => {
  it('listens on 127.0.0.1 at the port the check steps are pointed at', () => {
    expect(proxyStart(CHECK_SH)).toContain(
      ' --set listen_host=127.0.0.1 -p "$CP" ',
    );
    expect(CHECK_SH).toContain('P=http://127.0.0.1:$CP\n');
  });
});
