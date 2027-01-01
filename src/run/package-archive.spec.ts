/** ABOUTME: Every reason a changed package can't be compared is found at once, and archives npm wouldn't make are refused. */
import { execFileSync } from 'node:child_process';
import { readFileSync, symlinkSync } from 'node:fs';

import { expect, it } from 'vitest';

import { tempDirFixture } from '../cli/test-utils/cli-harness';
import {
  PackageArchiveError,
  packageProblems,
  readPackageArchive,
} from './package-archive';

const tmp = tempDirFixture('package-archive-');
const expected = { name: '@example/sdk', version: '1.0.0' };

function pack(
  dir: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
) {
  tmp.write(
    `${dir}/package/package.json`,
    JSON.stringify({ ...expected, ...manifest }),
  );
  for (const [path, text] of Object.entries(files))
    tmp.write(`${dir}/package/${path}`, text);
  return () => {
    execFileSync('tar', [
      '-czf',
      tmp.path(dir, 'sdk.tgz'),
      '-C',
      tmp.path(dir),
      'package',
    ]);
    return readPackageArchive(readFileSync(tmp.path(dir, 'sdk.tgz')));
  };
}

const settings = {
  dependencies: { zod: '4.0.0', ms: '2.1.3' },
  bin: { sdk: 'cli.js' },
  engines: { node: '>=20' },
};
const code = { 'cli.js': '#!/usr/bin/env node', 'README.md': '# SDK' };

it('lists every reason at once', async () => {
  const published = await pack('published', settings, code)();
  const changed = await pack(
    'changed',
    {
      name: 'other',
      version: '1.1.0',
      scripts: { prepare: 'tsc', postinstall: 'node x' },
      bundledDependencies: ['ms'],
      dependencies: { zod: '4.1.0' },
      peerDependencies: { react: '19' },
      bin: { sdk: 'cli.js', other: 'cli.js' },
      engines: { node: '>=22' },
      os: ['linux'],
    },
    {
      ...code,
      'readme.md': '',
      'npm-shrinkwrap.json': '{}',
      'native/binding.gyp': '{}',
      'native/addon.node': '',
      'lib/node_modules/ms/index.js': '',
      'bin/new': '#!/bin/sh',
    },
  )();
  expect(packageProblems(changed, { ...expected, published })).toStrictEqual([
    { kind: 'name', found: 'other' },
    { kind: 'version', found: '1.1.0' },
    { kind: 'install_script', scripts: ['postinstall'] },
    { kind: 'compiles', files: ['native/binding.gyp'] },
    { kind: 'compiled_code', files: ['native/addon.node'] },
    { kind: 'bundled' },
    { kind: 'shrinkwrap' },
    { kind: 'case_twins', files: expect.arrayContaining(['README.md']) },
    {
      kind: 'dependencies',
      added: ['react'],
      removed: ['ms'],
      changed: ['zod'],
    },
    { kind: 'changed_commands' },
    { kind: 'new_commands', files: ['bin/new'] },
    { kind: 'platforms', fields: ['os', 'engines'] },
  ]);
  // Its own problems, without a package to compare it with.
  expect(
    packageProblems(changed, expected).map(({ kind }) => kind),
  ).not.toContain('dependencies');
});

it('finds nothing in a package whose messages, prepare script and empty lists changed', async () => {
  const published = await pack(
    'published',
    {
      ...settings,
      bundledDependencies: false,
      scripts: { prepare: 'tsc' },
    },
    code,
  )();
  const changed = await pack(
    'changed',
    {
      ...settings,
      peerDependencies: {},
      bundleDependencies: [],
      bundledDependencies: false,
      scripts: null,
    },
    { ...code, 'README.md': '# New', 'dist/new.js': 'export {}' },
  )();
  expect(packageProblems(changed, { ...expected, published })).toEqual([]);
});

it.each([{ bundledDependencies: ['ms'] }, { bundleDependencies: true }])(
  'refuses a package that says it carries its dependencies: %o',
  async (manifest) => {
    const changed = await pack('changed', manifest)();
    expect(packageProblems(changed, expected)).toEqual([{ kind: 'bundled' }]);
  },
);

it.each([
  ['bin', './bin/', {}, ['bin/new.js', 'bin/lib/new.js']],
  ['./bin', '.\\bin', {}, ['bin/new.js', 'bin/lib/new.js']],
  ['bin/lib', 'bin:lib', {}, ['bin/lib/new.js']],
  ['.', '.', {}, ['bin/new.js', 'bin/lib/new.js', 'NEW.md']],
  ['.', '.', { bin: 'dist/cli.js' }, []],
  ['.', '.', { bin: {} }, []],
])(
  'counts the files npm makes commands of when directories.bin goes from %s to %s, with %o',
  async (was, bin, manifest, files) => {
    const published = await pack('published', {
      ...manifest,
      directories: { bin: was },
    })();
    const changed = await pack(
      'changed',
      { ...manifest, directories: { bin } },
      { 'bin/new.js': '', 'bin/lib/new.js': '', 'bin/.new': '', 'NEW.md': '' },
    )();
    expect(packageProblems(changed, { ...expected, published })).toEqual(
      files.length
        ? [{ kind: 'new_commands', files: expect.arrayContaining(files) }]
        : [],
    );
  },
);

it('refuses links and manifests it cannot read, and says when an archive is too large', async () => {
  const linked = pack('linked', {});
  symlinkSync('/etc/passwd', tmp.path('linked/package/link'));
  const broken = pack('broken', {}, { 'package.json': '[]' });
  const large = pack('large', {}, { 'data.txt': 'a'.repeat(50_000_001) });
  for (const [read, reason] of [
    [linked, 'unsafe'],
    [broken, 'unsafe'],
    [large, 'too_large'],
  ] as const)
    await expect(read()).rejects.toEqual(new PackageArchiveError(reason));
  await expect(
    readPackageArchive(Buffer.from('not an archive')),
  ).rejects.toMatchObject({ reason: 'unsafe' });
});
