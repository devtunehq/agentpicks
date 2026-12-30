/**
 * ABOUTME: Reading a run's artifacts from its sandbox: the same record whatever order the reads finish in, the first
 * failure reported, and an artifact the agent made enormous refused whole.
 */
import { expect, it } from 'vitest';

import { bytesWithin } from '../sandbox/hosted-copy';
import { ByteLimitError, type Sandbox } from '../sandbox/provider';
import { RUN_ARTIFACTS, collectArtifacts } from './sandbox-run';

/** A sandbox whose reads finish last first, and fail for the names in `failing`. */
const lastFirst = (failing: string[] = []): Sandbox => ({
  id: 'stub',
  exec: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
  spawn: async () => {},
  writeFile: async () => {},
  destroy: async () => {},
  readFile: async (path: string) => {
    const name = path.split('/').at(-1)!;
    const place = RUN_ARTIFACTS.findIndex((artifact) => artifact === name);
    await new Promise((done) => setTimeout(done, RUN_ARTIFACTS.length - place));
    if (failing.includes(name)) throw new Error(`could not read ${name}`);
    return name === 'mitm.log' ? null : `the ${name}`;
  },
});

it('keeps the artifacts in their order, whichever read finishes first', async () => {
  const read = await collectArtifacts(lastFirst(), (text) => text);
  expect(Object.entries(read)).toEqual(
    RUN_ARTIFACTS.filter((name) => name !== 'mitm.log').map((name) => [
      name,
      `the ${name}`,
    ]),
  );
});

it('throws the first failed read in that order, without waiting for the reads after it', async () => {
  const box = lastFirst(['meta.json', 'agent.err']);
  const { readFile } = box;
  box.readFile = (path) =>
    path.endsWith('/transcript.jsonl') ? new Promise(() => {}) : readFile(path);
  await expect(
    collectArtifacts(
      box,
      (text) => text,
      () => {},
    ),
  ).rejects.toThrow('could not read meta.json');
});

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
