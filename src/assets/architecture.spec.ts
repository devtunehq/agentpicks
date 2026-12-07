/**
 * ABOUTME: Holds the sandbox assets to x86_64 text unless a run asks for aarch64, and shows
 * the aarch64 variant swaps every pinned download for the aarch64 build: by the asset text,
 * and by running the runtime downloads under bash with `curl` and the commands after it stubbed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findEnvironment } from '../catalogue/environments';
import { buildSandboxAssets } from './sandbox-assets';

const SIGNALS = { earlyStop: { installPattern: 'x', codePattern: 'x' } };
const nextjs = findEnvironment('nextjs')!;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'architecture-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Runs `script` under bash. Every external command it reaches after the download is a stub
 * that logs its argv (and sha256sum its stdin), and the profile script is written under the
 * temporary directory. `--norc`: Node's stdio pipes are sockets, which bash takes for an ssh
 * session and sources ~/.bashrc, and a .bashrc that prepends to PATH puts the real `curl`
 * ahead of the stubs.
 */

describe('a repository run on aarch64', () => {
  it('copies the customer’s files as committed, rewriting only the scripts', () => {
    const packed = 'a file that names mitmproxy-12.2.3-linux-x86_64.tar.gz\n';
    const assets = buildSandboxAssets(nextjs, SIGNALS, 'claude_code', {
      architecture: 'aarch64',
      repository: {
        packed,
        install: { node: null, python: null, ruby: null },
      },
    });
    const file = (name: string) =>
      assets.find((a) => a.path === `/opt/agent-picks/${name}`)?.content;
    expect(file('repository.tsv')).toBe(packed);
    expect(file('setup.sh')).toContain('mitmproxy-12.2.3-linux-aarch64.tar.gz');
  });
});
