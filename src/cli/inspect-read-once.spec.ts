/**
 * ABOUTME: `inspectRun` reads and hashes a bundle's artifacts once, building the results row from the bundle it read
 * rather than reading the bundle again.
 */
import * as fs from 'node:fs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { CLAUDE_CODE_TRANSCRIPT } from '../__fixtures__/transcripts';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { writeBundle } from './bundle';
import { inspectRun } from './inspect-command';

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, openSync: vi.fn(actual.openSync) };
});

const RUN = '2830ec6c-c4b6-46ca-8023-c0ef7b102a77';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-inspect-once-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('opens each artifact once', async () => {
  const { dir: bundle } = await writeBundle({
    outDir: dir,
    manifest: {
      runId: RUN,
      runner: { name: '@devtune/agentpicks', version: '0.6.0' },
      agent: {
        kind: 'claude_code',
        version: '2.1.335',
        model: 'claude-haiku-5-5',
      },
      host: { os: 'linux', arch: 'x64' },
      sandbox: {
        provider: 'docker',
        imageDigest: `sha256:${'c'.repeat(64)}`,
        egressIp: null,
      },
      stack: { slug: 'nextjs', starter: 'nextjs', lockDigest: 'a'.repeat(64) },
      request: {
        category: 'error-tracking',
        intent: 'add',
        prompt: 'Add error tracking to this app.',
      },
      startedAt: '2026-12-03T13:22:02.645Z',
      finishedAt: '2026-12-03T13:25:07.645Z',
    },
    earlyStop: CATEGORY_EARLY_STOP['error-tracking']!,
    artifacts: { 'transcript.jsonl': CLAUDE_CODE_TRANSCRIPT },
    counts: new Map(),
  });
  vi.mocked(fs.openSync).mockClear();
  inspectRun(bundle);
  const transcript = join(bundle, 'artifacts', 'transcript.jsonl');
  expect(
    vi.mocked(fs.openSync).mock.calls.filter(([path]) => path === transcript),
  ).toHaveLength(1);
});
