/**
 * ABOUTME: What the hosted worker does with a run artifact the sandbox's agent made enormous.
 */
import { expect, it } from 'vitest';

import { bytesWithin } from '../sandbox/hosted-copy';
import { ByteLimitError, type Sandbox } from '../sandbox/provider';
import { collectArtifacts } from './sandbox-run';

it('refuses a 64 MiB transcript whole', async () => {
  const huge = 'x'.repeat(64 * 1024 * 1024);
  const box: Sandbox = {
    id: 'stub',
    exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
    spawn: async () => {},
    writeFile: async () => {},
    destroy: async () => {},
    readFile: async (path: string) =>
      path.endsWith('/transcript.jsonl') ? huge : null,
    // As the hosted providers read: a file over `maxBytes` throws.
    readBytes: async (path: string, maxBytes: number) =>
      path.endsWith('/transcript.jsonl')
        ? bytesWithin(new Blob([huge]).stream(), maxBytes, path)
        : null,
  };

  await expect(collectArtifacts(box, (text) => text)).rejects.toThrow(
    new ByteLimitError(
      'transcript.jsonl is over 16 MiB, the most Agent Picks reads of one artifact',
    ),
  );
});
