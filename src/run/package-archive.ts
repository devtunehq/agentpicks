/**
 * ABOUTME: Reads an npm package archive without running or unpacking any of it, and lists everything that stops it from
 * being compared with the published package: `compare-sdk` refuses some of it, and trying an unpublished package with
 * hosted agents all of it.
 */
import { createHash } from 'node:crypto';
import { posix } from 'node:path';
import { finished } from 'node:stream/promises';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';

import { isObject } from './source-rules';
import { TreeFilter, TreeTooLarge } from './tree-filter';

export const PACKAGE_LIMITS = {
  packedBytes: 10_000_000,
  unpackedBytes: 50_000_000,
  files: 5000,
};

/**
 * Why an archive can't be read at all: `unsafe` when it isn't what `npm pack` makes (links, devices, paths outside
 * `package/`, no readable package.json), `too_large` past `PACKAGE_LIMITS`, or when `packageSecrets` would take too long.
 */
export class PackageArchiveError extends Error {
  constructor(readonly reason: 'unsafe' | 'too_large') {
    super(`npm archive is ${reason}`);
  }
}

export interface PackageArchive {
  /** The archive's own SHA-512, as a lockfile records it. */
  integrity: string;
  manifest: Record<string, unknown>;
  /** Every file by its path in the package. */
  files: Map<string, { data: Buffer; executable: boolean }>;
}

export async function readPackageArchive(
  tarball: Buffer,
): Promise<PackageArchive> {
  if (tarball.length > PACKAGE_LIMITS.packedBytes)
    throw new PackageArchiveError('too_large');
  const files: PackageArchive['files'] = new Map();
  const filter = new TreeFilter('package', [], {
    entries: PACKAGE_LIMITS.files,
    bytes: PACKAGE_LIMITS.unpackedBytes,
    packageFile: (path, data, mode) =>
      files.set(path, {
        data,
        executable:
          (mode & 0o111) !== 0 || data.toString('latin1', 0, 2) === '#!',
      }),
  });
  try {
    const unpacked = gunzipSync(tarball, {
      maxOutputLength: PACKAGE_LIMITS.unpackedBytes,
    });
    filter.resume();
    const done = finished(filter);
    filter.end(unpacked);
    await done;
  } catch (error) {
    throw new PackageArchiveError(
      error instanceof TreeTooLarge ||
        (error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE'
        ? 'too_large'
        : 'unsafe',
    );
  }
  return {
    integrity:
      'sha512-' + createHash('sha512').update(tarball).digest('base64'),
    manifest: manifestOf(files.get('package.json')?.data),
    files,
  };
}

function manifestOf(data: Buffer | undefined) {
  try {
    const manifest: unknown = JSON.parse(data?.toString() ?? '');
    if (isObject(manifest)) return manifest;
  } catch {
    // The reason below says enough, without a fragment of the file.
  }
  throw new PackageArchiveError('unsafe');
}

/** One thing about a package that stops the comparison, with the names its message needs. */
export type PackageProblem =
  | { kind: 'name' | 'version'; found: string | null }
  | { kind: 'install_script'; scripts: string[] }
  | { kind: 'compiles' | 'compiled_code' | 'new_commands'; files: string[] }
  | { kind: 'bundled' | 'shrinkwrap' | 'changed_commands' }
  | {
      kind: 'dependencies';
      added: string[];
      removed: string[];
      changed: string[];
    }
  | { kind: 'platforms'; fields: string[] }
  | { kind: 'case_twins'; files: [string, string] };

/**
 * Everything that stops `archive` from being compared as `expected`, in the order to show it. Some kinds only show against
 * `published`, the package on npm; without it, `archive` is that package.
 */
export function packageProblems(
  { manifest, files }: PackageArchive,
  expected: { name: string; version: string; published?: PackageArchive },
): PackageProblem[] {
  const problems: PackageProblem[] = [];
  const paths = [...files.keys()];
  const add = (applies: boolean, problem: PackageProblem) => {
    if (applies) problems.push(problem);
  };
  const { name, version, published } = expected;
  add(manifest.name !== name, { kind: 'name', found: text(manifest.name) });
  add(manifest.version !== version, {
    kind: 'version',
    found: text(manifest.version),
  });

  const listed = manifest.scripts ?? {};
  const scripts = ['preinstall', 'install', 'postinstall'].filter(
    (key) => isObject(listed) && Object.hasOwn(listed, key),
  );
  add(scripts.length > 0 || !isObject(listed) || !!manifest.hasInstallScript, {
    kind: 'install_script',
    scripts,
  });
  const gyp = paths.filter((path) => posix.basename(path) === 'binding.gyp');
  add(gyp.length > 0 || !!manifest.gypfile, { kind: 'compiles', files: gyp });
  const compiled = paths.filter((path) => /\.node$/i.test(path));
  add(compiled.length > 0, { kind: 'compiled_code', files: compiled });
  add(
    [manifest.bundleDependencies, manifest.bundledDependencies].some(
      (value) =>
        value !== undefined && value !== false && !isDeepStrictEqual(value, []),
    ) || paths.some((path) => path.split('/').includes('node_modules')),
    { kind: 'bundled' },
  );
  add(files.has('npm-shrinkwrap.json'), { kind: 'shrinkwrap' });
  const twins = caseTwins(paths);
  if (twins) problems.push({ kind: 'case_twins', files: twins });
  if (!published) return problems;

  const dependencies = dependencyChanges(manifest, published.manifest);
  if (dependencies) problems.push({ kind: 'dependencies', ...dependencies });
  const binDir = commandDirectory(manifest);
  add(
    !isDeepStrictEqual(manifest.bin, published.manifest.bin) ||
      binDir !== commandDirectory(published.manifest),
    { kind: 'changed_commands' },
  );
  // npm reads the directory only without a `bin`, and leaves out what a dot hides.
  const from = manifest.bin ? undefined : binDir;
  const commands = paths.filter(
    (path) =>
      !published.files.has(path) &&
      (files.get(path)!.executable ||
        (from !== undefined &&
          path.startsWith(from) &&
          !/(?:^|\/)\./.test(path.slice(from.length)))),
  );
  add(commands.length > 0, { kind: 'new_commands', files: commands });
  const fields = ['os', 'cpu', 'libc', 'engines'].filter(
    (key) => !isDeepStrictEqual(manifest[key], published.manifest[key]),
  );
  add(fields.length > 0, { kind: 'platforms', fields });
  return problems;
}

/** The directory `directories.bin` names, as npm reads it: `bin/` inside the package, and '' for the package itself. */
function commandDirectory({ directories }: Record<string, unknown>) {
  const bin = isObject(directories) ? directories.bin : undefined;
  return bin
    ? posix.join('/', String(bin).replace(/[\\:]/g, '/'), '/').slice(1)
    : undefined;
}

/** The first two paths that differ only in capitals, which some machines write to one file. */
function caseTwins(paths: string[]): [string, string] | undefined {
  const seen = new Map<string, string>();
  for (const path of paths) {
    const twin = seen.get(path.toLowerCase());
    if (twin !== undefined) return [twin, path];
    seen.set(path.toLowerCase(), path);
  }
  return undefined;
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'optionalDependencies',
  'peerDependencies',
  'peerDependenciesMeta',
];

/** The packages whose place in either list of dependencies differs, or null when none does. */
function dependencyChanges(
  manifest: Record<string, unknown>,
  published: Record<string, unknown>,
) {
  const differs = new Set<string>();
  let same = true;
  for (const field of DEPENDENCY_FIELDS) {
    const [now = {}, before = {}] = [manifest[field], published[field]];
    if (isDeepStrictEqual(now, before)) continue;
    same = false;
    for (const name of Object.keys({ ...entries(now), ...entries(before) }))
      if (!isDeepStrictEqual(entries(now)[name], entries(before)[name]))
        differs.add(name);
  }
  if (same) return null;
  const lists = (of: Record<string, unknown>, name: string) =>
    DEPENDENCY_FIELDS.some((field) => Object.hasOwn(entries(of[field]), name));
  const names = [...differs];
  return {
    added: names.filter((name) => !lists(published, name)),
    removed: names.filter((name) => !lists(manifest, name)),
    changed: names.filter(
      (name) => lists(published, name) && lists(manifest, name),
    ),
  };
}

const entries = (value: unknown) => (isObject(value) ? value : {});
const text = (value: unknown) => (typeof value === 'string' ? value : null);
