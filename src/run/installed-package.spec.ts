/** ABOUTME: Checks which copy of a package an app's lockfile says it uses, for each package manager. */
import { describe, expect, it } from 'vitest';

import {
  type LockedFolder,
  installedPackage,
  type PackageLock,
} from './installed-package';

const name = '@acme/sdk';
const given = `sha512-${'a'.repeat(86)}==`;
const published = `sha512-${'b'.repeat(86)}==`;
const expected = { package: name, version: '1.4.0', integrity: given };
type Copy = [version: string, integrity: string];

/** The app's own copy and one another package brought, as each manager writes them. */
const LOCKS: Record<
  string,
  [PackageLock, (own: Copy, brought?: Copy) => string]
> = {
  npm: [
    'package-lock.json',
    ([version, integrity], brought) =>
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { [name]: '^1.0.0' } },
          [`node_modules/${name}`]: { version, integrity },
          ...(brought && {
            [`node_modules/other/node_modules/${name}`]: {
              version: brought[0],
              integrity: brought[1],
            },
          }),
        },
      }),
  ],
  pnpm: [
    'pnpm-lock.yaml',
    ([version, integrity], brought) => `lockfileVersion: '9.0'

importers:

  .:
    dependencies:
      '${name}':
        specifier: ^1.0.0
        version: ${version}(react@19.0.0)

packages:

  '${name}@${version}':
    resolution: {integrity: ${integrity}}
${brought ? `\n  '${name}@${brought[0]}':\n    resolution: {integrity: ${brought[1]}}\n` : ''}`,
  ],
  'classic Yarn': [
    'yarn.lock',
    ([version, integrity], brought) => `# yarn lockfile v1


"${name}@^1.0.0", "${name}@^1.2.0":
  version "${version}"
  resolved "https://registry.yarnpkg.com/${name}/-/sdk-${version}.tgz#0"
  integrity ${integrity}
  dependencies:
    zod "^4.0.0"
${brought ? `\n"${name}@~${brought[0]}":\n  version "${brought[0]}"\n  integrity ${brought[1]}\n` : ''}`,
  ],
  Bun: [
    'bun.lock',
    ([version, integrity], brought) => `{
  "lockfileVersion": 1,
  "workspaces": { "": { "dependencies": { "${name}": "^1.0.0", }, }, },
  "packages": {
    "${name}": ["${name}@${version}", "", { "dependencies": { "zod": "^4.0.0" } }, "${integrity}"],
${brought ? `    "other/${name}": ["${name}@${brought[0]}", "", {}, "${brought[1]}"],` : ''}
  },
}`,
  ],
};

const app = (
  locks: LockedFolder['locks'],
  field = 'dependencies',
  range = '^1.0.0',
) => ({
  manifest: JSON.stringify({ [field]: { [name]: range } }),
  locks,
});

describe.each(Object.entries(LOCKS))(
  'an app locked with %s',
  (_, [file, lock]) => {
    const of = (...copies: [Copy, Copy?]) =>
      installedPackage(
        [app([{ name: file, text: lock(...copies) }])],
        expected,
      );

    it('uses the copy it was given, whatever older one another package brought', () => {
      expect(of(['1.4.0', given])).toBe('uses');
      expect(of(['1.4.0', given], ['1.3.0', published])).toBe('uses');
    });

    it('does not use it when only another package does', () => {
      expect(of(['1.3.0', published], ['1.4.0', given])).toBe('other');
    });

    it('does not use it once its package.json asks for another version', () => {
      const text = lock(['1.4.0', given]);
      expect(
        installedPackage(
          [app([{ name: file, text }], 'dependencies', '1.3.0')],
          expected,
        ),
      ).toBe('other');
    });

    it('holds the wrong bytes when any copy of the version has another digest', () => {
      expect(of(['1.4.0', published])).toBe('wrong');
      expect(of(['1.3.0', published], ['1.4.0', published])).toBe('wrong');
    });

    it("does not call a digest of another kind wrong, and reads the package's own beside one", () => {
      const sha1 = `sha1-${'c'.repeat(27)}=`;
      expect(of(['1.4.0', sha1])).toBe('other');
      expect(of(['1.4.0', `${sha1} ${given}`])).toBe('uses');
      expect(of(['1.4.0', `${given}?foo`])).toBe('uses');
      expect(of(['1.4.0', `${sha1} ${published}`])).toBe('wrong');
      expect(of(['1.4.0', `${given} ${published}`])).toBe('other');
    });
  },
);

it('does not guess which copy an app uses', () => {
  const npm = { name: LOCKS.npm![0], text: LOCKS.npm![1](['1.4.0', given]) };
  const pnpm = { name: LOCKS.pnpm![0], text: LOCKS.pnpm![1](['1.4.0', given]) };
  for (const folders of [
    [],
    [app([npm, pnpm])],
    [app([{ ...npm, text: '{' }])],
    // Cut off before its last braces.
    [
      app([
        {
          name: 'bun.lock',
          text: LOCKS.Bun![1](['1.4.0', given]).slice(0, -6),
        },
      ]),
    ],
    // Another package under its name, at the same version.
    [
      app(
        [
          {
            ...npm,
            text: JSON.stringify({
              packages: {
                '': { dependencies: { [name]: 'npm:other@^1.0.0' } },
                [`node_modules/${name}`]: {
                  name: 'other',
                  version: '1.4.0',
                  integrity: published,
                },
              },
            }),
          },
        ],
        'dependencies',
        'npm:other@^1.0.0',
      ),
    ],
    [
      app(
        [
          {
            name: 'yarn.lock',
            text: `"${name}@npm:other@^1.0.0":\n  version "1.4.0"\n  integrity ${published}\n`,
          },
        ],
        'dependencies',
        'npm:other@^1.0.0',
      ),
    ],
    [{ manifest: '{}', locks: [npm] }],
    [{ manifest: null, locks: [npm] }],
    // Yarn 2 and later, whose lockfile holds a checksum of its own.
    [
      app([
        {
          name: 'yarn.lock',
          text: `__metadata:\n  version: 8\n\n"${name}@npm:^1.0.0":\n  version: 1.4.0\n  resolution: "${name}@npm:1.4.0"\n  checksum: 10c0/ff\n`,
        },
      ]),
    ],
    // One of its two folders uses another version.
    [app([npm]), app([{ ...npm, text: LOCKS.npm![1](['1.3.0', published]) }])],
  ])
    expect(installedPackage(folders, expected)).toBe('other');
});

it('finds the app in a folder beside others that hold no such package', () => {
  const npm = { name: LOCKS.npm![0], text: LOCKS.npm![1](['1.4.0', given]) };
  expect(
    installedPackage(
      [
        app([npm], 'devDependencies'),
        { manifest: '{}', locks: [{ name: 'package-lock.json', text: '{}' }] },
      ],
      expected,
    ),
  ).toBe('uses');
});
