/**
 * ABOUTME: Cost of reading back an agent's tree whose entries sit under very deep paths, within
 * the hosted caps (50,000 entries, 4096-byte paths).
 */
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { expect, it } from 'vitest';

import { HOSTED_TREE_LIMITS, TreeFilter } from './tree-filter';

function header(name: string, type: string, size: number): Buffer {
  const block = Buffer.alloc(512);
  block.write(name.slice(0, 100), 0);
  block.write('0000644\0', 100);
  block.write('0000000\0', 108);
  block.write('0000000\0', 116);
  block.write(`${size.toString(8).padStart(11, '0')}\0`, 124);
  block.write('00000000000\0', 136);
  block.write('        ', 148);
  block.write(type, 156);
  block.write('ustar\0', 257);
  block.write('00', 263);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

/** A regular empty file at `path`, named by a PAX `path` record. */
function deepFile(path: string): Buffer[] {
  const body = ` path=${path}\n`;
  let length = body.length;
  while (`${length}${body}`.length !== length)
    length = `${length}${body}`.length;
  const record = Buffer.from(`${length}${body}`);
  const padded = Buffer.alloc(Math.ceil(record.length / 512) * 512);
  record.copy(padded);
  return [header('pax', 'x', record.length), padded, header('f', '0', 0)];
}

it('reads 2,000 entries under 4,000-byte paths in under five seconds', async () => {
  const blocks = [header('app', '5', 0)];
  for (let i = 0; i < 2000; i++)
    blocks.push(...deepFile(`app/${'a/'.repeat(1990)}${i}`));
  blocks.push(Buffer.alloc(1024));
  const input = Buffer.concat(blocks);

  const filter = new TreeFilter('app', [], HOSTED_TREE_LIMITS);
  filter.resume();
  const started = performance.now();
  await pipeline(
    Readable.from(
      Array.from({ length: Math.ceil(input.length / 65536) }, (_, i) =>
        input.subarray(i * 65536, (i + 1) * 65536),
      ),
    ),
    filter,
  );
  const ms = performance.now() - started;
  expect(ms).toBeLessThan(5000);
});
