/**
 * ABOUTME: Decides, on the host, how a self-run's verifier sandbox reinstalls the agent's dependencies, and refuses one
 * it can't reinstall from the public registries: Node packages from package-lock.json (or npm-shrinkwrap.json, which
 * npm ci prefers), pnpm-lock.yaml or yarn.lock, the gems Gemfile.lock pins, and Python from uv.lock, a hashed
 * requirements.txt or the test app's own lock. A lockfile entry resolved anywhere else (a file:, link: or git source,
 * a tarball URL, another registry host), a Python package the agent installed that none of those lockfiles lists, a
 * project config setting outside a short allowlist, a lockfile or config file that is a link, a lockfile it can't
 * read, several Node lockfiles or Bun's makes the check Unmeasured, with a reason naming the package or file. What it
 * can't decide refuses; nothing passes on a guess.
 */
import { parse as parseYaml } from 'yaml';

import { pnpmPlan, type PnpmPlan, yarnPlan, type YarnPlan } from './node-locks';
import {
  isObject,
  notAllowed,
  NPM_NAME,
  NPM_REGISTRY_HOST,
  onHost,
  outsideRegistry,
  parseJson,
  PLAIN_VERSION,
  refuse,
  shown,
  Unreinstallable,
} from './source-rules';

/** The only remote gems reinstall from. */
const RUBYGEMS_REMOTE = 'https://rubygems.org/';
/** The only index Python packages reinstall from, and the host its files are served from. */
export const PYPI_INDEX = 'https://pypi.org/simple';
const PYPI_FILES_HOST = 'files.pythonhosted.org';

/**
 * What the verifier read from the agent's tree, after importing it and before running anything in it: each file's
 * text, null when the tree has none. `npmLock` is the lockfile npm ci reads, and `bunLock` the name of Bun's. `uvLock`
 * is uv.lock as JSON, as the verifier's Python parsed it, or '' when it couldn't. `pythonPackages` is one line per
 * `*.dist-info` directory in the agent's .venv, `<directory>\t<direct_url.json or empty>`; null with no .venv.
 */
export interface TreeManifests {
  packageJson: string | null;
  npmLock: {
    name: 'package-lock.json' | 'npm-shrinkwrap.json';
    text: string;
  } | null;
  npmrc: string | null;
  pnpmLock: string | null;
  pnpmWorkspace: string | null;
  yarnLock: string | null;
  yarnrc: string | null;
  yarnrcYml: string | null;
  bunLock: string | null;
  gemfile: boolean;
  gemfileLock: string | null;
  bundleConfig: string | null;
  uvLock: string | null;
  requirements: string | null;
  pythonPackages: string | null;
  /** Those of the files that are a link or sit under one, which the verifier doesn't read. */
  linked: string[];
}

/**
 * Where the verifier reinstalls Python packages from: uv.lock with uv, the app's hashed requirements.txt with pip, or
 * the test app's own hashed lock with pip.
 */
export type PythonSource = 'uv.lock' | 'requirements.txt' | 'starter';

/** A gem Gemfile.lock pins: its name, version and platform (`ruby` for a gem built from source). */
export interface LockedGem {
  name: string;
  version: string;
  platform: string;
}

/**
 * How npm reinstalls: `npm ci`, then the install scripts of the packages that have them (`rebuild`, each by its path
 * under the app, so none can name the app itself).
 */
export interface NpmPlan {
  manager: 'npm';
  rebuild: string[];
}

/**
 * How the verifier reinstalls: Node packages with `node`'s package manager, the gems Gemfile.lock pins, and Python from
 * `python`; null for an ecosystem the tree doesn't use.
 */
export interface ReinstallPlan {
  node: NpmPlan | PnpmPlan | YarnPlan | null;
  gems: LockedGem[] | null;
  python: PythonSource | null;
}

/** The plan, or why the check can't reinstall the tree, which it reads Unmeasured with. */
export type ReinstallDecision = { plan: ReinstallPlan } | { refused: string };

/** The app installed into its own .venv as a package, which only its own build code could recreate. */
const APP_AS_PACKAGE =
  "the agent's .venv holds the app itself as a package, which the check doesn't rebuild.";

/**
 * The plan for the tree, or why its check reads Unmeasured. `starterLock` is the test app's own hashed Python lock,
 * null for a test app without one and for the customer's repository.
 */
export function reinstallPlan(
  tree: TreeManifests,
  starterLock: string | null = null,
): ReinstallDecision {
  try {
    const link = tree.linked[0];
    if (link !== undefined)
      refuse(`${shown(link)} is a link, which the check doesn't follow.`);
    return {
      plan: {
        node: nodePlan(tree),
        gems: gemsPlan(tree),
        python: pythonPlan(tree, starterLock),
      },
    };
  } catch (error) {
    if (error instanceof Unreinstallable) return { refused: error.message };
    throw error;
  }
}

/** A lockfile key under node_modules: every package on the way a registry name. */
const NPM_LOCK_PATH = new RegExp(
  `^node_modules/${NPM_NAME}(?:/node_modules/${NPM_NAME})*$`,
  'i',
);
/**
 * The plan for the app's Node packages, from its one Node lockfile, after checking its .npmrc, which npm, pnpm and
 * classic Yarn all read; null with no package.json.
 */
function nodePlan(tree: TreeManifests): ReinstallPlan['node'] {
  if (tree.packageJson === null) return null;
  const manifest = parseJson(tree.packageJson, 'package.json');
  if (!isObject(manifest)) return refuse("package.json can't be read.");
  if (tree.npmrc !== null) npmrcAllowed(tree.npmrc);
  const locks = [
    tree.npmLock?.name,
    tree.pnpmLock !== null ? 'pnpm-lock.yaml' : undefined,
    tree.yarnLock !== null ? 'yarn.lock' : undefined,
    tree.bunLock ?? undefined,
  ].filter((name) => name !== undefined);
  if (locks.length > 1)
    return refuse(
      `this app has several Node lockfiles (${locks.join(', ')}), so the check can't tell which one installs it.`,
    );
  if (tree.bunLock !== null)
    return refuse(
      `the check doesn't reinstall Bun's packages, and this app has ${tree.bunLock}.`,
    );
  if (tree.pnpmLock !== null)
    return pnpmPlan(tree.pnpmLock, manifest, tree.pnpmWorkspace);
  if (tree.yarnLock !== null)
    return yarnPlan(tree.yarnLock, manifest, tree.yarnrc, tree.yarnrcYml);
  if (!tree.npmLock) {
    const declared = [
      'dependencies',
      'devDependencies',
      'optionalDependencies',
    ].some(
      (key) => isObject(manifest[key]) && Object.keys(manifest[key]).length > 0,
    );
    return declared
      ? refuse(
          'package.json lists dependencies, and the app has no lockfile to reinstall them from.',
        )
      : null;
  }
  return npmPlan(tree.npmLock);
}

/** The plan for an app locked with npm, after checking every package in its lockfile comes from the public registry. */
function npmPlan(npmLock: NonNullable<TreeManifests['npmLock']>): NpmPlan {
  const file = npmLock.name;
  const lock = parseJson(npmLock.text, file);
  if (!isObject(lock) || !isObject(lock.packages))
    return refuse(`${file} has no packages section to check.`);
  const rebuild: string[] = [];
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '') continue;
    const at = path.lastIndexOf('node_modules/');
    const name = at < 0 ? path : path.slice(at + 'node_modules/'.length);
    if (!isObject(entry)) return refuse(`${file} can't be read.`);
    // A folder in the app (a workspace) or a link to one: a local source.
    if (at < 0 || entry.link === true) return outsideRegistry(name, file);
    if (!NPM_LOCK_PATH.test(path)) return refuse(`${file} can't be read.`);
    // Unpacked from the package above it, which bundles it and is checked itself: npm takes a nested entry with no
    // address of its own and a registry version from there, and anything else from its own address.
    const bundled =
      entry.inBundle === true &&
      at > 0 &&
      entry.resolved === undefined &&
      typeof entry.version === 'string' &&
      PLAIN_VERSION.test(entry.version);
    if (!bundled && !onHost(entry.resolved, [NPM_REGISTRY_HOST]))
      return outsideRegistry(name, file);
    if (entry.hasInstallScript === true) rebuild.push(`./${path}`);
  }
  return { manager: 'npm', rebuild: rebuild.sort() };
}

/**
 * .npmrc settings that change neither where packages come from nor what a package manager runs. Any other setting
 * refuses: npm, pnpm and classic Yarn read the app's .npmrc at install and in the check's steps, and a setting such
 * as script-shell or node-options decides what a step runs.
 */
const NPMRC_ALLOWED = [
  'registry',
  'audit',
  'fund',
  'loglevel',
  'progress',
  'update-notifier',
  'engine-strict',
  'legacy-peer-deps',
  'strict-peer-deps',
  'package-lock',
  'save-exact',
  'save-prefix',
  'allow-scripts',
  // pnpm's layout settings.
  'shamefully-hoist',
  'auto-install-peers',
  'strict-peer-dependencies',
  'node-linker',
  'hoist-pattern',
  'hoist-pattern[]',
  'public-hoist-pattern',
  'public-hoist-pattern[]',
];

/** Refuses an .npmrc with a setting outside the allowlist, or a registry other than the public one. */
function npmrcAllowed(text: string): void {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    // npm reads a line with no `=` as a key set to true.
    const key = (eq < 0 ? line : line.slice(0, eq)).trim().toLowerCase();
    const value = eq < 0 ? '' : line.slice(eq + 1).trim();
    if (!NPMRC_ALLOWED.includes(key)) notAllowed(key, '.npmrc');
    if (
      key === 'registry' &&
      !/^"?https:\/\/registry\.npmjs\.org\/?"?$/.test(value)
    )
      refuse(
        ".npmrc sets registry, so the check can't reinstall from the public registry.",
      );
    // Plug'n'Play, pnpm's third layout, leaves no node_modules the check reinstalls into.
    if (key === 'node-linker' && !['isolated', 'hoisted'].includes(value))
      notAllowed(`node-linker=${value}`, '.npmrc');
  }
}

/** Gemfile.lock's source sections: only GEM, from rubygems.org alone, is the public registry. */
const GEM_SOURCES = ['GEM', 'GIT', 'PATH', 'PLUGIN SOURCE'];

/**
 * .bundle/config settings the check can leave out: it installs every gem Gemfile.lock pins into a folder of its own,
 * and its steps don't read the app's Bundler config, so these change nothing it relies on. Any other setting refuses.
 */
const BUNDLE_CONFIG_ALLOWED = [
  'BUNDLE_PATH',
  'BUNDLE_WITHOUT',
  'BUNDLE_WITH',
  'BUNDLE_DEPLOYMENT',
  'BUNDLE_FROZEN',
  'BUNDLE_JOBS',
  'BUNDLE_RETRY',
];

/** A gem under specs:, four spaces in: its name, then its version and, after a dash, its platform. */
const LOCKED_GEM =
  /^ {4}([A-Za-z0-9][A-Za-z0-9._-]*) \(([0-9][0-9A-Za-z.]*)(?:-([A-Za-z0-9_.-]+))?\)$/;

/** The gems Gemfile.lock pins, all from rubygems.org; null with no Gemfile.lock and no Gemfile. */
function gemsPlan(tree: TreeManifests): LockedGem[] | null {
  if (tree.gemfileLock === null) {
    if (tree.gemfile)
      refuse('Gemfile has no Gemfile.lock to reinstall its gems from.');
    return null;
  }
  if (tree.bundleConfig !== null) bundleConfigAllowed(tree.bundleConfig);
  const locked: LockedGem[] = [];
  let section: string | null = null;
  let remotes: string[] = [];
  let gems: string[] = [];
  const close = () => {
    if (section === null) return;
    const publicGems =
      section === 'GEM' &&
      remotes.length > 0 &&
      remotes.every((remote) => remote === RUBYGEMS_REMOTE);
    if (!publicGems && (GEM_SOURCES.includes(section) || gems.length > 0))
      outsideRegistry(gems[0] ?? section, 'Gemfile.lock');
  };
  for (const line of tree.gemfileLock.split(/\r?\n/)) {
    if (/^\S/.test(line)) {
      close();
      section = line.trim();
      remotes = [];
      gems = [];
      continue;
    }
    const remote = /^ {2}remote: (.*)$/.exec(line);
    if (remote) remotes.push(remote[1]!.trim());
    // A gem is indented four spaces under specs:, its own dependencies six.
    const gem = /^ {4}([^\s(]+) \(/.exec(line);
    if (!gem) continue;
    gems.push(gem[1]!);
    if (section !== 'GEM') continue;
    const pinned = LOCKED_GEM.exec(line);
    if (!pinned) return refuse("Gemfile.lock can't be read.");
    locked.push({
      name: pinned[1]!,
      version: pinned[2]!,
      platform: pinned[3] ?? 'ruby',
    });
  }
  close();
  return locked;
}

function bundleConfigAllowed(text: string): void {
  let config: unknown;
  try {
    config = parseYaml(text);
  } catch {
    refuse(".bundle/config can't be read.");
  }
  if (config === null || config === undefined) return;
  if (!isObject(config)) refuse(".bundle/config can't be read.");
  for (const key of Object.keys(config as object))
    if (!BUNDLE_CONFIG_ALLOWED.includes(key)) notAllowed(key, '.bundle/config');
}

/** A requirement pinned with `==` to one version, with optional extras and markers and one or more hashes. */
const HASHED_REQUIREMENT =
  /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[A-Za-z0-9._,\s-]*\])?\s*==\s*([A-Za-z0-9.+!_-]+)(\s*;[^\\]*?)?(\s+--hash[=\s]\s*[a-z0-9]+:[0-9a-f]+)+$/;

/** A requirements file's requirements: continuation lines joined, comments and blank lines dropped. */
function requirementLines(text: string): string[] {
  return text
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .map((line) => line.replace(/(^|\s)#.*$/, '').trim())
    .filter(Boolean);
}

/**
 * The first line of a requirements file pip can't install frozen: every requirement must be pinned with `==` and carry
 * a `--hash`, and no option or include is allowed, so `--require-hashes` holds. Undefined when there is none.
 */
export function unhashedRequirement(text: string): string | undefined {
  return requirementLines(text).find((line) => !HASHED_REQUIREMENT.test(line));
}

/** A Python package name as indexes compare it (PEP 503). */
function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/** `name==version` for each package a hashed requirements file pins. */
function hashedPins(text: string): Set<string> {
  return new Set(
    requirementLines(text).map((line) => {
      const [, name, , version] = HASHED_REQUIREMENT.exec(line)!;
      return `${normalizedName(name!)}==${version!.toLowerCase()}`;
    }),
  );
}

/** A dist-info directory's name: the package's escaped name, then its version. */
const DIST_INFO = /^([A-Za-z0-9_.]+)-([A-Za-z0-9_.!+]+)\.dist-info$/;
/** The app's own directory, which a project installed into its own .venv points at. */
const APP_URL = 'file:///work/app';

/**
 * Where the verifier reinstalls Python packages from, null when the agent left no .venv, after checking every package
 * the agent's .venv held is pinned there: uv.lock, else the app's hashed requirements.txt, else the test app's own
 * lock. A package installed from a URL, a path or version control, the app installed as a package, or a package no
 * lockfile pins refuses.
 */
function pythonPlan(
  tree: TreeManifests,
  starterLock: string | null,
): PythonSource | null {
  // Only a tree whose .venv the agent left gets one: the check runs on what the agent left.
  const installed = venvPackages(tree.pythonPackages);
  if (installed === null) return null;
  let pins: Set<string>;
  let source: PythonSource;
  let file: string;
  if (tree.uvLock !== null) {
    pins = uvLockPins(tree.uvLock);
    source = 'uv.lock';
    file = 'uv.lock';
  } else if (
    tree.requirements !== null &&
    unhashedRequirement(tree.requirements) === undefined
  ) {
    pins = hashedPins(tree.requirements);
    source = 'requirements.txt';
    file = 'requirements.txt';
  } else if (starterLock !== null) {
    pins = hashedPins(starterLock);
    source = 'starter';
    file = "the test app's lock";
  } else {
    const first = installed[0];
    if (first)
      refuse(
        `${shown(normalizedName(first.name))} in the agent's .venv isn't pinned in uv.lock or a hashed requirements.txt, so the check can't show it comes from the public registry.`,
      );
    return null;
  }
  for (const { name, version } of installed)
    if (!pins.has(`${normalizedName(name)}==${version.toLowerCase()}`))
      refuse(
        `${shown(normalizedName(name))} in the agent's .venv isn't pinned in ${file}, so the check can't show it comes from the public registry.`,
      );
  return source;
}

/** The packages the agent's .venv held, but pip, which every new .venv brings; null with no .venv. */
function venvPackages(
  listing: string | null,
): { name: string; version: string }[] | null {
  if (listing === null) return null;
  const packages: { name: string; version: string }[] = [];
  for (const line of listing.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const dir = tab < 0 ? line : line.slice(0, tab);
    const directUrl = tab < 0 ? '' : line.slice(tab + 1).trim();
    const match = DIST_INFO.exec(dir);
    if (!match)
      return refuse(`${shown(dir)} in the agent's .venv can't be read.`);
    const [, name, version] = match;
    if (directUrl) {
      const record = parseJson(directUrl, `${name}'s direct_url.json`);
      if (isObject(record) && record.url === APP_URL)
        return refuse(APP_AS_PACKAGE);
      return outsideRegistry(normalizedName(name!), "the agent's .venv");
    }
    if (normalizedName(name!) === 'pip') continue;
    packages.push({ name: name!, version: version! });
  }
  return packages;
}

/**
 * The `name==version` pins of uv.lock, as JSON, after checking every package comes from PyPI with its files on PyPI's
 * host. The app itself may be a virtual root, which installs nothing; installed as a package, it refuses.
 */
function uvLockPins(json: string): Set<string> {
  const lock = json
    ? parseJson(json, 'uv.lock')
    : refuse("uv.lock can't be read.");
  if (!isObject(lock) || !Array.isArray(lock.package))
    return refuse("uv.lock can't be read.");
  const pins = new Set<string>();
  for (const entry of lock.package) {
    if (!isObject(entry) || typeof entry.name !== 'string')
      return refuse("uv.lock can't be read.");
    const { name, source } = entry;
    if (isObject(source) && source.virtual === '.') continue;
    if (isObject(source) && source.editable === '.')
      return refuse(APP_AS_PACKAGE);
    if (
      !isObject(source) ||
      Object.keys(source).length !== 1 ||
      (source.registry !== PYPI_INDEX && source.registry !== `${PYPI_INDEX}/`)
    )
      return outsideRegistry(name, 'uv.lock');
    const files = [
      ...(isObject(entry.sdist) ? [entry.sdist] : []),
      ...(Array.isArray(entry.wheels) ? entry.wheels : []),
    ];
    if (
      !files.every(
        (file) => isObject(file) && onHost(file.url, [PYPI_FILES_HOST]),
      )
    )
      return outsideRegistry(name, 'uv.lock');
    if (typeof entry.version !== 'string')
      return refuse("uv.lock can't be read.");
    pins.add(`${normalizedName(name)}==${entry.version.toLowerCase()}`);
  }
  return pins;
}
