/**
 * ABOUTME: Filters the tar stream of the agent's work tree on its way from the agent's sandbox to the verifier, on the
 * host: every file, link and directory passes byte for byte, ignored files such as .env.local included, except
 * version control, build output, installed dependencies and tool caches, which never reach the verifier, and the files
 * the check hashes, which pass wherever they are. From the .venv it drops, it keeps the names of the Python packages
 * the agent installed and where each came from. A stream it can't read fails the copy.
 */
import { Transform, type TransformCallback } from 'node:stream';

/** Paths left out at the app's root: version control, build output, vendored gems and Yarn's install output. */
export const EXCLUDED_AT_ROOT = [
  '.git',
  '.next',
  'dist',
  'build',
  'vendor/bundle',
  'vendor/cache',
  'tmp/cache',
  '.yarn/cache',
  '.yarn/unplugged',
  '.yarn/install-state.gz',
];

/** Directories left out wherever they are: installed dependencies and tool caches. */
export const EXCLUDED_ANYWHERE = [
  'node_modules',
  '.venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.turbo',
  '.svelte-kit',
  '.parcel-cache',
];

const BLOCK = 512;
/** The most an extended header (a long name or PAX records) may hold. */
const EXTENSION_CAP = 1024 * 1024;
/** The largest direct_url.json, in bytes, the filter reads; a larger one is listed unread, from its header alone. */
export const DIRECT_URL_CAP = 4000;
const DIST_INFO_DIR =
  /^\.venv\/lib\/python[^/]*\/site-packages\/([^/]+\.dist-info)$/;
const DIRECT_URL =
  /^\.venv\/lib\/python[^/]*\/site-packages\/([^/]+\.dist-info)\/direct_url\.json$/;

class UnreadableTree extends Error {}

/** A NUL-terminated header field as text. */
function field(block: Buffer, start: number, length: number): string {
  const raw = block.subarray(start, start + length);
  const end = raw.indexOf(0);
  return raw.subarray(0, end < 0 ? raw.length : end).toString('utf8');
}

/** A header's numeric field: octal text, or base-256 when its first byte has the high bit. */
function numeric(block: Buffer, start: number, length: number): number {
  const raw = block.subarray(start, start + length);
  if (raw[0]! & 0x80) {
    let value = raw[0]! & 0x7f;
    for (const byte of raw.subarray(1)) value = value * 256 + byte;
    return value;
  }
  const text = field(block, start, length).trim();
  if (!/^[0-7]*$/.test(text)) throw new UnreadableTree('size');
  return text ? parseInt(text, 8) : 0;
}

function checksumHolds(block: Buffer): boolean {
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : block[i]!;
  return numeric(block, 148, 8) === sum;
}

/** PAX records, `<length> <key>=<value>\n` each. */
function paxRecords(data: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let at = 0;
  while (at < data.length) {
    const space = data.indexOf(0x20, at);
    if (space < 0) throw new UnreadableTree('pax');
    const length = Number(data.subarray(at, space).toString('ascii'));
    if (
      !Number.isInteger(length) ||
      length <= space - at ||
      at + length > data.length
    )
      throw new UnreadableTree('pax');
    const record = data.subarray(space + 1, at + length - 1).toString('utf8');
    const eq = record.indexOf('=');
    if (eq < 0) throw new UnreadableTree('pax');
    records.set(record.slice(0, eq), record.slice(eq + 1));
    at += length;
  }
  return records;
}

/**
 * The tar stream of the directory `root` (the copied directory's name, the first part of every entry's path) with the
 * excluded directories left out, except `keep` (paths under the app's root) and the directories above them. After the
 * stream ends, `pythonPackages()` lists the Python packages the agent's .venv held.
 */
export class TreeFilter extends Transform {
  private readonly keep: Set<string>;
  private readonly keepDirs = new Set<string>();
  private head = Buffer.alloc(0);
  /** Bytes left of the current entry's data, padding included. */
  private left = 0;
  private forward = false;
  private captured: Buffer[] | null = null;
  private onData: ((data: Buffer) => void) | null = null;
  /** Extended headers read for the next entry, passed or dropped with it. */
  private pending: Buffer[] = [];
  private pendingPath: string | null = null;
  private pendingSize: number | null = null;
  private ended = false;
  private venv = false;
  private readonly packages = new Map<string, string>();

  constructor(
    private readonly root: string,
    keep: readonly string[],
  ) {
    super();
    this.keep = new Set(keep.map((path) => path.replace(/^\.\//, '')));
    for (const path of this.keep) {
      const parts = path.split('/');
      for (let i = 1; i < parts.length; i++)
        this.keepDirs.add(parts.slice(0, i).join('/'));
    }
  }

  /**
   * The Python packages the agent's .venv held, read from the stream: one line per `*.dist-info` directory, its name
   * and, after a tab, its direct_url.json on one line when it has one (`?` when that isn't a plain file or is larger
   * than `DIRECT_URL_CAP`); null when the tree has no .venv directory.
   */
  pythonPackages(): string | null {
    if (!this.venv) return null;
    return [...this.packages].map(([dir, url]) => `${dir}\t${url}`).join('\n');
  }

  /** Whether the entry at `path`, relative to the app's root, is left out. */
  excluded(path: string): boolean {
    if (path === '' || this.keep.has(path) || this.keepDirs.has(path))
      return false;
    if (
      EXCLUDED_AT_ROOT.some((dir) => path === dir || path.startsWith(`${dir}/`))
    )
      return true;
    return path.split('/').some((part) => EXCLUDED_ANYWHERE.includes(part));
  }

  override _transform(
    chunk: Buffer,
    _encoding: BufferEncoding,
    done: TransformCallback,
  ): void {
    try {
      this.consume(chunk);
      done();
    } catch (error) {
      done(error instanceof Error ? error : new UnreadableTree(String(error)));
    }
  }

  override _flush(done: TransformCallback): void {
    done(this.ended ? null : new UnreadableTree('the stream ended early'));
  }

  private consume(chunk: Buffer): void {
    let at = 0;
    while (at < chunk.length && !this.ended) {
      if (this.left === 0) {
        const take = chunk.subarray(at, at + BLOCK - this.head.length);
        at += take.length;
        this.head = Buffer.concat([this.head, take]);
        if (this.head.length < BLOCK) return;
        const block = this.head;
        this.head = Buffer.alloc(0);
        this.header(block);
        if (this.left === 0) this.entryEnd();
      } else {
        const take = chunk.subarray(
          at,
          at + Math.min(this.left, chunk.length - at),
        );
        at += take.length;
        this.left -= take.length;
        if (this.forward) this.push(take);
        this.captured?.push(take);
        if (this.left === 0) this.entryEnd();
      }
    }
  }

  private header(block: Buffer): void {
    if (block.every((byte) => byte === 0)) {
      // The end of the archive; anything after it is padding.
      this.push(Buffer.alloc(BLOCK * 2));
      this.ended = true;
      return;
    }
    if (!checksumHolds(block)) throw new UnreadableTree('checksum');
    const type = String.fromCharCode(block[156]!);
    const extended = type === 'x' || type === 'L' || type === 'K';
    const size = (!extended && this.pendingSize) || numeric(block, 124, 12);
    this.left = Math.ceil(size / BLOCK) * BLOCK;
    if (extended) {
      // An extended header for the next entry: kept until that entry decides whether both pass.
      if (size > EXTENSION_CAP) throw new UnreadableTree('extension');
      this.pending.push(block);
      this.forward = false;
      this.captured = [];
      this.onData = (padded) => {
        this.pending.push(padded);
        const data = padded.subarray(0, size);
        if (type === 'x') {
          const records = paxRecords(data);
          const path = records.get('path');
          if (path !== undefined) this.pendingPath = path;
          const large = records.get('size');
          if (large !== undefined) {
            if (!/^\d+$/.test(large)) throw new UnreadableTree('size');
            this.pendingSize = Number(large);
          }
        } else if (type === 'L') {
          const end = data.indexOf(0);
          this.pendingPath = data
            .subarray(0, end < 0 ? data.length : end)
            .toString('utf8');
        }
      };
      return;
    }
    if (type === 'g') {
      // A global header applies to the whole archive, so it always passes.
      this.forward = true;
      this.push(block);
      this.captured = null;
      this.onData = null;
      return;
    }
    const path = this.relative(this.pendingPath ?? this.headerPath(block));
    const extensions = this.pending;
    this.pending = [];
    this.pendingPath = null;
    this.pendingSize = null;
    this.forward = !this.excluded(path);
    if (this.forward)
      for (const part of [...extensions, block]) this.push(part);
    this.captured = null;
    this.onData = null;
    if (path === '.venv' && type === '5') this.venv = true;
    const dir = DIST_INFO_DIR.exec(path);
    if (dir && type === '5' && !this.packages.has(dir[1]!))
      this.packages.set(dir[1]!, '');
    const url = DIRECT_URL.exec(path);
    if (url) {
      if ((type !== '0' && type !== '\0') || size > DIRECT_URL_CAP)
        this.packages.set(url[1]!, '?');
      else {
        this.captured = [];
        this.onData = (padded) =>
          this.packages.set(
            url[1]!,
            padded
              .subarray(0, size)
              .toString('utf8')
              .replace(/[\n\r\t]/g, ''),
          );
      }
    }
  }

  /** Hands the entry's data, padding included, to what captured it. */
  private entryEnd(): void {
    const { captured, onData } = this;
    this.captured = null;
    this.onData = null;
    if (captured) onData?.(Buffer.concat(captured));
  }

  /** The entry's path from its header: a ustar prefix joined to its name. */
  private headerPath(block: Buffer): string {
    const name = field(block, 0, 100);
    const ustar = block.subarray(257, 263).toString('latin1') === 'ustar\0';
    const prefix = ustar ? field(block, 345, 155) : '';
    return prefix ? `${prefix}/${name}` : name;
  }

  /** The entry's path relative to the copied directory; a path outside it can't be read. */
  private relative(path: string): string {
    const trimmed = path.replace(/^\.\//, '').replace(/\/+$/, '');
    if (trimmed === this.root) return '';
    if (!trimmed.startsWith(`${this.root}/`))
      throw new UnreadableTree('an entry outside the tree');
    const rest = trimmed.slice(this.root.length + 1);
    if (rest.split('/').some((part) => part === '..'))
      throw new UnreadableTree('an entry outside the tree');
    return rest;
  }
}
