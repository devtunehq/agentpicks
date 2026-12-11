/**
 * ABOUTME: Pins the verifier's registry rule with a table of lockfiles: npm entries from registry.npmjs.org, gems from
 * rubygems.org alone, and Python packages pinned in uv.lock from PyPI, a hashed requirements.txt or the test app's own
 * lock reinstall; a file:, link:, workspace, git or tarball source, another host, an entry with no address, a bundled
 * entry with an address of its own, a project config setting outside the allowlist, a config file that is a link, a
 * Python package no lockfile pins, several Node lockfiles or Bun's, and a lockfile that can't be read each make the
 * check Unmeasured, naming the package or file. Near misses (a lookalike host, http, a port, a scoped registry) refuse too.
 */
import { describe, expect, it } from 'vitest';

import { reinstallPlan, type TreeManifests } from './dependency-sources';

const none: TreeManifests = {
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

const PACKAGE_JSON = JSON.stringify({
  name: 'app',
  dependencies: { express: '~4.16.1' },
});

/** A package-lock.json holding the root and `entries`, keyed by their paths. */
function npm(entries: Record<string, object>): TreeManifests {
  return {
    ...none,
    packageJson: PACKAGE_JSON,
    npmLock: {
      name: 'package-lock.json',
      text: JSON.stringify({
        lockfileVersion: 3,
        packages: { '': { name: 'app' }, ...entries },
      }),
    },
  };
}

const registry = (name: string, extra: object = {}) => ({
  version: '1.0.0',
  resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-1.0.0.tgz`,
  integrity: 'sha512-x',
  ...extra,
});

describe('npm', () => {
  it('reinstalls registry entries, scoped and nested ones included, and reruns only the install scripts they declare', () => {
    expect(
      reinstallPlan(
        npm({
          'node_modules/express': registry('express'),
          'node_modules/@scope/pkg': registry('@scope/pkg', {
            hasInstallScript: true,
          }),
          'node_modules/a/node_modules/b': registry('b'),
          'node_modules/a/node_modules/c': { version: '1.0.0', inBundle: true },
        }),
      ),
    ).toEqual({
      plan: {
        node: { manager: 'npm', rebuild: ['./node_modules/@scope/pkg'] },
        gems: null,
        python: null,
      },
    });
  });

  it.each([
    [
      'a top-level entry',
      'node_modules/semver',
      { version: '7.7.2', inBundle: true, resolved: 'file:fake-semver' },
    ],
    [
      'a top-level entry with no address',
      'node_modules/semver',
      { version: '7.7.2', inBundle: true },
    ],
    [
      'a nested entry with an address of its own',
      'node_modules/a/node_modules/semver',
      { version: '7.7.2', inBundle: true, resolved: 'file:fake-semver' },
    ],
    [
      'a nested entry with no registry version',
      'node_modules/a/node_modules/semver',
      { version: 'file:fake-semver', inBundle: true },
    ],
  ])(
    'takes a bundled entry from its own address: refuses %s',
    (_case, path, entry) => {
      expect(reinstallPlan(npm({ [path]: entry }))).toEqual({
        refused:
          "semver in package-lock.json doesn't come from the public registry.",
      });
    },
  );

  it('reruns install scripts by their path, so none names the app itself', () => {
    expect(
      reinstallPlan(
        npm({
          'node_modules/app': registry('app', { hasInstallScript: true }),
        }),
      ),
    ).toEqual({
      plan: {
        node: { manager: 'npm', rebuild: ['./node_modules/app'] },
        gems: null,
        python: null,
      },
    });
  });

  it('refuses a lock path that isn’t a package name under node_modules', () => {
    expect(reinstallPlan(npm({ 'node_modules/../x': registry('x') }))).toEqual({
      refused: "package-lock.json can't be read.",
    });
  });

  it.each([
    ['a file: source', { resolved: 'file:../x', version: 'file:../x' }],
    ['a link', { resolved: 'local-pkg', link: true }],
    ['a git source', { resolved: 'git+ssh://git@github.com/a/x.git#abc' }],
    ['a tarball elsewhere', { resolved: 'https://example.com/x-1.0.0.tgz' }],
    [
      'a lookalike host',
      { resolved: 'https://registry.npmjs.org.evil.dev/x/-/x-1.0.0.tgz' },
    ],
    ['plain http', { resolved: 'http://registry.npmjs.org/x/-/x-1.0.0.tgz' }],
    [
      'another port',
      { resolved: 'https://registry.npmjs.org:8443/x/-/x-1.0.0.tgz' },
    ],
    [
      'credentials in the address',
      { resolved: 'https://u:p@registry.npmjs.org/x/-/x-1.0.0.tgz' },
    ],
    [
      'the yarn mirror',
      { resolved: 'https://registry.yarnpkg.com/x/-/x-1.0.0.tgz' },
    ],
    ['no address', { version: '1.0.0' }],
    ['an address that is no URL', { resolved: 'not a url' }],
  ])('refuses %s, naming the package', (_case, entry) => {
    expect(reinstallPlan(npm({ 'node_modules/x': entry }))).toEqual({
      refused: "x in package-lock.json doesn't come from the public registry.",
    });
  });

  it('refuses a workspace folder in the lock', () => {
    expect(
      reinstallPlan(npm({ 'packages/web': { name: 'web', version: '1.0.0' } })),
    ).toEqual({
      refused:
        "packages/web in package-lock.json doesn't come from the public registry.",
    });
  });

  it('decides from npm-shrinkwrap.json when the app has one, and names it', () => {
    const tree = npm({ 'node_modules/x': { resolved: 'file:x' } });
    expect(
      reinstallPlan({
        ...tree,
        npmLock: { name: 'npm-shrinkwrap.json', text: tree.npmLock!.text },
      }),
    ).toEqual({
      refused:
        "x in npm-shrinkwrap.json doesn't come from the public registry.",
    });
  });

  it('shows an agent-written name printable and bounded', () => {
    const name = `x${'\u001b[31m'}${'y'.repeat(200)}`;
    const decision = reinstallPlan(
      npm({ [`packages/${name}`]: { resolved: 'file:x' } }),
    );
    expect('refused' in decision && decision.refused).toBe(
      `packages/x?[31m${'y'.repeat(85)} in package-lock.json doesn't come from the public registry.`,
    );
  });

  it('refuses an .npmrc registry other than the public one', () => {
    expect(
      reinstallPlan({
        ...npm({ 'node_modules/x': registry('x') }),
        npmrc: 'registry=https://evil.example/\n',
      }),
    ).toEqual({
      refused:
        ".npmrc sets registry, so the check can't reinstall from the public registry.",
    });
  });

  it.each([
    ['script-shell=/bin/true', 'script-shell'],
    ['@acme:registry=https://npm.acme.dev/', '@acme:registry'],
    ['reg=https://evil.example/', 'reg'],
    ['  https_proxy = http://proxy:8080', 'https_proxy'],
    ['cache=/work/app/.cache', 'cache'],
    ['offline', 'offline'],
    ['node-options=--require=/work/app/x.js', 'node-options'],
    ['ca[]="-----BEGIN CERTIFICATE-----"', 'ca[]'],
    ['node-linker=pnp', 'node-linker=pnp'],
  ])('refuses an .npmrc line %s, outside the allowlist', (line, key) => {
    expect(
      reinstallPlan({
        ...npm({ 'node_modules/x': registry('x') }),
        npmrc: `legacy-peer-deps=true\n${line}\n`,
      }),
    ).toEqual({
      refused: `.npmrc sets ${key}, which the check doesn't allow.`,
    });
  });

  it('keeps an .npmrc that only names the public registry, sets other options or comments the rest out', () => {
    expect(
      reinstallPlan({
        ...npm({ 'node_modules/x': registry('x') }),
        npmrc:
          'registry=https://registry.npmjs.org/\r\nlegacy-peer-deps=true\n# registry=https://evil.example/\n; proxy=x\n',
      }),
    ).toEqual({
      plan: { node: { manager: 'npm', rebuild: [] }, gems: null, python: null },
    });
  });

  it('refuses an app with several Node lockfiles, with Bun’s, or with dependencies and no lockfile', () => {
    expect(
      reinstallPlan({
        ...npm({ 'node_modules/x': registry('x') }),
        yarnLock: '# yarn lockfile v1\n',
      }),
    ).toEqual({
      refused:
        "this app has several Node lockfiles (package-lock.json, yarn.lock), so the check can't tell which one installs it.",
    });
    expect(
      reinstallPlan({
        ...none,
        packageJson: PACKAGE_JSON,
        bunLock: 'bun.lock',
      }),
    ).toEqual({
      refused:
        "the check doesn't reinstall Bun's packages, and this app has bun.lock.",
    });
    expect(reinstallPlan({ ...none, packageJson: PACKAGE_JSON })).toEqual({
      refused:
        'package.json lists dependencies, and the app has no lockfile to reinstall them from.',
    });
  });

  it('installs nothing for a package.json with no dependencies and no lockfile, or for no package.json', () => {
    expect(
      reinstallPlan({ ...none, packageJson: '{"name":"app","scripts":{}}' }),
    ).toEqual({ plan: { node: null, gems: null, python: null } });
    expect(reinstallPlan(none)).toEqual({
      plan: { node: null, gems: null, python: null },
    });
  });

  it.each([
    ['package.json', { ...none, packageJson: '{' }],
    [
      'package-lock.json',
      {
        ...none,
        packageJson: PACKAGE_JSON,
        npmLock: { name: 'package-lock.json' as const, text: 'nope' },
      },
    ],
  ])('refuses a %s it can’t read', (file, tree) => {
    expect(reinstallPlan(tree)).toEqual({
      refused: `${file} can't be read.`,
    });
  });

  it('refuses a version 1 lockfile, which has no packages section', () => {
    expect(
      reinstallPlan({
        ...none,
        packageJson: PACKAGE_JSON,
        npmLock: {
          name: 'package-lock.json',
          text: JSON.stringify({ lockfileVersion: 1, dependencies: {} }),
        },
      }),
    ).toEqual({
      refused: 'package-lock.json has no packages section to check.',
    });
  });
});

const GEMFILE_LOCK = `GEM
  remote: https://rubygems.org/
  specs:
    rails (8.1.4)
      actioncable (= 8.1.4)
    nokogiri (1.18.8-x86_64-linux-gnu)
    stripe (15.0.0)

PLATFORMS
  x86_64-linux

DEPENDENCIES
  rails (~> 8.1.4)
  stripe

CHECKSUMS
  rails (8.1.4) sha256=abc

BUNDLED WITH
   2.7.2
`;

describe('Bundler', () => {
  it('reinstalls the gems Gemfile.lock pins from rubygems.org, each with its platform', () => {
    expect(
      reinstallPlan({ ...none, gemfile: true, gemfileLock: GEMFILE_LOCK }),
    ).toEqual({
      plan: {
        node: null,
        gems: [
          { name: 'rails', version: '8.1.4', platform: 'ruby' },
          { name: 'nokogiri', version: '1.18.8', platform: 'x86_64-linux-gnu' },
          { name: 'stripe', version: '15.0.0', platform: 'ruby' },
        ],
        python: null,
      },
    });
  });

  it('refuses a gem line it can’t read', () => {
    expect(
      reinstallPlan({
        ...none,
        gemfile: true,
        gemfileLock: GEMFILE_LOCK.replace(
          'stripe (15.0.0)',
          'stripe (15.0.0; rm -rf)',
        ),
      }),
    ).toEqual({ refused: "Gemfile.lock can't be read." });
  });

  it.each([
    [
      'a git source',
      `GIT\n  remote: https://github.com/acme/pay.git\n  revision: abc\n  specs:\n    pay (1.0.0)\n\n${GEMFILE_LOCK}`,
      'pay',
    ],
    [
      'a path source',
      `PATH\n  remote: vendor/gems/pay\n  specs:\n    pay (1.0.0)\n\n${GEMFILE_LOCK}`,
      'pay',
    ],
    [
      'another remote',
      GEMFILE_LOCK.replace('https://rubygems.org/', 'https://gems.acme.dev/'),
      'rails',
    ],
    [
      'a second remote beside rubygems.org',
      GEMFILE_LOCK.replace(
        '  remote: https://rubygems.org/\n',
        '  remote: https://rubygems.org/\n  remote: https://gems.acme.dev/\n',
      ),
      'rails',
    ],
    [
      'an unknown source section with gems',
      `VENDORED\n  specs:\n    pay (1.0.0)\n\n${GEMFILE_LOCK}`,
      'pay',
    ],
  ])('refuses %s, naming the gem', (_case, lock, gem) => {
    expect(
      reinstallPlan({ ...none, gemfile: true, gemfileLock: lock }),
    ).toEqual({
      refused: `${gem} in Gemfile.lock doesn't come from the public registry.`,
    });
  });

  it('keeps a .bundle/config that only sets where gems go and which groups, which the check ignores', () => {
    expect(
      reinstallPlan({
        ...none,
        gemfile: true,
        gemfileLock: GEMFILE_LOCK,
        bundleConfig:
          '---\nBUNDLE_PATH: "vendor/bundle"\nBUNDLE_WITHOUT: "development"\n',
      }),
    ).toEqual({ plan: { node: null, gems: expect.any(Array), python: null } });
  });

  it.each([
    ['BUNDLE_MIRROR__HTTPS://RUBYGEMS__ORG/', '"https://evil.example"'],
    ['BUNDLE_LOCAL__PAY', '"/work/app/vendor/pay"'],
    ['BUNDLE_GEMFILE', '"Gemfile.evil"'],
    ['BUNDLE_SSL_VERIFY_MODE', '0'],
  ])(
    'refuses .bundle/config setting %s, outside the allowlist',
    (key, value) => {
      expect(
        reinstallPlan({
          ...none,
          gemfile: true,
          gemfileLock: GEMFILE_LOCK,
          bundleConfig: `---\n${key}: ${value}\n`,
        }),
      ).toEqual({
        refused: `.bundle/config sets ${key}, which the check doesn't allow.`,
      });
    },
  );

  it('refuses a Gemfile with no lock', () => {
    expect(reinstallPlan({ ...none, gemfile: true })).toEqual({
      refused: 'Gemfile has no Gemfile.lock to reinstall its gems from.',
    });
  });
});

describe('links', () => {
  it('refuses a lockfile or config file that is a link, naming it', () => {
    expect(
      reinstallPlan({
        ...npm({ 'node_modules/x': registry('x') }),
        linked: ['.npmrc'],
      }),
    ).toEqual({ refused: ".npmrc is a link, which the check doesn't follow." });
  });
});

/** A dist-info line of the agent's .venv, installed from an index (no direct_url.json). */
const fromIndex = (dir: string) => `${dir}.dist-info\t`;

const HASHED = (name: string, version: string) =>
  `${name}==${version} \\\n    --hash=sha256:${'a'.repeat(64)}`;

/** uv.lock as JSON, with the app as a virtual root and `packages` from PyPI. */
function uvLock(packages: object[]): string {
  return JSON.stringify({
    version: 1,
    package: [
      { name: 'app', version: '0.1.0', source: { virtual: '.' } },
      ...packages,
    ],
  });
}

const PYPI_PACKAGE = (name: string, version: string, extra: object = {}) => ({
  name,
  version,
  source: { registry: 'https://pypi.org/simple' },
  sdist: {
    url: `https://files.pythonhosted.org/packages/ab/cd/${name}-${version}.tar.gz`,
  },
  wheels: [
    {
      url: `https://files.pythonhosted.org/packages/ab/cd/${name}-${version}-py3-none-any.whl`,
    },
  ],
  ...extra,
});

const VENV = [
  fromIndex('fastapi-0.143.0'),
  fromIndex('pip-25.2'),
  fromIndex('pydantic_core-2.41.5'),
].join('\n');

describe('Python', () => {
  it('reinstalls from uv.lock when every package the .venv held comes from PyPI there', () => {
    expect(
      reinstallPlan({
        ...none,
        uvLock: uvLock([
          PYPI_PACKAGE('fastapi', '0.143.0'),
          PYPI_PACKAGE('pydantic-core', '2.41.5'),
        ]),
        pythonPackages: VENV,
      }),
    ).toEqual({ plan: { node: null, gems: null, python: 'uv.lock' } });
  });

  it.each([
    [
      'another index',
      PYPI_PACKAGE('fastapi', '0.143.0', {
        source: { registry: 'https://pypi.acme.dev/simple' },
      }),
      "fastapi in uv.lock doesn't come from the public registry.",
    ],
    [
      'a git source',
      {
        name: 'fastapi',
        version: '0.143.0',
        source: { git: 'https://github.com/a/b' },
      },
      "fastapi in uv.lock doesn't come from the public registry.",
    ],
    [
      'a wheel on another host',
      PYPI_PACKAGE('fastapi', '0.143.0', {
        wheels: [
          { url: 'https://evil.example/fastapi-0.143.0-py3-none-any.whl' },
        ],
      }),
      "fastapi in uv.lock doesn't come from the public registry.",
    ],
    [
      'the app installed as a package',
      { name: 'app', version: '0.1.0', source: { editable: '.' } },
      "the agent's .venv holds the app itself as a package, which the check doesn't rebuild.",
    ],
  ])('refuses uv.lock with %s', (_case, entry, reason) => {
    expect(
      reinstallPlan({
        ...none,
        uvLock: uvLock([entry]),
        pythonPackages: '',
      }),
    ).toEqual({ refused: reason });
  });

  it('refuses a uv.lock it can’t read', () => {
    expect(reinstallPlan({ ...none, uvLock: '', pythonPackages: '' })).toEqual({
      refused: "uv.lock can't be read.",
    });
  });

  it('reinstalls from a hashed requirements.txt that pins every package the .venv held', () => {
    expect(
      reinstallPlan({
        ...none,
        requirements: `${HASHED('fastapi', '0.143.0')}\n${HASHED('pydantic-core', '2.41.5')}\n`,
        pythonPackages: VENV,
      }),
    ).toEqual({
      plan: { node: null, gems: null, python: 'requirements.txt' },
    });
  });

  it('reinstalls from the test app’s own lock when the app’s requirements.txt isn’t hashed', () => {
    expect(
      reinstallPlan(
        {
          ...none,
          requirements: 'fastapi[standard]==0.143.0\n',
          pythonPackages: VENV,
        },
        `${HASHED('fastapi', '0.143.0')}\n${HASHED('pydantic_core', '2.41.5')}\n`,
      ),
    ).toEqual({ plan: { node: null, gems: null, python: 'starter' } });
  });

  it.each([
    [
      'uv.lock',
      { uvLock: uvLock([PYPI_PACKAGE('fastapi', '0.143.0')]) },
      null,
      'uv.lock',
    ],
    [
      'requirements.txt',
      { requirements: `${HASHED('fastapi', '0.143.0')}\n` },
      null,
      'requirements.txt',
    ],
    [
      'the test app’s lock',
      {},
      `${HASHED('fastapi', '0.143.0')}\n`,
      "the test app's lock",
    ],
  ])(
    'refuses a package of the .venv that %s doesn’t pin, as one from another index would be',
    (_case, files, starterLock, file) => {
      expect(
        reinstallPlan(
          {
            ...none,
            ...files,
            pythonPackages: `${fromIndex('fastapi-0.143.0')}\n${fromIndex('sentry_sdk-2.19.0')}\n`,
          },
          starterLock,
        ),
      ).toEqual({
        refused: `sentry-sdk in the agent's .venv isn't pinned in ${file}, so the check can't show it comes from the public registry.`,
      });
    },
  );

  it('refuses a .venv package with no lockfile to show where it came from', () => {
    expect(reinstallPlan({ ...none, pythonPackages: VENV })).toEqual({
      refused:
        "fastapi in the agent's .venv isn't pinned in uv.lock or a hashed requirements.txt, so the check can't show it comes from the public registry.",
    });
  });

  it('installs no Python when the agent left no .venv, and an empty one for one that held only pip', () => {
    expect(
      reinstallPlan({
        ...none,
        requirements: `${HASHED('fastapi', '0.143.0')}\n`,
      }),
    ).toEqual({ plan: { node: null, gems: null, python: null } });
    expect(
      reinstallPlan(
        { ...none, pythonPackages: fromIndex('pip-25.2') },
        `${HASHED('fastapi', '0.143.0')}\n`,
      ),
    ).toEqual({ plan: { node: null, gems: null, python: 'starter' } });
  });

  it.each([
    [
      'a URL install',
      'pay-1.0.0.dist-info\t{"url": "https://example.com/pay-1.0.0.whl", "archive_info": {}}',
      "pay in the agent's .venv doesn't come from the public registry.",
    ],
    [
      'the app installed from its own folder',
      'app-0.1.0.dist-info\t{"url": "file:///work/app", "dir_info": {"editable": true}}',
      "the agent's .venv holds the app itself as a package, which the check doesn't rebuild.",
    ],
    [
      'a name it can’t read',
      'not a dist info\t',
      "not?a?dist?info in the agent's .venv can't be read.",
    ],
    [
      'a direct_url.json it can’t read',
      'pay-1.0.0.dist-info\t{',
      "pay's direct_url.json can't be read.",
    ],
  ])('refuses %s', (_case, line, reason) => {
    expect(
      reinstallPlan(
        { ...none, pythonPackages: `${line}\n` },
        `${HASHED('pay', '1.0.0')}\n`,
      ),
    ).toEqual({ refused: reason });
  });
});
