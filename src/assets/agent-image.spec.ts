/**
 * ABOUTME: Covers a self-run's agent image files and the setup.sh a sandbox started from that image
 * runs: on the sandbox image, they together run exactly the commands setup.sh runs without either image, with
 * nothing of the environment in an image, and the agent's image installs only the agent.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import type { AgentKind } from '../run/agent-kind';
import {
  SANDBOX_IMAGE_INSTALL_SH,
  sandboxImageContext,
} from '../sandbox-image/context';
import type { SandboxArchitecture } from './architecture';
import {
  AGENT_IMAGE_INSTALL_SH,
  agentImageAssets,
  buildSandboxAssets,
} from './sandbox-assets';
import { UNPACK_FN } from './static-scripts';

const environment = findEnvironment('nextjs')!;
const signals = { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! };
const PROFILE = '. /etc/profile.d/zz-agent-picks-runtimes.sh\n';
const INSTALL_START = 't0=$(date +%s)\n';
const BASE = readFileSync(join(__dirname, '../../docker/Dockerfile'), 'utf8');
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

/** The sandbox image's runtimes script for `architecture`, from its build context. */
function runtimesOf(architecture: SandboxArchitecture): string {
  return sandboxImageContext(BASE, architecture).files.find(
    (f) => f.path === `root${SANDBOX_IMAGE_INSTALL_SH}`,
  )!.content;
}

/** The agent's own install steps in its image's script: what follows the script's `unpack` definition. */
function agentStepsOf(install: string): string {
  return install.slice(install.indexOf(UNPACK_FN) + UNPACK_FN.length + 1);
}

/** setup.sh's mitmproxy download, which the sandbox image's runtimes step makes instead. */
const MITMPROXY_DOWNLOAD =
  /^curl -fsSL https:\/\/downloads\.mitmproxy\.org\/\S+ \| tar -xz -C \$S\/bin\n/m;

describe('a sandbox started from the agent image', () => {
  it.each(SELF_RUN_AGENTS)(
    '%s: the sandbox image and the agent image install what setup.sh installed, and setup.sh runs everything else as before',
    (agent, agentVersion) => {
      for (const architecture of ['x86_64', 'aarch64'] as const) {
        const options = { agentVersion, architecture, selfRun: true };
        const full = setupOf(agent, options);
        const installed = setupOf(agent, { ...options, agentInstalled: true });
        const runtimes = runtimesOf(architecture);
        const install = installOf(agent, agentVersion, architecture);
        // The runtimes step is setup.sh's own install steps, then the mitmproxy binary setup.sh would download.
        const shared = runtimes.slice(
          runtimes.indexOf(INSTALL_START) + INSTALL_START.length,
          runtimes.indexOf('fetch "https://downloads.mitmproxy.org/'),
        );
        expect(shared).toContain('npm ci --no-audit --no-fund');
        const steps = agentStepsOf(install);
        expect(installed).not.toContain('npm ci --no-audit --no-fund');
        expect(installed).not.toMatch(MITMPROXY_DOWNLOAD);
        expect(installed.split(PROFILE)).toHaveLength(2);
        const download = MITMPROXY_DOWNLOAD.exec(full)![0];
        expect(
          installed
            .replace(PROFILE, () => shared + steps)
            .replace(
              't1=$(date +%s)\n\n',
              () => `t1=$(date +%s)\n\n${download}`,
            ),
        ).toBe(full);
        // The proxy's CA is still made in each sandbox, by the image's mitmdump.
        expect(installed).toContain(
          '$S/bin/mitmdump --set confdir=$S/mitm --set listen_host=127.0.0.1 -p 18999',
        );
        expect(runtimes).toContain('tar -xzf /tmp/mitmproxy.tgz -C $S/bin\n');
        expect(download).toContain(
          architecture === 'x86_64' ? 'linux-x86_64' : 'linux-aarch64',
        );
        expect(runtimes).toContain(
          architecture === 'x86_64' ? 'linux-x86_64' : 'linux-aarch64',
        );
        // Nothing of the environment, and no proxy, in either image.
        for (const image of [runtimes, install]) {
          expect(image).not.toContain('ENVIRONMENT');
          expect(image).not.toContain('mitmdump');
        }
      }
    },
  );

  it.each(SELF_RUN_AGENTS)(
    "%s: the agent image installs no runtime, no agent tools' lock and no trust store",
    (agent, agentVersion) => {
      const install = installOf(agent, agentVersion);
      for (const shared of [
        'nodejs.org',
        'python-build-standalone',
        'agent-tools.tsv',
        'npm ci --no-audit --no-fund >/dev/null 2>&1)\nfor b in',
        'update-ca-trust',
        'trust extract',
        'mitmproxy',
      ])
        expect(install).not.toContain(shared);
      // What the agent's own steps read from setup.sh.
      expect(install).toContain(
        'set -euo pipefail\nS=/opt/agent-picks\ncd $S\n',
      );
      expect(install).toContain(PROFILE + UNPACK_FN);
      expect(agentStepsOf(install).trim()).not.toBe('');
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
    "%s: holds the agent's files its install reads, as a run uploads them, and nothing a launch alone reads or the sandbox image holds",
    (agent, agentVersion, files) => {
      const image = agentImageAssets(agent, { agentVersion });
      expect(image.map((a) => a.path)).toEqual(
        [...files, 'install-agent.sh'].map(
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
    expect(
      agentImageAssets('opencode', {
        agentVersion: '2.4.4',
        architecture: 'aarch64',
      }).find((a) => a.path.endsWith('/install-opencode.sh'))!.content,
    ).toContain('node_modules/opencode-linux-arm64/bin/opencode');
    for (const asset of agentImageAssets('opencode', {
      agentVersion: '2.4.4',
      architecture: 'aarch64',
    }))
      expect(asset.content).not.toMatch(/x86_64|linux-x64/);
  });
});
