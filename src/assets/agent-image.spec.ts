/**
 * ABOUTME: Covers a self-run's agent image files and the setup.sh a sandbox started from that image
 * runs: together they run exactly the commands setup.sh runs without the image, with nothing of
 * the environment in the image.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import type { AgentKind } from '../run/agent-kind';
import type { SandboxArchitecture } from './architecture';
import {
  AGENT_IMAGE_INSTALL_SH,
  agentImageAssets,
  buildSandboxAssets,
} from './sandbox-assets';

const environment = findEnvironment('nextjs')!;
const signals = { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! };
const PROFILE = '. /etc/profile.d/zz-agent-picks-runtimes.sh\n';

/** Each agent as a self-run launches it: with the host's version where it has an npm release. */
const SELF_RUN_AGENTS: [AgentKind, string | undefined][] = [
  ['claude_code', '2.1.335'],
  ['codex', '0.173.0'],
  ['opencode', '2.4.4'],
  ['pi', '1.2.0'],
  ['antigravity', undefined],
  ['muse_code', undefined],
];

function setupOf(
  agent: AgentKind,
  options: Parameters<typeof buildSandboxAssets>[3],
): string {
  return buildSandboxAssets(environment, signals, agent, options).find((a) =>
    a.path.endsWith('/setup.sh'),
  )!.content;
}

function installOf(
  agent: AgentKind,
  agentVersion: string | undefined,
  architecture: SandboxArchitecture = 'x86_64',
): string {
  return agentImageAssets(agent, { agentVersion, architecture }).find(
    (a) => a.path === AGENT_IMAGE_INSTALL_SH,
  )!.content;
}

describe('a sandbox started from the agent image', () => {
  it.each(SELF_RUN_AGENTS)(
    '%s: the image installs what setup.sh installed, and setup.sh runs everything else as before',
    (agent, agentVersion) => {
      for (const architecture of ['x86_64', 'aarch64'] as const) {
        const options = { agentVersion, architecture, selfRun: true };
        const full = setupOf(agent, options);
        const installed = setupOf(agent, { ...options, agentInstalled: true });
        const install = installOf(agent, agentVersion, architecture);
        const steps = install.slice(
          install.indexOf('t0=$(date +%s)\n') + 't0=$(date +%s)\n'.length,
        );
        expect(steps).toContain('npm ci --no-audit --no-fund');
        expect(installed).not.toContain('npm ci --no-audit --no-fund');
        expect(installed.split(PROFILE)).toHaveLength(2);
        expect(installed.replace(PROFILE, () => steps)).toBe(full);
        // The image's script is setup.sh up to its install steps' end, without the environment.
        expect(install).not.toContain('ENVIRONMENT');
        expect(
          full
            .replace('ENVIRONMENT="${1:?environment}"\n', '')
            .startsWith(install),
        ).toBe(true);
        expect(install).not.toContain('mitmdump');
      }
    },
  );

  it('changes only setup.sh among the uploaded files', () => {
    const options = { agentVersion: '0.173.0', selfRun: true };
    const full = buildSandboxAssets(environment, signals, 'codex', options);
    const installed = buildSandboxAssets(environment, signals, 'codex', {
      ...options,
      agentInstalled: true,
    });
    expect(installed.map((a) => a.path)).toEqual(full.map((a) => a.path));
    expect(installed.filter((a, i) => a.content !== full[i]!.content)).toEqual([
      expect.objectContaining({ path: '/opt/agent-picks/setup.sh' }),
    ]);
  });

  it('times the install it no longer runs, so setup.json keeps agentsSec', () => {
    const installed = setupOf('codex', {
      agentVersion: '0.173.0',
      agentInstalled: true,
    });
    expect(installed).toContain(`t0=$(date +%s)\n${PROFILE}t1=$(date +%s)\n`);
    expect(installed).toContain('{\\"agentsSec\\":$((t1-t0))');
  });

  it.each(SELF_RUN_AGENTS)(
    '%s: the install script and the installed setup.sh parse as bash',
    (agent, agentVersion) => {
      const dir = mkdtempSync(join(tmpdir(), 'agent-image-'));
      try {
        for (const [name, text] of [
          ['install.sh', installOf(agent, agentVersion)],
          ['setup.sh', setupOf(agent, { agentVersion, agentInstalled: true })],
        ] as const) {
          writeFileSync(join(dir, name), text);
          execFileSync('bash', ['-n', join(dir, name)]);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('agentImageAssets', () => {
  it.each([
    ['claude_code', '2.1.335', ['install-agent-version.sh']],
    ['codex', '0.173.0', ['install-agent-version.sh']],
    [
      'opencode',
      '2.4.4',
      ['install-agent-version.sh', 'install-opencode.sh', 'opencode-tools.tsv'],
    ],
    [
      'pi',
      '1.2.0',
      ['install-agent-version.sh', 'pi-tools.tsv', 'pi-setup.sh'],
    ],
    ['muse_code', undefined, ['install-muse-code.sh']],
    ['antigravity', undefined, ['install-antigravity.sh']],
  ] as const)(
    "%s: holds the agent's files its install reads and the agent tools' lock, as a run uploads them, and nothing a launch alone reads",
    (agent, agentVersion, files) => {
      const image = agentImageAssets(agent, { agentVersion });
      expect(image.map((a) => a.path)).toEqual(
        [...files, 'agent-tools.tsv', 'install-agent.sh'].map(
          (file) => `/opt/agent-picks/${file}`,
        ),
      );
      const install = image.at(-1)!.content;
      for (const asset of image.slice(0, -1)) {
        // Sourced by the install, directly or through the agent's own install script.
        expect(
          image.some((each) =>
            each.content.includes(`$S/${asset.path.split('/').at(-1)}`),
          ),
        ).toBe(true);
        for (const selfRun of [false, true])
          expect(
            buildSandboxAssets(environment, signals, agent, {
              agentVersion,
              selfRun,
            }),
          ).toContainEqual(asset);
      }
      expect(install).not.toContain('ENVIRONMENT');
    },
  );

  it('installs OpenCode from its lock, then the host’s version over it', () => {
    const install = installOf('opencode', '2.4.4');
    expect(install.indexOf('source $S/install-opencode.sh')).toBeLessThan(
      install.indexOf('source $S/install-agent-version.sh'),
    );
  });

  it('downloads the builds for the architecture', () => {
    expect(installOf('opencode', '2.4.4', 'aarch64')).toContain(
      'node-v$NODE_VERSION-linux-arm64.tar.gz',
    );
    expect(
      agentImageAssets('opencode', {
        agentVersion: '2.4.4',
        architecture: 'aarch64',
      }).find((a) => a.path.endsWith('/install-opencode.sh'))!.content,
    ).toContain('node_modules/opencode-linux-arm64/bin/opencode');
    expect(installOf('codex', '0.173.0')).toContain(
      'node-v$NODE_VERSION-linux-x64.tar.gz',
    );
  });
});
