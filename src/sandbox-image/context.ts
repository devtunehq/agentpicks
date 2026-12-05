/**
 * ABOUTME: The build context of the published sandbox image, one per architecture: the shipped Dockerfile's base, then
 * one runtimes layer (setup.sh's trust-store edits, Node, Python, the agent-tools lock and a checksum-pinned
 * mitmproxy binary), with no agent's own install and no mitmproxy CA. Its recipe hash is the sha256 of the context,
 * which the release labels the image with and a local build of the same recipe can compute.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  forArchitecture,
  type SandboxArchitecture,
} from '../assets/architecture';
import { lockedStarter } from '../assets/locked-starter';
import { SANDBOX_ROOT } from '../assets/script';
import { agentImageInstallScript, SETUP_SH } from '../assets/static-scripts';
import { packEntries } from '../locks/locked-files';

/** The script the runtimes layer's `RUN` executes. */
export const SANDBOX_IMAGE_INSTALL_SH = `${SANDBOX_ROOT}/install-runtimes.sh`;

/**
 * The runtimes layer's command. BuildKit describes the step's cache record by it, and no other build runs it, so it
 * names the build cache a local build of this recipe leaves, apart from the agent images' install step.
 */
export const SANDBOX_IMAGE_RUN = `bash ${SANDBOX_IMAGE_INSTALL_SH} && rm -rf ~/.npm`;

/** The mitmproxy release setup.sh downloads, and each architecture's tarball checksum (mitmproxy publishes none). */
export const MITMPROXY_VERSION = '12.2.3';
const MITMPROXY_SHA256: Record<SandboxArchitecture, string> = {
  x86_64: '2e95286b618fa6fd33e5e62a78c2e5112571d85f42ec2bac29b97ee242bdb5c5',
  aarch64: 'b358643a6c4f4b39e33d985350f660b724fece95687d7daa899ef0c4e211f681',
};

export interface SandboxImageContext {
  architecture: SandboxArchitecture;
  /** Each file of the context, by its path inside it. */
  files: { path: string; content: string }[];
  /** `sha256:<hex>` over every file's path and content. */
  recipe: string;
}

/**
 * mitmproxy's binaries into `$S/bin`, where setup.sh puts them, checksum-checked with setup.sh's `fetch`. Its CA is
 * generated per run, never here.
 */
function mitmproxyStep(architecture: SandboxArchitecture): string {
  const url = `https://downloads.mitmproxy.org/${MITMPROXY_VERSION}/mitmproxy-${MITMPROXY_VERSION}-linux-${architecture}.tar.gz`;
  return [
    `fetch "${url}" /tmp/mitmproxy.tgz \\`,
    `  ${MITMPROXY_SHA256[architecture]}`,
    'tar -xzf /tmp/mitmproxy.tgz -C $S/bin',
    'rm -f /tmp/mitmproxy.tgz',
    '',
  ].join('\n');
}

/**
 * The context for `architecture`, from the base Dockerfile shipped in the package (`docker/Dockerfile`). Its runtimes
 * script is setup.sh's own install steps as an agent image runs them (`agentImageInstallScript`), with no agent, then
 * the mitmproxy step.
 */
export function sandboxImageContext(
  baseDockerfile: string,
  architecture: SandboxArchitecture,
): SandboxImageContext {
  const install =
    forArchitecture(agentImageInstallScript(SETUP_SH), architecture) +
    mitmproxyStep(architecture);
  const files = [
    {
      path: 'Dockerfile',
      content: `${baseDockerfile.trimEnd()}\n\nCOPY root/ /\nRUN ["bash", "-lc", "${SANDBOX_IMAGE_RUN}"]\n`,
    },
    { path: `root${SANDBOX_IMAGE_INSTALL_SH}`, content: install },
    {
      path: `root${SANDBOX_ROOT}/agent-tools.tsv`,
      content: packEntries(lockedStarter('agent-tools').files),
    },
  ].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { architecture, files, recipe: recipeHash(files) };
}

/** `sha256:<hex>` over each file's path and content, in the order given. */
export function recipeHash(files: SandboxImageContext['files']): string {
  const hash = createHash('sha256');
  for (const file of files) hash.update(`${file.path}\0${file.content}\0`);
  return `sha256:${hash.digest('hex')}`;
}

/** Writes `context`'s files under `dir`, which should be empty. */
export function writeSandboxImageContext(
  dir: string,
  context: SandboxImageContext,
): void {
  for (const file of context.files) {
    const path = join(dir, file.path);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file.content);
  }
}
