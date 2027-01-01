/**
 * ABOUTME: Which copy of an npm package a finished app uses, read from its package.json and its lockfile: npm's, pnpm's,
 * ABOUTME: classic Yarn's or Bun's. The files are the agent's, so nothing they say is run or trusted beyond that.
 */
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';
import { parse as parseYaml } from 'yaml';

import { isObject } from './source-rules';

/** The lockfiles read. Yarn 2 and later's holds no digest of npm's, and bun.lockb isn't text. */
export const PACKAGE_LOCKS = [
  'package-lock.json',
  'npm-shrinkwrap.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lock',
] as const;
export type PackageLock = (typeof PACKAGE_LOCKS)[number];

/** One folder's package.json and lockfiles, as text. */
export interface LockedFolder {
  manifest: string | null;
  locks: { name: PackageLock; text: string }[];
}

export interface NpmCopy {
  package: string;
  version: string;
  integrity: string;
}

interface LockedCopy {
  version: unknown;
  integrity: unknown;
  /** Whether it is the one the app itself depends on now, not one another package brought or an earlier package.json. */
  own: boolean;
}

const at = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((v, key) => (isObject(v) ? v[key] : undefined), value);

const entries = (value: unknown) =>
  isObject(value) ? Object.entries(value) : [];

/** The range `manifest` asks for `name` at, or undefined when it doesn't. */
function ownRange(manifest: unknown, name: string): string | undefined {
  for (const field of [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
  ]) {
    const range = at(manifest, field, name);
    if (typeof range === 'string') return range;
  }
  return undefined;
}

function npmCopies(
  text: string,
  name: string,
  range: string | undefined,
): LockedCopy[] {
  const packages = at(JSON.parse(text), 'packages');
  const current = ownRange(at(packages, ''), name) === range;
  const own = `node_modules/${name}`;
  return entries(packages).flatMap(([path, entry]) =>
    // One with a name of its own is another package, installed under this one's.
    (path === own || path.endsWith(`/${own}`)) &&
    (at(entry, 'name') ?? name) === name
      ? [
          {
            version: at(entry, 'version'),
            integrity: at(entry, 'integrity'),
            own: path === own && current,
          },
        ]
      : [],
  );
}

function pnpmCopies(
  text: string,
  name: string,
  range: string | undefined,
): LockedCopy[] {
  const lock: unknown = parseYaml(text);
  const app = at(lock, 'importers', '.');
  const used = [
    'dependencies',
    'devDependencies',
    'optionalDependencies',
  ].flatMap((field) => {
    // The version, then the peers it was resolved with: `1.2.3(react@19.0.0)`.
    const version = at(app, field, name, 'version');
    return typeof version === 'string' &&
      at(app, field, name, 'specifier') === range
      ? [version.split('(')[0]]
      : [];
  });
  return entries(at(lock, 'packages')).flatMap(([key, entry]) => {
    if (!key.startsWith(`${name}@`)) return [];
    const version = key.slice(name.length + 1);
    return [
      {
        version,
        integrity: at(entry, 'resolution', 'integrity'),
        own: used.includes(version),
      },
    ];
  });
}

/** Classic Yarn's blocks: a line of descriptors, such as `"a@^1", a@1:`, then its fields, each indented by two. */
function yarnCopies(
  text: string,
  name: string,
  range: string | undefined,
): LockedCopy[] {
  return text.split(/\r?\n(?=[^\s#])/).flatMap((block) => {
    const [header = '', ...lines] = block.split(/\r?\n/);
    const asked = header
      .replace(/:$/, '')
      .split(',')
      .map((descriptor) => descriptor.trim().replace(/^"|"$/g, ''));
    // `acme@npm:other@1` is another package, installed under this one's name.
    if (
      !asked.some(
        (descriptor) =>
          descriptor.startsWith(`${name}@`) &&
          !descriptor.startsWith(`${name}@npm:`),
      )
    )
      return [];
    const field = (key: string) =>
      lines
        .find((line) => line.startsWith(`  ${key} `))
        ?.slice(key.length + 3)
        .replace(/^"|"$/g, '');
    return [
      {
        version: field('version'),
        integrity: field('integrity'),
        own: range !== undefined && asked.includes(`${name}@${range}`),
      },
    ];
  });
}

function bunCopies(
  text: string,
  name: string,
  range: string | undefined,
): LockedCopy[] {
  const errors: ParseError[] = [];
  const lock: unknown = parseJsonc(text, errors, { allowTrailingComma: true });
  if (errors.length) throw new Error('bun.lock is not whole');
  const current = ownRange(at(lock, 'workspaces', ''), name) === range;
  return entries(at(lock, 'packages')).flatMap(([key, entry]) => {
    const [id, ...rest] = Array.isArray(entry) ? (entry as unknown[]) : [];
    if (typeof id !== 'string' || !id.startsWith(`${name}@`)) return [];
    return [
      {
        version: id.slice(name.length + 1),
        integrity: rest.findLast((part) => typeof part === 'string'),
        own: key === name && current,
      },
    ];
  });
}

/**
 * What the app does with `expected`, over the folders that hold a lockfile:
 *
 * - `uses`: every folder that depends on the package has one lockfile, which resolves that dependency to this version and
 *   digest;
 * - `wrong`: a lockfile names this version with another digest of the same kind, so its bytes came from somewhere else;
 * - `other`: it depends on another version, on none, or it isn't clear which. A digest of another kind, such as the sha1
 *   an old lockfile holds, says nothing of the bytes, and neither does an entry that also allows others.
 */
export function installedPackage(
  folders: readonly LockedFolder[],
  expected: NpmCopy,
): 'uses' | 'wrong' | 'other' {
  const name = expected.package;
  const kind = expected.integrity.split('-', 1)[0];
  // One entry can allow several digests, separated by spaces, each with options after a `?`.
  const digests = ({ integrity }: LockedCopy) =>
    typeof integrity === 'string'
      ? integrity
          .split(/\s+/)
          .filter((digest) => digest.startsWith(`${kind}-`))
          .map((digest) => digest.split('?', 1)[0])
      : [];
  const uses: boolean[] = [];
  for (const { manifest, locks } of folders) {
    let range: string | undefined;
    const copies: LockedCopy[] = [];
    let clear = locks.length === 1;
    try {
      range =
        manifest === null ? undefined : ownRange(JSON.parse(manifest), name);
      for (const { name: file, text } of locks)
        copies.push(
          ...(file === 'pnpm-lock.yaml'
            ? pnpmCopies(text, name, range)
            : file === 'yarn.lock'
              ? yarnCopies(text, name, range)
              : file === 'bun.lock'
                ? bunCopies(text, name, range)
                : npmCopies(text, name, range)),
        );
    } catch {
      clear = false;
    }
    if (
      copies.some((copy) => {
        const named = digests(copy);
        return (
          copy.version === expected.version &&
          named.length > 0 &&
          !named.includes(expected.integrity)
        );
      })
    )
      return 'wrong';
    const own = copies.filter((copy) => copy.own);
    if (range !== undefined || own.length > 0)
      uses.push(
        clear &&
          range !== undefined &&
          own.length === 1 &&
          own[0]!.version === expected.version &&
          new Set(digests(own[0]!)).size === 1 &&
          digests(own[0]!)[0] === expected.integrity,
      );
  }
  return uses.length > 0 && uses.every(Boolean) ? 'uses' : 'other';
}
