/**
 * ABOUTME: A starter app as one plain tar file, so a report can name the project a run started from by a SHA-256 anyone
 * can check. The same starter always gives the same bytes: paths sorted, no owner and no date.
 */
import type { EnvironmentDefinition } from '../catalogue/environments';
import { entryBytes, type LockedEntry } from '../locks/locked-files';
import { INSTRUCTION_FILES } from './environment-scripts';
import { lockedStarter } from './locked-starter';

const BLOCK = 512;

/** The project a run in `environment` starts from, before its dependencies install; null for an empty folder. */
export function starterArchive(
  environment: Pick<EnvironmentDefinition, 'starter' | 'stripInstructions'>,
): Buffer | null {
  const removed = environment.stripInstructions
    ? INSTRUCTION_FILES.split(' ')
    : [];
  const files = lockedStarter(environment.starter).files.filter(
    ({ path }) =>
      !removed.some((gone) => path === gone || path.startsWith(`${gone}/`)),
  );
  return files.length > 0 ? tar(files) : null;
}

export function tar(entries: LockedEntry[]): Buffer {
  const sorted = [...entries].sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  );
  const parts = sorted.flatMap((entry) => {
    if (entry.kind === 'dir') return [header(`${entry.path}/`, 0o755, 0, '5')];
    if (entry.kind === 'link')
      return [header(entry.path, 0o777, 0, '2', entry.target)];
    const bytes = entryBytes(entry);
    return [
      header(entry.path, entry.executable ? 0o755 : 0o644, bytes.length, '0'),
      bytes,
      Buffer.alloc((BLOCK - (bytes.length % BLOCK)) % BLOCK),
    ];
  });
  return Buffer.concat([...parts, Buffer.alloc(2 * BLOCK)]);
}

/** One ustar header: type 0 is a file, 2 a link and 5 a directory. */
function header(
  path: string,
  mode: number,
  size: number,
  type: '0' | '2' | '5',
  link = '',
): Buffer {
  if (Buffer.byteLength(path) > 100 || Buffer.byteLength(link) > 100)
    throw new Error(`${path} is too long for a plain tar file.`);
  const block = Buffer.alloc(BLOCK);
  const octal = (value: number, at: number, width: number) =>
    block.write(`${value.toString(8).padStart(width - 1, '0')}\0`, at);
  block.write(path, 0);
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  octal(size, 124, 12);
  octal(0, 136, 12);
  // The checksum is summed with its own field read as spaces.
  block.write(' '.repeat(8), 148);
  block.write(type, 156);
  block.write(link, 157);
  block.write('ustar\x0000', 257);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}
