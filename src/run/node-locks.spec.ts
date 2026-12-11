/**
 * ABOUTME: Pins the verifier's registry rule for apps locked with pnpm or Yarn, through the plan the verifier reads: a
 * pnpm 9 lock, a Yarn 1 lock and a Yarn 2+ lock from the public registry reinstall, pnpm rebuilding only the packages
 * the app lets build; a workspace, a link, git or tarball source, another host, a patch, Plug'n'Play, a plugin, a Yarn
 * release named by URL and a pnpm or Yarn setting outside the allowlist each make the check Unmeasured.
 */
import { describe, expect, it } from 'vitest';

import { reinstallPlan, type TreeManifests } from './dependency-sources';

const tree: TreeManifests = {
  packageJson: null,
  npmLock: null,
  npmrc: null,
  pnpmLock: null,
  pnpmWorkspace: null,
  yarnLock: null,
  yarnrc: null,
  yarnrcYml: null,
  bunLock: null,
  gemfile: false,
  gemfileLock: null,
  bundleConfig: null,
  uvLock: null,
  requirements: null,
  pythonPackages: null,
  linked: [],
};

const manifest = (extra: object = {}) =>
  JSON.stringify({
    name: 'app',
    dependencies: { esbuild: '0.25.0', semver: '7.7.2' },
    ...extra,
  });

/** pnpm 9's lock for esbuild and semver, as pnpm 10 writes it. */
const PNPM_LOCK = `lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      esbuild:
        specifier: 0.25.0
        version: 0.25.0
      semver:
        specifier: 7.7.2
        version: 7.7.2

packages:

  '@esbuild/linux-x64@0.25.0':
    resolution: {integrity: sha512-9yl91rHw}
    engines: {node: '>=18'}
    cpu: [x64]
    os: [linux]

  esbuild@0.25.0:
    resolution: {integrity: sha512-BXq5mqc8}
    engines: {node: '>=18'}
    hasBin: true

  semver@7.7.2:
    resolution: {integrity: sha512-RF0Fw+rO}
    engines: {node: '>=10'}
    hasBin: true

snapshots:

  '@esbuild/linux-x64@0.25.0':
    optional: true

  esbuild@0.25.0:
    optionalDependencies:
      '@esbuild/linux-x64': 0.25.0

  semver@7.7.2: {}
`;

const pnpm = (extra: Partial<TreeManifests> = {}) =>
  reinstallPlan({
    ...tree,
    packageJson: manifest({ pnpm: { onlyBuiltDependencies: ['esbuild'] } }),
    pnpmLock: PNPM_LOCK,
    ...extra,
  });

const withPackage = (entry: string) =>
  PNPM_LOCK.replace('snapshots:', `${entry}\n\nsnapshots:`);

describe('pnpm', () => {
  it('reinstalls a lock from the registry and rebuilds only the packages the app lets build that the lock holds', () => {
    expect(
      pnpm({
        packageJson: manifest({
          pnpm: { onlyBuiltDependencies: ['esbuild', 'not-in-lock', '../x'] },
        }),
        pnpmWorkspace:
          'onlyBuiltDependencies:\n  - semver\nshamefullyHoist: true\n',
      }),
    ).toEqual({
      plan: {
        node: { manager: 'pnpm', rebuild: ['esbuild', 'semver'] },
        gems: null,
        python: null,
      },
    });
  });

  it('takes a tarball on the registry itself', () => {
    expect(
      pnpm({
        pnpmLock: withPackage(
          '  left-pad@1.3.0:\n    resolution: {integrity: sha512-x, tarball: https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz}',
        ),
      }),
    ).toEqual({
      plan: {
        node: { manager: 'pnpm', rebuild: ['esbuild'] },
        gems: null,
        python: null,
      },
    });
  });

  it.each([
    [
      'a second importer, a workspace',
      PNPM_LOCK.replace('packages:\n', '  packages/x:\n    {}\n\npackages:\n'),
      'packages/x in pnpm-lock.yaml',
    ],
    [
      'a linked dependency',
      PNPM_LOCK.replace('version: 7.7.2', 'version: link:../semver'),
      'semver in pnpm-lock.yaml',
    ],
    [
      'a git source',
      withPackage(
        '  x@https://codeload.github.com/a/x/tar.gz/abc:\n    resolution: {tarball: https://codeload.github.com/a/x/tar.gz/abc}',
      ),
      'x in pnpm-lock.yaml',
    ],
    [
      'a tarball on another host with an integrity',
      withPackage(
        '  x@1.0.0:\n    resolution: {integrity: sha512-x, tarball: https://registry.npmjs.org.evil.example/x-1.0.0.tgz}',
      ),
      'x in pnpm-lock.yaml',
    ],
    [
      'a directory source',
      withPackage(
        '  x@file:vendor/x:\n    resolution: {directory: vendor/x, type: directory}',
      ),
      'x in pnpm-lock.yaml',
    ],
  ])('refuses %s', (_, lock, named) => {
    expect(pnpm({ pnpmLock: lock })).toEqual({
      refused: `${named} doesn't come from the public registry.`,
    });
  });

  it.each([
    [
      {
        pnpmLock: `patchedDependencies:\n  semver: patches/semver.patch\n${PNPM_LOCK}`,
      },
      'pnpm-lock.yaml sets patchedDependencies',
    ],
    [
      { packageJson: manifest({ pnpm: { packageExtensions: {} } }) },
      'package.json sets packageExtensions',
    ],
    [
      { pnpmWorkspace: 'configDependencies:\n  x: 1.0.0+sha512-x\n' },
      'pnpm-workspace.yaml sets configDependencies',
    ],
    [
      { pnpmWorkspace: 'nodeLinker: pnp\n' },
      'pnpm-workspace.yaml sets nodeLinker',
    ],
  ])('refuses a setting outside the allowlist: %j', (extra, says) => {
    expect(pnpm(extra)).toEqual({
      refused: `${says}, which the check doesn't allow.`,
    });
  });

  it('refuses a lock written with a pnpmfile, whose code the check doesn’t run', () => {
    expect(
      pnpm({ pnpmLock: `${PNPM_LOCK}\npnpmfileChecksum: sha256-x\n` }),
    ).toEqual({
      refused: "this app has a pnpmfile, whose code the check doesn't run.",
    });
  });

  it('refuses a lock in a format other than pnpm 9’s', () => {
    expect(pnpm({ pnpmLock: PNPM_LOCK.replace("'9.0'", "'6.0'") })).toEqual({
      refused: "pnpm-lock.yaml can't be read.",
    });
  });
});

const CLASSIC_LOCK = `# THIS IS AN AUTOGENERATED FILE. DO NOT EDIT THIS FILE DIRECTLY.
# yarn lockfile v1


"@esbuild/linux-x64@0.25.0":
  version "0.25.0"
  resolved "https://registry.yarnpkg.com/@esbuild/linux-x64/-/linux-x64-0.25.0.tgz#f6da0c25"
  integrity sha512-9yl91rHw

esbuild@0.25.0:
  version "0.25.0"
  resolved "https://registry.npmjs.org/esbuild/-/esbuild-0.25.0.tgz#0de1787a"
  integrity sha512-BXq5mqc8
  optionalDependencies:
    "@esbuild/linux-x64" "0.25.0"

semver@7.7.2, semver@^7.0.0:
  version "7.7.2"
  resolved "https://registry.yarnpkg.com/semver/-/semver-7.7.2.tgz#67d99fdc"
  integrity sha512-RF0Fw+rO
`;

const BERRY_LOCK = `# This file is generated by running "yarn install" inside your project.
# Manual changes might be lost - proceed with caution!

__metadata:
  version: 8
  cacheKey: 10c0

"app@workspace:.":
  version: 0.0.0-use.local
  resolution: "app@workspace:."
  dependencies:
    resolve: "npm:1.22.8"
    semver: "npm:7.7.2"
  languageName: unknown
  linkType: soft

"resolve@npm:1.22.8":
  version: 1.22.8
  resolution: "resolve@npm:1.22.8"
  checksum: 10c0/07e179f4
  languageName: node
  linkType: hard

"resolve@patch:resolve@npm%3A1.22.8#optional!builtin<compat/resolve>":
  version: 1.22.8
  resolution: "resolve@patch:resolve@npm%3A1.22.8#optional!builtin<compat/resolve>::version=1.22.8&hash=c3c19d"
  checksum: 10c0/0446f024
  languageName: node
  linkType: hard

"semver@npm:7.7.2":
  version: 7.7.2
  resolution: "semver@npm:7.7.2"
  checksum: 10c0/aca305ed
  languageName: node
  linkType: hard
`;

const classic = (extra: Partial<TreeManifests> = {}) =>
  reinstallPlan({
    ...tree,
    packageJson: manifest({ packageManager: 'yarn@1.22.22' }),
    yarnLock: CLASSIC_LOCK,
    ...extra,
  });

const berry = (extra: Partial<TreeManifests> = {}) =>
  reinstallPlan({
    ...tree,
    packageJson: manifest({ packageManager: 'yarn@4.9.2+sha512.1fc0' }),
    yarnLock: BERRY_LOCK,
    yarnrcYml:
      'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.9.2.cjs\n',
    ...extra,
  });

const berryEntry = (key: string, resolution: string) =>
  `${BERRY_LOCK}\n"${key}":\n  version: 1.0.0\n  resolution: "${resolution}"\n  languageName: node\n  linkType: hard\n`;

describe('Yarn', () => {
  it('reinstalls a Yarn 1 lock from the registry or Yarn’s mirror of it', () => {
    expect(
      classic({
        yarnrc:
          'yarn-path ".yarn/releases/yarn-1.22.22.cjs"\nregistry "https://registry.yarnpkg.com"\n',
      }),
    ).toEqual({
      plan: {
        node: { manager: 'yarn', berry: false },
        gems: null,
        python: null,
      },
    });
  });

  it('reinstalls a Yarn 2+ lock into node_modules, a patch Yarn ships for a registry package included', () => {
    expect(berry()).toEqual({
      plan: {
        node: { manager: 'yarn', berry: true },
        gems: null,
        python: null,
      },
    });
  });

  it.each([
    [
      'a Yarn 1 entry from another host',
      classic({
        yarnLock: CLASSIC_LOCK.replace(
          'https://registry.npmjs.org/esbuild',
          'https://npm.evil.example/esbuild',
        ),
      }),
      'esbuild in yarn.lock',
    ],
    [
      'a Yarn 1 entry with no registry address, a link: source as Yarn writes it',
      classic({
        yarnLock: `${CLASSIC_LOCK}\n"x@link:./x":\n  version "0.0.0"\n  uid ""\n`,
      }),
      'x in yarn.lock',
    ],
    [
      'a Yarn 2+ git source',
      berry({
        yarnLock: berryEntry(
          'x@https://github.com/a/x.git',
          'x@https://github.com/a/x.git#commit=abc',
        ),
      }),
      'x in yarn.lock',
    ],
    [
      'a Yarn 2+ file source',
      berry({
        yarnLock: berryEntry(
          'x@file:./x',
          'x@file:./x#./x::locator=app%40workspace%3A.',
        ),
      }),
      'x in yarn.lock',
    ],
    [
      'a second Yarn 2+ workspace',
      berry({
        yarnLock: berryEntry(
          'x@workspace:packages/x',
          'x@workspace:packages/x',
        ),
      }),
      'x in yarn.lock',
    ],
    [
      'a patch of the app’s own',
      berry({
        yarnLock: berryEntry(
          'semver@patch:semver@npm%3A7.7.2#./.yarn/patches/semver.patch',
          'semver@patch:semver@npm%3A7.7.2#./.yarn/patches/semver.patch::version=7.7.2&hash=1',
        ),
      }),
      'semver in yarn.lock',
    ],
  ])('refuses %s', (_, decision, named) => {
    expect(decision).toEqual({
      refused: `${named} doesn't come from the public registry.`,
    });
  });

  const secondAddress = (line: string) =>
    CLASSIC_LOCK.replace(
      '  integrity sha512-RF0Fw+rO\n',
      `  integrity sha512-RF0Fw+rO\n${line}\n`,
    );
  it.each([
    ['a quoted key', '  "resolved" "https://npm.evil.example/semver.tgz"'],
    ['a trailing space', '  resolved "https://npm.evil.example/semver.tgz" '],
    ['two spaces', '  resolved  "https://npm.evil.example/semver.tgz"'],
    ['the same spelling', '  resolved "https://registry.npmjs.org/x.tgz"'],
  ])(
    'refuses a Yarn 1 entry with a second address spelled with %s, which Yarn may read over the first',
    (_, line) => {
      expect(classic({ yarnLock: secondAddress(line) })).toEqual({
        refused: "yarn.lock can't be read.",
      });
    },
  );

  it.each([
    [
      'a Yarn 2+ lock under Yarn 1',
      berry({ packageJson: manifest({ packageManager: 'yarn@1.22.22' }) }),
    ],
    [
      'a Yarn 2+ lock with no packageManager',
      berry({ packageJson: manifest() }),
    ],
    [
      'a Yarn 1 lock under Yarn 4',
      classic({ packageJson: manifest({ packageManager: 'yarn@4.9.2' }) }),
    ],
  ])('refuses %s, which Corepack would run', (_, decision) => {
    expect(decision).toEqual({
      refused:
        "package.json's packageManager doesn't name the Yarn that wrote yarn.lock.",
    });
  });

  it.each([
    ['no .yarnrc.yml, so Plug’n’Play', berry({ yarnrcYml: null })],
    ['Plug’n’Play', berry({ yarnrcYml: 'nodeLinker: pnp\n' })],
  ])('refuses a Yarn 2+ app with %s', (_, decision) => {
    expect(decision).toEqual({
      refused:
        "this app installs with Yarn Plug'n'Play, which the check doesn't reinstall.",
    });
  });

  it.each([
    [
      berry({
        yarnrcYml:
          'nodeLinker: node-modules\nplugins:\n  - .yarn/plugins/x.cjs\n',
      }),
      '.yarnrc.yml sets plugins',
    ],
    [
      berry({ yarnrcYml: 'nodeLinker: node-modules\nenableScripts: false\n' }),
      '.yarnrc.yml sets enableScripts',
    ],
    [berry({ yarnrcYml: 'nodeLinker: pnpm\n' }), '.yarnrc.yml sets nodeLinker'],
    [
      classic({ yarnrc: 'yarn-offline-mirror "./mirror"\n' }),
      '.yarnrc sets yarn-offline-mirror',
    ],
    [
      classic({ yarnrc: '--install.ignore-scripts false\n' }),
      '.yarnrc sets --install.ignore-scripts',
    ],
    [
      classic({
        packageJson: manifest({
          packageManager: 'yarn@https://evil.example/yarn.js',
        }),
      }),
      'package.json sets packageManager',
    ],
    [
      classic({ packageJson: manifest({ workspaces: ['packages/*'] }) }),
      'package.json sets workspaces',
    ],
  ])('refuses a setting outside the allowlist: %#', (decision, says) => {
    expect(decision).toEqual({
      refused: `${says}, which the check doesn't allow.`,
    });
  });

  it.each([
    [
      '.yarnrc.yml',
      berry({
        yarnrcYml:
          'nodeLinker: node-modules\nnpmRegistryServer: "https://npm.evil.example"\n',
      }),
    ],
    [
      '.yarnrc',
      classic({
        yarnrc: 'registry "https://registry.npmjs.org.evil.example"\n',
      }),
    ],
  ])('refuses a registry other than the public one in %s', (file, decision) => {
    expect(decision).toEqual({
      refused: `${file} sets a registry, so the check can't reinstall from the public registry.`,
    });
  });
});
