/**
 * ABOUTME: Covers the published sandbox image's build context: its runtimes step is setup.sh's install with no
 * agent, plus a checksum-pinned mitmproxy for the context's own architecture, under one fixed command; its recipe
 * hash is stable and moves with any file.
 */
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { forArchitecture } from '../assets/architecture';
import { buildSandboxAssets } from '../assets/sandbox-assets';
import { agentImageInstallScript, SETUP_SH } from '../assets/static-scripts';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import {
  MITMPROXY_VERSION,
  recipeHash,
  SANDBOX_IMAGE_INSTALL_SH,
  SANDBOX_IMAGE_RUN,
  sandboxImageContext,
  writeSandboxImageContext,
} from './context';

const BASE = readFileSync(join(__dirname, '../../docker/Dockerfile'), 'utf8');
const ARCHITECTURES = ['x86_64', 'aarch64'] as const;

function file(
  context: ReturnType<typeof sandboxImageContext>,
  path: string,
): string {
  return context.files.find((f) => f.path === path)!.content;
}

describe('the sandbox image context', () => {
  it.each(ARCHITECTURES)(
    '%s: the base, then one runtimes step under the fixed command',
    (architecture) => {
      const dockerfile = file(
        sandboxImageContext(BASE, architecture),
        'Dockerfile',
      );
      expect(dockerfile.startsWith(BASE.trimEnd())).toBe(true);
      expect(dockerfile.slice(BASE.trimEnd().length)).toBe(
        `\n\nCOPY root/ /\nRUN ["bash", "-lc", "${SANDBOX_IMAGE_RUN}"]\n`,
      );
      expect(SANDBOX_IMAGE_RUN).toBe(
        'bash /opt/agent-picks/install-runtimes.sh && rm -rf ~/.npm',
      );
    },
  );

  it.each(ARCHITECTURES)(
    "%s: the runtimes step is setup.sh's trust store and install steps with no agent, and the tools lock a run uploads",
    (architecture) => {
      const context = sandboxImageContext(BASE, architecture);
      const install = file(context, `root${SANDBOX_IMAGE_INSTALL_SH}`);
      expect(
        install.startsWith(
          forArchitecture(agentImageInstallScript(SETUP_SH), architecture),
        ),
      ).toBe(true);
      expect(file(context, 'root/opt/agent-picks/agent-tools.tsv')).toBe(
        buildSandboxAssets(
          findEnvironment('nextjs')!,
          { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! },
          'claude_code',
          { architecture, selfRun: true },
        ).find((a) => a.path.endsWith('/agent-tools.tsv'))!.content,
      );
      expect(context.files.map((f) => f.path)).toEqual([
        'Dockerfile',
        'root/opt/agent-picks/agent-tools.tsv',
        'root/opt/agent-picks/install-runtimes.sh',
      ]);
    },
  );

  it('pins mitmproxy for each architecture, at the version setup.sh downloads, with no CA', () => {
    expect(SETUP_SH).toContain(
      `https://downloads.mitmproxy.org/${MITMPROXY_VERSION}/mitmproxy-${MITMPROXY_VERSION}-linux-x86_64.tar.gz`,
    );
    const x86 = file(
      sandboxImageContext(BASE, 'x86_64'),
      `root${SANDBOX_IMAGE_INSTALL_SH}`,
    );
    const arm = file(
      sandboxImageContext(BASE, 'aarch64'),
      `root${SANDBOX_IMAGE_INSTALL_SH}`,
    );
    expect(x86).toContain(
      `mitmproxy-${MITMPROXY_VERSION}-linux-x86_64.tar.gz" /tmp/mitmproxy.tgz \\\n  2e95286b618fa6fd33e5e62a78c2e5112571d85f42ec2bac29b97ee242bdb5c5\n`,
    );
    expect(arm).toContain(
      `mitmproxy-${MITMPROXY_VERSION}-linux-aarch64.tar.gz" /tmp/mitmproxy.tgz \\\n  b358643a6c4f4b39e33d985350f660b724fece95687d7daa899ef0c4e211f681\n`,
    );
    // No x86_64 download is left in the aarch64 script: Node, Python and mitmproxy are all swapped.
    expect(arm).not.toMatch(/x86_64|linux-x64/);
    for (const script of [x86, arm]) {
      expect(script).toContain('tar -xzf /tmp/mitmproxy.tgz -C $S/bin\n');
      expect(script).not.toContain('mitmproxy-ca');
      expect(script).not.toContain('mitmdump');
      expect(script).not.toContain('bash $S/make-env.sh');
    }
  });

  it('hashes the same input to the same recipe, and any change to another', () => {
    const recipe = sandboxImageContext(BASE, 'x86_64').recipe;
    expect(recipe).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(sandboxImageContext(BASE, 'x86_64').recipe).toBe(recipe);
    expect(sandboxImageContext(BASE, 'aarch64').recipe).not.toBe(recipe);
    expect(sandboxImageContext(`${BASE}RUN true\n`, 'x86_64').recipe).not.toBe(
      recipe,
    );
    // Any one file's content or path moves it.
    const { files } = sandboxImageContext(BASE, 'x86_64');
    expect(recipeHash(files)).toBe(recipe);
    files.forEach((f, i) => {
      const changed = files.map((g, j) =>
        j === i ? { ...g, content: `${g.content}#\n` } : g,
      );
      expect(recipeHash(changed)).not.toBe(recipe);
      const moved = files.map((g, j) =>
        j === i ? { ...g, path: `${g.path}.moved` } : g,
      );
      expect(recipeHash(moved)).not.toBe(recipe);
    });
  });

  it('writes every file under the directory it is given', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agentpicks-image-context-'));
    try {
      const context = sandboxImageContext(BASE, 'aarch64');
      writeSandboxImageContext(dir, context);
      for (const { path, content } of context.files)
        expect(readFileSync(join(dir, path), 'utf8')).toBe(content);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
