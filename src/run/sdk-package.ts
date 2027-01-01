/** ABOUTME: Freeze and validate local npm releases and a same-version candidate before starting Docker. */
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import {
  PACKAGE_LIMITS,
  packageProblems,
  readPackageArchive,
  type PackageArchive,
  type PackageProblem,
} from './package-archive';
import {
  NPM_NAME,
  NPM_REGISTRY_HOST,
  PLAIN_VERSION,
  isObject,
} from './source-rules';

export const sdkName = new RegExp('^' + NPM_NAME + '$');
const lockPath = new RegExp(
  '^node_modules/' + NPM_NAME + '(?:/node_modules/' + NPM_NAME + ')*$',
);
const sha512 = /^sha512-[A-Za-z0-9+/]{86}==$/;
export const digest = (bytes: Buffer | string) =>
  createHash('sha256').update(bytes).digest('hex');

export class SdkInputError extends Error {}

export function readInput(file: string, limit: number): Buffer {
  try {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile() || !stat.size || stat.size > limit)
        throw new SdkInputError('Invalid file size');
      const data = Buffer.alloc(stat.size);
      if (readSync(fd, data) !== data.length)
        throw new SdkInputError('Partial read');
      return data;
    } finally {
      closeSync(fd);
    }
  } catch {
    throw new SdkInputError(
      `Expected a readable, nonempty file of at most ${limit} bytes at ${file}`,
    );
  }
}

function json(text: string) {
  try {
    const data: unknown = JSON.parse(text);
    if (isObject(data)) return data;
  } catch {
    // Don't include a fragment of an input in diagnostics.
  }
  throw new SdkInputError('Invalid JSON object');
}

function releasePin(dir: string, name: string) {
  const text = readInput(join(dir, 'package-lock.json'), 5_000_000).toString();
  const lock = json(text);
  const packages = lock.packages;
  const path = 'node_modules/' + name;
  if (lock.lockfileVersion !== 3 || !isObject(packages))
    throw new SdkInputError('Expected an npm v3 lockfile');
  const root = packages[''];
  const entry = packages[path];
  if (
    !isObject(root) ||
    !isObject(entry) ||
    typeof entry.version !== 'string' ||
    !PLAIN_VERSION.test(entry.version) ||
    !isDeepStrictEqual(root.dependencies, { [name]: entry.version }) ||
    root.devDependencies ||
    root.optionalDependencies ||
    root.peerDependencies ||
    root.workspaces
  )
    throw new SdkInputError('Lock only the requested SDK at one exact version');
  for (const [key, item] of Object.entries(packages)) {
    if (!key) continue;
    const at = key.lastIndexOf('/node_modules/');
    const installedAs =
      at < 0
        ? key.slice('node_modules/'.length)
        : key.slice(at + '/node_modules/'.length);
    if (
      !lockPath.test(key) ||
      !isObject(item) ||
      item.link ||
      typeof item.version !== 'string' ||
      !PLAIN_VERSION.test(item.version)
    )
      throw new SdkInputError('Invalid npm dependency entry');
    // npm aliases install under another name. Only transitive entries may do so.
    const dep = item.name === undefined ? installedAs : item.name;
    if (
      typeof dep !== 'string' ||
      !sdkName.test(dep) ||
      (key === path && dep !== name)
    )
      throw new SdkInputError('Invalid npm package identity');
    // Every ancestor is checked by this loop. A nested bundle has no fetch of
    // its own and must terminate at a pinned registry package other than the SDK.
    if (item.inBundle === true) {
      const parent = key.slice(0, at);
      if (
        at < 0 ||
        parent === path ||
        !Object.hasOwn(packages, parent) ||
        item.resolved !== undefined ||
        item.integrity !== undefined
      )
        throw new SdkInputError(
          'Expected a bundled dependency under a pinned package',
        );
      continue;
    }
    if (
      (item.inBundle !== undefined && item.inBundle !== false) ||
      typeof item.integrity !== 'string' ||
      !sha512.test(item.integrity) ||
      item.resolved !==
        `https://${NPM_REGISTRY_HOST}/${dep}/-/${dep.split('/').at(-1)}-${item.version}.tgz`
    )
      throw new SdkInputError(
        'Expected exact public npm packages with SHA-512 integrity',
      );
  }
  return {
    name,
    entry,
    version: entry.version,
    integrity: entry.integrity,
    packages,
    lockDigest: digest(text),
  };
}

type Pin = ReturnType<typeof releasePin>;

export interface SdkPackage {
  pin: Pin;
  tarball: Buffer;
  archive: PackageArchive;
}

/**
 * What the comparison refuses, by its message. It installs from the baseline's lock with no install script and never
 * runs the package's commands, so compiled code, a shrinkwrap, names that differ only in capitals and `engines` stay.
 */
function refusal(problem: PackageProblem): string | undefined {
  switch (problem.kind) {
    case 'name':
    case 'version':
      return 'Package name or version differs from the release pin';
    case 'install_script':
    case 'compiles':
    case 'bundled':
      return 'Install hooks and bundled dependencies are unsupported';
    case 'new_commands':
      return 'Candidate adds an executable';
    case 'dependencies':
    case 'changed_commands':
      return changedSettings;
    case 'platforms':
      return problem.fields.some((field) => field !== 'engines')
        ? changedSettings
        : undefined;
    default:
      return undefined;
  }
}
const changedSettings =
  'Candidate changes dependencies, commands or supported platforms';

async function inspect(
  file: string,
  pin: Pin,
  baseline?: SdkPackage,
): Promise<SdkPackage> {
  const tarball = readInput(file, PACKAGE_LIMITS.packedBytes);
  const archive = await readPackageArchive(tarball).catch(() => {
    throw new SdkInputError('Invalid, unsafe or oversized npm archive');
  });
  if (!baseline && archive.integrity !== pin.integrity)
    throw new SdkInputError('Release SHA-512 differs from the lockfile');
  const problems = packageProblems(archive, {
    name: pin.name,
    version: pin.version,
    published: baseline?.archive,
  });
  for (const problem of problems) {
    const reason = refusal(problem);
    if (reason) throw new SdkInputError(reason);
  }
  return { pin, tarball, archive };
}

export function sdkRelease(dir: string, name: string) {
  return inspect(join(dir, 'sdk.tgz'), releasePin(dir, name));
}

export function sdkCandidate(file: string, baseline: SdkPackage) {
  return inspect(file, baseline.pin, baseline);
}
