/**
 * ABOUTME: Standard output whose reader closes early: print-only commands exit 0 at once, every other command keeps
 * working with its writes dropped and returns its own status, and an error other than a closed pipe still throws.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { expect, it, vi } from 'vitest';

import { closableOutput } from './closed-output';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';

/** A pipe whose reader closes after `open` writes, as `| head -1` does, recording what reached it. */
function pipe(open: number) {
  const written: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      if (written.length >= open)
        return done(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      written.push(chunk.toString());
      done();
    },
  });
  return { stream, written };
}

const closed = () => new Promise((resolve) => setImmediate(resolve));

it.each(['inspect', 'results', 'catalogue', 'schema', undefined, '--version'])(
  'ends %s with exit 0 once the reader closes',
  async (command) => {
    const { stream } = pipe(0);
    const exit = vi.fn();
    const write = closableOutput(stream, command, exit);
    write('line\n');
    await closed();
    expect(exit).toHaveBeenCalledWith(0);
  },
);

it.each(['run', 'upload', 'init', 'whoami', 'list', 'doctor', 'validate'])(
  'keeps %s working once the reader closes, dropping what it writes after',
  async (command) => {
    const { stream, written } = pipe(1);
    const exit = vi.fn();
    const write = closableOutput(stream, command, exit);
    write('first\n');
    write('second\n');
    await closed();
    write('third\n');
    await closed();
    expect(exit).not.toHaveBeenCalled();
    expect(written).toEqual(['first\n']);
  },
);

it('throws an error other than a closed pipe', () => {
  const { stream } = pipe(0);
  closableOutput(stream, 'run', vi.fn());
  expect(() =>
    stream.emit(
      'error',
      Object.assign(new Error('write EIO'), { code: 'EIO' }),
    ),
  ).toThrow('write EIO');
});

it('keeps validate’s exit 1 for an invalid setup when the reader has closed', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'agentpicks-closed-output-'));
  try {
    writeFileSync(join(cwd, 'bad.yaml'), 'job: 1\n');
    const { stream } = pipe(0);
    const exit = vi.fn();
    const write = closableOutput(stream, 'validate', exit);
    const errors: string[] = [];
    const ctx: CliContext = {
      io: fakeHost(),
      out: (line) => write(`${line}\n`),
      err: (line) => errors.push(line),
      cwd,
      dockerfileDir: '/pkg/docker',
      stdinIsTerminal: false,
    };
    expect(await main(['validate', './bad.yaml'], ctx)).toBe(1);
    await closed();
    expect(exit).not.toHaveBeenCalled();
    expect(errors).not.toEqual([]);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
