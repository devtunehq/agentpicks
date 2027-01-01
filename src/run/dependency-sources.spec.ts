/**
 * ABOUTME: Registry rules for npm, pnpm 9, Yarn 1, Yarn 2+, Bundler, Python lockfiles, and symlinks
 * in `reinstallPlan`: public registry entries pass, while foreign hosts/protocols/disallowed config refuse.
 */
import { describe, expect, it } from 'vitest';

import { reinstallCommand } from '../assets/verifier-scripts';
import { ENVIRONMENTS } from '../catalogue/environments';
import type { CreatedWork } from './created-work';
import {
  createdReinstallPlan,
  reinstallPlan,
  type TreeManifests,
  unhashedRequirement,
} from './dependency-sources';
import { verifierStarterLock } from './verified-check';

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
const npm = (entries: Record<string, object>): TreeManifests => ({
  ...none,
  packageJson: PACKAGE_JSON,
  npmLock: {
    name: 'package-lock.json',
    text: JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { name: 'app' }, ...entries },
    }),
  },
});
const registry = (name: string, extra: object = {}) => ({
  version: '1.0.0',
  resolved: `https://registry.npmjs.org/${name}/-/${name.split('/').pop()}-1.0.0.tgz`,
  integrity: 'sha512-x',
  ...extra,
});
const refused = (msg: string) => ({ refused: msg });
const okPlan = (
  over: {
    node?: unknown;
    gems?: unknown;
    python?: unknown;
    pythonUnlocked?: string[];
    pythonRequirements?: string;
    pythonDeclared?: { name: string; requirement: string }[];
  } = {},
) => ({
  plan: {
    node: null,
    gems: null,
    python: null,
    pythonUnlocked: [],
    pythonRequirements: null,
    pythonDeclared: [],
    ...over,
  },
});

describe('npm, links, Bundler, and Python', () => {
  it('reinstalls public npm packages and refuses foreign/bundled/config/lockfile/symlink risks', () => {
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
    ).toEqual(
      okPlan({
        node: { manager: 'npm', rebuild: ['./node_modules/@scope/pkg'] },
      }),
    );
    expect(
      reinstallPlan({
        ...npm({ 'node_modules/x': registry('x') }),
        npmrc:
          'registry=https://registry.npmjs.org/\r\nlegacy-peer-deps=true\n# registry=https://evil.example/\n',
      }),
    ).toEqual(okPlan({ node: { manager: 'npm', rebuild: [] } }));
    expect(reinstallPlan(none)).toEqual(okPlan());

    for (const [path, entry] of [
      [
        'node_modules/semver',
        { version: '7.7.2', inBundle: true, resolved: 'file:fake' },
      ],
      ['node_modules/semver', { version: '7.7.2', inBundle: true }],
      [
        'node_modules/a/node_modules/semver',
        { version: 'file:fake', inBundle: true },
      ],
    ] as [string, object][])
      expect(reinstallPlan(npm({ [path]: entry }))).toEqual(
        refused(
          "semver in package-lock.json doesn't come from the public registry.",
        ),
      );

    for (const entry of [
      { resolved: 'file:../x', version: 'file:../x' },
      { resolved: 'local-pkg', link: true },
      { resolved: 'git+ssh://git@github.com/a/x.git#abc' },
      { resolved: 'https://example.com/x-1.0.0.tgz' },
      { resolved: 'https://registry.npmjs.org.evil.dev/x/-/x-1.0.0.tgz' },
      { resolved: 'http://registry.npmjs.org/x/-/x-1.0.0.tgz' },
      { resolved: 'https://registry.npmjs.org:8443/x/-/x-1.0.0.tgz' },
      { resolved: 'https://u:p@registry.npmjs.org/x/-/x-1.0.0.tgz' },
      { resolved: 'https://registry.yarnpkg.com/x/-/x-1.0.0.tgz' },
      { version: '1.0.0' },
      { resolved: 'not a url' },
    ])
      expect(reinstallPlan(npm({ 'node_modules/x': entry }))).toEqual(
        refused(
          "x in package-lock.json doesn't come from the public registry.",
        ),
      );

    expect(reinstallPlan(npm({ 'node_modules/../x': registry('x') }))).toEqual(
      refused("package-lock.json can't be read."),
    );
    expect(
      reinstallPlan(npm({ 'packages/web': { name: 'web', version: '1.0.0' } })),
    ).toEqual(
      refused(
        "packages/web in package-lock.json doesn't come from the public registry.",
      ),
    );
    const shrink = npm({ 'node_modules/x': { resolved: 'file:x' } });
    expect(
      reinstallPlan({
        ...shrink,
        npmLock: { name: 'npm-shrinkwrap.json', text: shrink.npmLock!.text },
      }),
    ).toEqual(
      refused(
        "x in npm-shrinkwrap.json doesn't come from the public registry.",
      ),
    );
    const longName = `x\u001b[31m${'y'.repeat(200)}`;
    const bounded = reinstallPlan(
      npm({ [`packages/${longName}`]: { resolved: 'file:x' } }),
    );
    expect('refused' in bounded && bounded.refused).toBe(
      `packages/x?[31m${'y'.repeat(85)} in package-lock.json doesn't come from the public registry.`,
    );

    const baseNpm = npm({ 'node_modules/x': registry('x') });
    expect(
      reinstallPlan({ ...baseNpm, npmrc: 'registry=https://evil.example/\n' }),
    ).toEqual(
      refused(
        ".npmrc sets registry, so the check can't reinstall from the public registry.",
      ),
    );
    const sets = (key: string) =>
      `.npmrc sets ${key}, which the check doesn't allow.`;
    const line2 = ".npmrc line 2 sets a setting the check doesn't allow.";
    for (const [line, reason] of [
      ['script-shell=/bin/true', line2],
      ['@acme:registry=https://npm.acme.dev/', line2],
      ['  https_proxy = http://proxy:8080', line2],
      ['cache=/work/app/.cache', line2],
      ['offline', line2],
      ['node-options=--require=/work/app/x.js', line2],
      ['ca[]="-----BEGIN CERTIFICATE-----"', line2],
      ['node-linker=pnp', sets('node-linker=pnp')],
      ['node-linker=https://ci:npm_s3cr3tT0ken@x/', sets('node-linker')],
    ] as [string, string][])
      expect(
        reinstallPlan({
          ...baseNpm,
          npmrc: `legacy-peer-deps=true\n${line}\n`,
        }),
      ).toEqual(refused(reason));

    expect(
      reinstallPlan({ ...baseNpm, yarnLock: '# yarn lockfile v1\n' }),
    ).toEqual(refused(expect.stringContaining('several Node lockfiles')));
    expect(
      reinstallPlan({
        ...none,
        packageJson: PACKAGE_JSON,
        bunLock: 'bun.lock',
      }),
    ).toEqual(refused(expect.stringContaining("Bun's packages")));
    expect(reinstallPlan({ ...none, packageJson: PACKAGE_JSON })).toEqual(
      refused(expect.stringContaining('no lockfile')),
    );
    expect(reinstallPlan({ ...none, packageJson: '{' })).toEqual(
      refused("package.json can't be read."),
    );
    expect(
      reinstallPlan({
        ...none,
        packageJson: PACKAGE_JSON,
        npmLock: {
          name: 'package-lock.json',
          text: JSON.stringify({ lockfileVersion: 1, dependencies: {} }),
        },
      }),
    ).toEqual(refused('package-lock.json has no packages section to check.'));
    expect(reinstallPlan({ ...baseNpm, linked: ['.npmrc'] })).toEqual(
      refused(".npmrc is a link, which the check doesn't follow."),
    );
  });

  it('names a setting it doesn’t know by its line or file, never by what it says', () => {
    const credential = 'https://user:pa=ss@host/';
    for (const [tree, reason] of [
      [
        {
          ...npm({ 'node_modules/x': registry('x') }),
          npmrc: `legacy-peer-deps=true\n${credential}\n`,
        },
        ".npmrc line 2 sets a setting the check doesn't allow.",
      ],
      [
        {
          ...none,
          gemfile: true,
          gemfileLock: 'GEM\n',
          bundleConfig: `---\n"${credential}": "x"\n`,
        },
        ".bundle/config sets a setting the check doesn't allow.",
      ],
    ] as [TreeManifests, string][]) {
      const refusal = reinstallPlan(tree);
      expect(refusal).toEqual(refused(reason));
      expect(JSON.stringify(refusal)).not.toMatch(/user|pa=ss|host/);
    }
  });

  it('validates Bundler and Python lockfiles, dist-info entries, and config files', () => {
    const GEMFILE_LOCK = `GEM\n  remote: https://rubygems.org/\n  specs:\n    rails (8.1.4)\n      actioncable (= 8.1.4)\n    nokogiri (1.18.8-x86_64-linux-gnu)\n    stripe (15.0.0)\n\nPLATFORMS\n  x86_64-linux\n\nDEPENDENCIES\n  rails (~> 8.1.4)\n  stripe\n\nBUNDLED WITH\n   2.7.2\n`;
    expect(
      reinstallPlan({
        ...none,
        gemfile: true,
        gemfileLock: GEMFILE_LOCK,
        bundleConfig:
          '---\nBUNDLE_PATH: "vendor/bundle"\nBUNDLE_WITHOUT: "development"\n',
      }),
    ).toEqual(
      okPlan({
        gems: [
          { name: 'rails', version: '8.1.4', platform: 'ruby' },
          { name: 'nokogiri', version: '1.18.8', platform: 'x86_64-linux-gnu' },
          { name: 'stripe', version: '15.0.0', platform: 'ruby' },
        ],
      }),
    );
    expect(
      reinstallPlan({
        ...none,
        gemfile: true,
        gemfileLock: GEMFILE_LOCK.replace(
          'stripe (15.0.0)',
          'stripe (15.0.0; rm)',
        ),
      }),
    ).toEqual(refused("Gemfile.lock can't be read."));
    for (const [lock, gem] of [
      [
        `GIT\n  remote: https://github.com/acme/pay.git\n  revision: abc\n  specs:\n    pay (1.0.0)\n\n${GEMFILE_LOCK}`,
        'pay',
      ],
      [
        `PATH\n  remote: vendor/gems/pay\n  specs:\n    pay (1.0.0)\n\n${GEMFILE_LOCK}`,
        'pay',
      ],
      [
        GEMFILE_LOCK.replace('https://rubygems.org/', 'https://gems.acme.dev/'),
        'rails',
      ],
      [`VENDORED\n  specs:\n    pay (1.0.0)\n\n${GEMFILE_LOCK}`, 'pay'],
    ] as const)
      expect(
        reinstallPlan({ ...none, gemfile: true, gemfileLock: lock }),
      ).toEqual(
        refused(
          `${gem} in Gemfile.lock doesn't come from the public registry.`,
        ),
      );
    for (const [k, v] of [
      ['BUNDLE_MIRROR__HTTPS://RUBYGEMS__ORG/', '"https://evil.example"'],
      ['BUNDLE_LOCAL__PAY', '"/work/app/vendor/pay"'],
      ['BUNDLE_GEMFILE', '"Gemfile.evil"'],
      ['BUNDLE_SSL_VERIFY_MODE', '0'],
    ])
      expect(
        reinstallPlan({
          ...none,
          gemfile: true,
          gemfileLock: GEMFILE_LOCK,
          bundleConfig: `---\n${k}: ${v}\n`,
        }),
      ).toEqual(
        refused(".bundle/config sets a setting the check doesn't allow."),
      );
    expect(reinstallPlan({ ...none, gemfile: true })).toEqual(
      refused('Gemfile has no Gemfile.lock to reinstall its gems from.'),
    );

    const fromIndex = (dir: string) => `${dir}.dist-info\t`;
    const hashed = (name: string, version: string) =>
      `${name}==${version} \\\n    --hash=sha256:${'a'.repeat(64)}`;
    const uvLock = (packages: object[]) =>
      JSON.stringify({
        version: 1,
        package: [
          { name: 'app', version: '0.1.0', source: { virtual: '.' } },
          ...packages,
        ],
      });
    const pypiPkg = (name: string, version: string, extra: object = {}) => ({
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
    expect(
      reinstallPlan({
        ...none,
        uvLock: uvLock([
          pypiPkg('fastapi', '0.143.0'),
          pypiPkg('pydantic-core', '2.41.5'),
        ]),
        pythonPackages: VENV,
      }),
    ).toEqual(okPlan({ python: 'uv.lock' }));
    // An agent that removed the test app's .venv and left a lock of its own gets one from that lock.
    expect(
      reinstallPlan({ ...none, uvLock: uvLock([]), pythonPackages: null }, ''),
    ).toEqual(okPlan({ python: 'uv.lock' }));
    // pip gets each requirement rebuilt from its parts, and nothing else of the file.
    const A = `--hash=sha256:${'a'.repeat(64)}`;
    const B = `--hash=sha256:${'b'.repeat(64)}`;
    expect(
      reinstallPlan({
        ...none,
        requirements: `# generated by uv\nfastapi[standard , all]==0.143.0 \\\n    ${A} \\\n    ${B}\npydantic-core==2.41.5 ; python_full_version >= '3.11'   and sys_platform != 'win32' ${A}  # pinned\n`,
        pythonPackages: VENV,
      }),
    ).toEqual(
      okPlan({
        python: 'requirements.txt',
        pythonRequirements: `fastapi[standard,all]==0.143.0 ${A} ${B}\npydantic-core==2.41.5 ; python_full_version >= '3.11' and sys_platform != 'win32' ${A}\n`,
      }),
    );
    expect(
      reinstallPlan(
        {
          ...none,
          requirements: 'fastapi[standard]==0.143.0\n',
          pythonPackages: VENV,
        },
        `${hashed('fastapi', '0.143.0')}\n${hashed('pydantic_core', '2.41.5')}\n`,
      ),
    ).toEqual(okPlan({ python: 'starter' }));
    // An agent that ran `pip install modal` on the FastAPI test app: what the test app's lock doesn't pin, or pins at
    // another version, reinstalls from PyPI at the version the .venv held.
    expect(
      reinstallPlan(
        {
          ...none,
          requirements: 'fastapi[standard]==0.143.0\n',
          pythonPackages: [
            VENV,
            fromIndex('pydantic_core-2.41.4'),
            fromIndex('modal-1.7.1'),
            fromIndex('synchronicity-0.12.7'),
          ].join('\n'),
        },
        `${hashed('fastapi', '0.143.0')}\n${hashed('pydantic_core', '2.41.5')}\n`,
      ),
    ).toEqual(
      okPlan({
        python: 'starter',
        pythonUnlocked: [
          'pydantic-core==2.41.4',
          'modal==1.7.1',
          'synchronicity==0.12.7',
        ],
      }),
    );
    expect(
      reinstallPlan({
        ...none,
        requirements: `${hashed('fastapi', '0.143.0')}\n`,
      }),
    ).toEqual(okPlan());
    // What the app lists installs too, whether the agent left the test app's .venv alone or put
    // another in its place.
    const LOCK = `${hashed('fastapi', '0.143.0')}\n${hashed('pydantic_core', '2.41.5')}\n`;
    const listed = [
      // Already there, and pip has to know not to move it for another.
      { name: 'pydantic-core', requirement: 'pydantic_core==2.41.5' },
      { name: 'fastapi', requirement: 'fastapi[standard]==0.143.0' },
      { name: 'acme', requirement: 'acme>=2' },
    ];
    for (const pythonPackages of [VENV, null])
      expect(reinstallPlan({ ...none, pythonPackages }, LOCK, listed)).toEqual(
        okPlan({ python: 'starter', pythonDeclared: listed }),
      );
    // A list that can't be read may name a package the .venv lacks, whatever else is in it.
    const unread = refused('requirements.txt line 2');
    for (const pythonPackages of [VENV, `${VENV}\n${fromIndex('modal-1.7.1')}`])
      expect(reinstallPlan({ ...none, pythonPackages }, LOCK, unread)).toEqual(
        unread,
      );

    for (const [entry, reason] of [
      [
        pypiPkg('fastapi', '0.143.0', {
          source: { registry: 'https://pypi.acme.dev/simple' },
        }),
        "fastapi in uv.lock doesn't come from the public registry.",
      ],
      [
        {
          name: 'fastapi',
          version: '0.143.0',
          source: { git: 'https://github.com/a/b' },
        },
        "fastapi in uv.lock doesn't come from the public registry.",
      ],
      [
        pypiPkg('fastapi', '0.143.0', {
          wheels: [{ url: 'https://evil.example/fastapi.whl' }],
        }),
        "fastapi in uv.lock doesn't come from the public registry.",
      ],
      [
        { name: 'app', version: '0.1.0', source: { editable: '.' } },
        "the agent's .venv holds the app itself as a package, which the check doesn't rebuild.",
      ],
    ] as [object, string][])
      expect(
        reinstallPlan({ ...none, uvLock: uvLock([entry]), pythonPackages: '' }),
      ).toEqual(refused(reason));

    expect(reinstallPlan({ ...none, uvLock: '', pythonPackages: '' })).toEqual(
      refused("uv.lock can't be read."),
    );
    expect(
      reinstallPlan({
        ...none,
        uvLock: uvLock([pypiPkg('fastapi', '0.143.0')]),
        pythonPackages: `${fromIndex('fastapi-0.143.0')}\n${fromIndex('sentry_sdk-2.19.0')}\n`,
      }),
    ).toEqual(refused(expect.stringContaining("isn't pinned in uv.lock")));
    expect(
      reinstallPlan(
        {
          ...none,
          requirements: `${hashed('fastapi', '0.143.0')}\n`,
          pythonPackages: `${fromIndex('fastapi-0.143.0')}\n${fromIndex('modal-1.7.1')}\n`,
        },
        `${hashed('modal', '1.7.1')}\n`,
      ),
    ).toEqual(
      refused(
        "modal in the agent's .venv isn't pinned in requirements.txt, so the check can't show it comes from the public registry.",
      ),
    );
    expect(reinstallPlan({ ...none, pythonPackages: VENV })).toEqual(
      refused(
        expect.stringContaining(
          "isn't pinned in uv.lock or a hashed requirements.txt",
        ),
      ),
    );
    for (const [line, reason] of [
      [
        'pay-1.0.0.dist-info\t{"url": "https://example.com/pay-1.0.0.whl", "archive_info": {}}',
        "pay in the agent's .venv doesn't come from the public registry.",
      ],
      [
        'pay-1.0.0.dist-info\t{"url": "https://github.com/acme/pay", "vcs_info": {"vcs": "git", "commit_id": "abc"}}',
        "pay in the agent's .venv doesn't come from the public registry.",
      ],
      [
        'pay-1.0.0.dist-info\t{"url": "file:///tmp/pay", "dir_info": {"editable": true}}',
        "pay in the agent's .venv doesn't come from the public registry.",
      ],
      [
        'app-0.1.0.dist-info\t{"url": "file:///work/app", "dir_info": {"editable": true}}',
        "the agent's .venv holds the app itself as a package, which the check doesn't rebuild.",
      ],
      [
        'not a dist info\t',
        "not?a?dist?info in the agent's .venv can't be read.",
      ],
      // Read as a pin, each would reach pip as an option (`-r==1.0`, `pay==-e`), a path to an archive the agent left
      // in the app, or a local version no PyPI release has.
      [
        'evil-1.0.tar.gz.dist-info\t',
        "evil-1.0.tar.gz.dist-info in the agent's .venv can't be read.",
      ],
      [
        'torch-2.6.0+cpu.dist-info\t',
        "torch-2.6.0+cpu.dist-info in the agent's .venv can't be read.",
      ],
      [
        '_r-1.0.dist-info\t',
        "_r-1.0.dist-info in the agent's .venv can't be read.",
      ],
      [
        'pay-_e.dist-info\t',
        "pay-_e.dist-info in the agent's .venv can't be read.",
      ],
      ['pay-1.0.0.dist-info\t{', "pay's direct_url.json can't be read."],
    ] as const)
      expect(
        reinstallPlan(
          { ...none, pythonPackages: `${line}\n` },
          `${hashed('pay', '1.0.0')}\n`,
        ),
      ).toEqual(refused(reason));
  });
});

describe('a hashed requirements.txt', () => {
  const HASH = `--hash=sha256:${'0'.repeat(64)}`;
  const SIX_VENV = 'six-1.17.0.dist-info\t';
  const plan = (requirements: string) =>
    reinstallPlan({ ...none, requirements, pythonPackages: SIX_VENV });
  const line2 =
    "requirements.txt line 2 isn't only a pinned requirement with its markers and --hash=sha256 values, so the check can't reinstall from it.";

  it('reads a planted line in time in proportion to its length', () => {
    // Marker comparisons padded with spaces and a hash one character short, which took a backtracking pattern minutes.
    const padded = (comparisons: number) =>
      `a==1 ; ${Array(comparisons)
        .fill(`a${' '.repeat(20)}==${' '.repeat(20)}a${' '.repeat(20)}`)
        .join(`and${' '.repeat(20)}`)} --hash=sha256:${'0'.repeat(63)}X`;
    for (const comparisons of [5, 50, 5000]) {
      const started = performance.now();
      expect(plan(`six==1.17.0 ${HASH}\n${padded(comparisons)}\n`)).toEqual(
        refused(line2),
      );
      expect(performance.now() - started).toBeLessThan(1000);
    }
  });

  it('names a line it refuses by its number alone, never by what it holds', () => {
    const refusal = plan(
      `six==1.17.0 ${HASH}\n--index-url=https://ci:s3cr3tT0ken@pypi.acme.dev/simple\n`,
    );
    expect(refusal).toEqual(refused(line2));
    expect(JSON.stringify(refusal)).not.toContain('s3cr3tT0ken');
  });

  it('takes pip’s other spellings, and gives pip one', () => {
    expect(
      plan(
        `six==1.17.0 ; python_version not in "3.8 3.9" --hash sha256:${'0'.repeat(64)}\n`,
      ),
    ).toEqual(
      okPlan({
        python: 'requirements.txt',
        pythonRequirements: `six==1.17.0 ; python_version not in "3.8 3.9" ${HASH}\n`,
      }),
    );
  });

  it('never continues a comment line onto the next, as pip doesn’t', () => {
    const unhashed = `six==1.17.0 ${HASH}\n# pinned below \\\nevil==1.0\n`;
    expect(unhashedRequirement(unhashed)).toBe(3);
    expect(plan(unhashed)).toEqual(
      refused(
        "requirements.txt line 3 isn't only a pinned requirement with its markers and --hash=sha256 values, so the check can't reinstall from it.",
      ),
    );
    expect(
      plan(`idna==3.10 ${HASH}\n# six, pinned below \\\nsix==1.17.0 ${HASH}\n`),
    ).toEqual(
      okPlan({
        python: 'requirements.txt',
        pythonRequirements: `idna==3.10 ${HASH}\nsix==1.17.0 ${HASH}\n`,
      }),
    );
  });

  it('refuses a quoted marker string where pip would start reading options', () => {
    expect(
      plan(
        `six==1.17.0 ${HASH}\nsix==1.17.0 ; platform_release != "a --no-binary :all:" ${HASH}\n`,
      ),
    ).toEqual(refused(line2));
  });
});

describe('the test apps’ own Python locks', () => {
  // The verifier reads what each pins with the same rule an app's hashed requirements.txt must meet.
  it('are hashed requirements in full', () => {
    const locks = ENVIRONMENTS.flatMap((environment) => {
      const lock = verifierStarterLock({
        id: environment.slug,
        environment,
        signals: { earlyStop: { installPattern: '', codePattern: '' } },
        agent: 'claude_code',
        model: 'default',
        prompt: '',
      });
      return lock === null ? [] : [[environment.slug, lock] as const];
    });
    expect(locks.length).toBeGreaterThan(0);
    for (const [slug, lock] of locks)
      expect(unhashedRequirement(lock), slug).toBeUndefined();
  });
});

describe('pnpm 9 and Yarn 1 / 2+', () => {
  const manifest = (extra: object = {}) =>
    JSON.stringify({
      name: 'app',
      dependencies: { esbuild: '0.25.0', semver: '7.7.2' },
      ...extra,
    });
  const PNPM_LOCK = `lockfileVersion: '9.0'\n\nimporters:\n  .:\n    dependencies:\n      esbuild:\n        specifier: 0.25.0\n        version: 0.25.0\n      semver:\n        specifier: 7.7.2\n        version: 7.7.2\n\npackages:\n  '@esbuild/linux-x64@0.25.0':\n    resolution: {integrity: sha512-9yl91rHw}\n  esbuild@0.25.0:\n    resolution: {integrity: sha512-BXq5mqc8}\n  semver@7.7.2:\n    resolution: {integrity: sha512-RF0Fw+rO}\n\nsnapshots:\n  '@esbuild/linux-x64@0.25.0':\n    optional: true\n  esbuild@0.25.0: {}\n  semver@7.7.2: {}\n`;
  const pnpm = (extra: Partial<TreeManifests> = {}) =>
    reinstallPlan({
      ...none,
      packageJson: manifest({ pnpm: { onlyBuiltDependencies: ['esbuild'] } }),
      pnpmLock: PNPM_LOCK,
      ...extra,
    });
  const withPkg = (entry: string) =>
    PNPM_LOCK.replace('snapshots:', `${entry}\n\nsnapshots:`);

  it('validates pnpm 9 locks, rebuild lists, and disallowed settings', () => {
    expect(
      pnpm({
        packageJson: manifest({
          pnpm: { onlyBuiltDependencies: ['esbuild', 'not-in-lock', '../x'] },
        }),
        pnpmWorkspace:
          'onlyBuiltDependencies:\n  - semver\nshamefullyHoist: true\n',
      }),
    ).toEqual(
      okPlan({ node: { manager: 'pnpm', rebuild: ['esbuild', 'semver'] } }),
    );
    expect(
      pnpm({
        pnpmLock: withPkg(
          '  left-pad@1.3.0:\n    resolution: {integrity: sha512-x, tarball: https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz}',
        ),
      }),
    ).toEqual(okPlan({ node: { manager: 'pnpm', rebuild: ['esbuild'] } }));

    for (const [lock, named] of [
      [
        PNPM_LOCK.replace(
          'packages:\n',
          '  packages/x:\n    {}\n\npackages:\n',
        ),
        'packages/x in pnpm-lock.yaml',
      ],
      [
        PNPM_LOCK.replace('version: 7.7.2', 'version: link:../semver'),
        'semver in pnpm-lock.yaml',
      ],
      [
        withPkg(
          '  x@https://codeload.github.com/a/x/tar.gz/abc:\n    resolution: {tarball: https://codeload.github.com/a/x/tar.gz/abc}',
        ),
        'x in pnpm-lock.yaml',
      ],
      [
        withPkg(
          '  x@1.0.0:\n    resolution: {integrity: sha512-x, tarball: https://registry.npmjs.org.evil.example/x-1.0.0.tgz}',
        ),
        'x in pnpm-lock.yaml',
      ],
      [
        withPkg(
          '  x@file:vendor/x:\n    resolution: {directory: vendor/x, type: directory}',
        ),
        'x in pnpm-lock.yaml',
      ],
    ] as const)
      expect(pnpm({ pnpmLock: lock })).toEqual(
        refused(`${named} doesn't come from the public registry.`),
      );

    for (const [extra, says] of [
      [
        {
          pnpmLock: `patchedDependencies:\n  semver: patches/semver.patch\n${PNPM_LOCK}`,
        },
        "pnpm-lock.yaml sets patchedDependencies, which the check doesn't allow.",
      ],
      [
        { packageJson: manifest({ pnpm: { packageExtensions: {} } }) },
        "package.json sets a setting the check doesn't allow.",
      ],
      [
        { pnpmWorkspace: 'configDependencies:\n  x: 1.0.0+sha512-x\n' },
        "pnpm-workspace.yaml sets a setting the check doesn't allow.",
      ],
      [
        { pnpmWorkspace: 'nodeLinker: pnp\n' },
        "pnpm-workspace.yaml sets nodeLinker, which the check doesn't allow.",
      ],
    ] as [Partial<TreeManifests>, string][])
      expect(pnpm(extra)).toEqual(refused(says));
    expect(
      pnpm({ pnpmLock: `${PNPM_LOCK}\npnpmfileChecksum: sha256-x\n` }),
    ).toEqual(
      refused("this app has a pnpmfile, whose code the check doesn't run."),
    );
    expect(pnpm({ pnpmLock: PNPM_LOCK.replace("'9.0'", "'6.0'") })).toEqual(
      refused("pnpm-lock.yaml can't be read."),
    );
  });

  it('names a setting it doesn’t know by its line or file, never by what it says', () => {
    const credential = 'https://user:pa=ss@host/';
    const yarn = (version: string, extra: Partial<TreeManifests>) =>
      reinstallPlan({
        ...none,
        packageJson: manifest({ packageManager: `yarn@${version}` }),
        yarnLock: '',
        ...extra,
      });
    for (const [refusal, reason] of [
      [
        pnpm({ pnpmWorkspace: `"${credential}": x\n` }),
        "pnpm-workspace.yaml sets a setting the check doesn't allow.",
      ],
      [
        pnpm({ packageJson: manifest({ pnpm: { [credential]: true } }) }),
        "package.json sets a setting the check doesn't allow.",
      ],
      [
        yarn('1.22.22', { yarnrc: `${credential} true\n` }),
        ".yarnrc line 1 sets a setting the check doesn't allow.",
      ],
      [
        yarn('4.9.2', {
          yarnLock: '__metadata:\n  version: 8\n',
          yarnrcYml: `nodeLinker: node-modules\n"${credential}": x\n`,
        }),
        ".yarnrc.yml sets a setting the check doesn't allow.",
      ],
    ] as const) {
      expect(refusal).toEqual(refused(reason));
      expect(JSON.stringify(refusal)).not.toMatch(/user|pa=ss|host/);
    }
  });

  it('validates Yarn 1 and Yarn 2+ node_modules locks and rejects PnP, mismatches, and disallowed config', () => {
    const CLASSIC_LOCK = `# yarn lockfile v1\n\nesbuild@0.25.0:\n  version "0.25.0"\n  resolved "https://registry.npmjs.org/esbuild/-/esbuild-0.25.0.tgz#0de1787a"\n  integrity sha512-BXq5mqc8\n\nsemver@7.7.2, semver@^7.0.0:\n  version "7.7.2"\n  resolved "https://registry.yarnpkg.com/semver/-/semver-7.7.2.tgz#67d99fdc"\n  integrity sha512-RF0Fw+rO\n`;
    const BERRY_LOCK = `__metadata:\n  version: 8\n  cacheKey: 10c0\n\n"app@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "app@workspace:."\n  dependencies:\n    resolve: "npm:1.22.8"\n    semver: "npm:7.7.2"\n  languageName: unknown\n  linkType: soft\n\n"resolve@npm:1.22.8":\n  version: 1.22.8\n  resolution: "resolve@npm:1.22.8"\n  checksum: 10c0/07e179f4\n  languageName: node\n  linkType: hard\n\n"resolve@patch:resolve@npm%3A1.22.8#optional!builtin<compat/resolve>":\n  version: 1.22.8\n  resolution: "resolve@patch:resolve@npm%3A1.22.8#optional!builtin<compat/resolve>::version=1.22.8&hash=c3c19d"\n  checksum: 10c0/0446f024\n  languageName: node\n  linkType: hard\n\n"semver@npm:7.7.2":\n  version: 7.7.2\n  resolution: "semver@npm:7.7.2"\n  checksum: 10c0/aca305ed\n  languageName: node\n  linkType: hard\n`;
    const classic = (extra: Partial<TreeManifests> = {}) =>
      reinstallPlan({
        ...none,
        packageJson: manifest({ packageManager: 'yarn@1.22.22' }),
        yarnLock: CLASSIC_LOCK,
        ...extra,
      });
    const berry = (extra: Partial<TreeManifests> = {}) =>
      reinstallPlan({
        ...none,
        packageJson: manifest({ packageManager: 'yarn@4.9.2+sha512.1fc0' }),
        yarnLock: BERRY_LOCK,
        yarnrcYml:
          'nodeLinker: node-modules\nyarnPath: .yarn/releases/yarn-4.9.2.cjs\n',
        ...extra,
      });
    const berryEntry = (key: string, res: string) =>
      `${BERRY_LOCK}\n"${key}":\n  version: 1.0.0\n  resolution: "${res}"\n  languageName: node\n  linkType: hard\n`;

    expect(
      classic({
        yarnrc:
          'yarn-path ".yarn/releases/yarn-1.22.22.cjs"\nregistry "https://registry.yarnpkg.com"\n',
      }),
    ).toEqual(okPlan({ node: { manager: 'yarn', berry: false } }));
    expect(berry()).toEqual(okPlan({ node: { manager: 'yarn', berry: true } }));

    for (const [dec, named] of [
      [
        classic({
          yarnLock: CLASSIC_LOCK.replace(
            'https://registry.npmjs.org/esbuild',
            'https://npm.evil.example/esbuild',
          ),
        }),
        'esbuild in yarn.lock',
      ],
      [
        classic({
          yarnLock: `${CLASSIC_LOCK}\n"x@link:./x":\n  version "0.0.0"\n  uid ""\n`,
        }),
        'x in yarn.lock',
      ],
      [
        berry({
          yarnLock: berryEntry(
            'x@https://github.com/a/x.git',
            'x@https://github.com/a/x.git#commit=abc',
          ),
        }),
        'x in yarn.lock',
      ],
      [
        berry({
          yarnLock: berryEntry(
            'x@file:./x',
            'x@file:./x#./x::locator=app%40workspace%3A.',
          ),
        }),
        'x in yarn.lock',
      ],
      [
        berry({
          yarnLock: berryEntry(
            'x@workspace:packages/x',
            'x@workspace:packages/x',
          ),
        }),
        'x in yarn.lock',
      ],
      [
        berry({
          yarnLock: berryEntry(
            'semver@patch:semver@npm%3A7.7.2#./.yarn/patches/semver.patch',
            'semver@patch:semver@npm%3A7.7.2#./.yarn/patches/semver.patch::version=7.7.2&hash=1',
          ),
        }),
        'semver in yarn.lock',
      ],
    ] as const)
      expect(dec).toEqual(
        refused(`${named} doesn't come from the public registry.`),
      );

    for (const line of [
      '  "resolved" "https://npm.evil.example/semver.tgz"',
      '  resolved  "https://npm.evil.example/semver.tgz"',
    ])
      expect(
        classic({
          yarnLock: CLASSIC_LOCK.replace(
            '  integrity sha512-RF0Fw+rO\n',
            `  integrity sha512-RF0Fw+rO\n${line}\n`,
          ),
        }),
      ).toEqual(refused("yarn.lock can't be read."));

    for (const dec of [
      berry({ packageJson: manifest({ packageManager: 'yarn@1.22.22' }) }),
      berry({ packageJson: manifest() }),
      classic({ packageJson: manifest({ packageManager: 'yarn@4.9.2' }) }),
    ])
      expect(dec).toEqual(
        refused(
          expect.stringContaining("packageManager doesn't name the Yarn"),
        ),
      );
    for (const dec of [
      berry({ yarnrcYml: null }),
      berry({ yarnrcYml: 'nodeLinker: pnp\n' }),
    ])
      expect(dec).toEqual(refused(expect.stringContaining("Yarn Plug'n'Play")));
    for (const [dec, says] of [
      [
        berry({
          yarnrcYml:
            'nodeLinker: node-modules\nplugins:\n  - .yarn/plugins/x.cjs\n',
        }),
        ".yarnrc.yml sets a setting the check doesn't allow.",
      ],
      [
        berry({
          yarnrcYml: 'nodeLinker: node-modules\nenableScripts: false\n',
        }),
        ".yarnrc.yml sets a setting the check doesn't allow.",
      ],
      [
        berry({ yarnrcYml: 'nodeLinker: pnpm\n' }),
        ".yarnrc.yml sets nodeLinker, which the check doesn't allow.",
      ],
      [
        classic({ yarnrc: 'yarn-offline-mirror "./mirror"\n' }),
        ".yarnrc line 1 sets a setting the check doesn't allow.",
      ],
      [
        classic({ yarnrc: '--install.ignore-scripts false\n' }),
        ".yarnrc line 1 sets a setting the check doesn't allow.",
      ],
      [
        classic({
          packageJson: manifest({
            packageManager: 'yarn@https://evil.example/yarn.js',
          }),
        }),
        "package.json sets packageManager, which the check doesn't allow.",
      ],
      [
        classic({ packageJson: manifest({ workspaces: ['packages/*'] }) }),
        "package.json sets workspaces, which the check doesn't allow.",
      ],
    ] as const)
      expect(dec).toEqual(refused(says));
    expect(
      berry({
        yarnrcYml:
          'nodeLinker: node-modules\nnpmRegistryServer: "https://npm.evil.example"\n',
      }),
    ).toEqual(refused(expect.stringContaining('.yarnrc.yml sets a registry')));
    expect(
      classic({
        yarnrc: 'registry "https://registry.npmjs.org.evil.example"\n',
      }),
    ).toEqual(refused(expect.stringContaining('.yarnrc sets a registry')));
  });
});

describe('an app that started empty', () => {
  const python = (
    pythonPackages: string,
    shared = '',
    declared: { name: string; requirement: string }[] = [],
    tree: Partial<TreeManifests> = {},
  ) =>
    createdReinstallPlan({ ...none, pythonPackages, ...tree }, shared, {
      work: {},
      nodeDir: null,
      declared,
    });

  it('takes from PyPI what the agent installed anywhere, at its version, then what it only declared', () => {
    expect(
      python(
        'modal-1.2.0.dist-info\t\npip-26.0.dist-info\t',
        'modal-1.0.0.dist-info\t\nrich-14.0.0.dist-info\t',
        [
          { name: 'rich', requirement: 'rich>=13' },
          { name: 'polars', requirement: 'polars>=1' },
        ],
      ),
    ).toMatchObject({
      plan: {
        node: null,
        python: 'pypi',
        pythonUnlocked: ['modal==1.2.0', 'rich==14.0.0'],
        pythonDeclared: [{ name: 'polars', requirement: 'polars>=1' }],
      },
    });
  });

  it('refuses a package from anywhere else, wherever the agent installed it', () => {
    const url = 'pay-1.0.0.dist-info\t{"url": "https://example.com/pay.whl"}';
    for (const plan of [python(url), python('', url)])
      expect(plan).toEqual({ refused: expect.stringMatching(/^pay /) });
    expect(python('', '', [], { linked: ['requirements.txt'] })).toHaveProperty(
      'refused',
    );
    // pip stops at a line without a hash once another line has one.
    const HASH = `--hash=sha256:${'0'.repeat(64)}`;
    const lock = (requirements: string) =>
      python('', '', [{ name: 'rich', requirement: 'rich' }], { requirements });
    expect(lock(`six==1.17.0 ${HASH}\nrich\n`)).toHaveProperty('refused');
    expect(lock(`six==1.17.0 ${HASH}\n`)).toMatchObject({
      plan: { python: 'requirements.txt' },
    });
    expect(lock('six==1.17.0\nrich\n')).toMatchObject({
      plan: { python: 'pypi' },
    });
    // Its Node packages still need one lockfile, all from the public registry.
    for (const tree of [
      { ...none, packageJson: PACKAGE_JSON },
      npm({ 'node_modules/x': registry('x', { resolved: 'file:../x' }) }),
    ])
      expect(
        createdReinstallPlan(tree, '', {
          work: {},
          nodeDir: 'web',
          declared: null,
        }),
      ).toHaveProperty('refused');
  });

  it('runs the install scripts of its Node packages only to build a web app', () => {
    const tree = npm({
      'node_modules/esbuild': registry('esbuild', { hasInstallScript: true }),
    });
    const command = (work: CreatedWork) => {
      const read = { work, nodeDir: '.', declared: null };
      const decided = createdReinstallPlan(tree, '', read);
      if ('refused' in decided) throw new Error(decided.refused);
      const { node } = decided.plan;
      return [
        node,
        { manager: 'pnpm' as const, rebuild: ['esbuild'] },
        { manager: 'yarn' as const, berry: false },
        { manager: 'yarn' as const, berry: true },
      ].map((manager) =>
        / rebuild /.test(reinstallCommand({ ...decided.plan, node: manager })),
      );
    };
    expect(command({})).toEqual([false, false, false, false]);
    expect(command({ build: 'npm run build' })).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
});
