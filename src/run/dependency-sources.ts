/**
 * ABOUTME: Decides, on the host, how a self-run's verifier sandbox reinstalls the agent's dependencies, and refuses one
 * it can't reinstall from the public registries: Node packages from package-lock.json (or npm-shrinkwrap.json, which
 * npm ci prefers), pnpm-lock.yaml or yarn.lock, the gems Gemfile.lock pins, and Python from uv.lock, a hashed
 * requirements.txt, each requirement rebuilt for pip, or the test app's own lock, with each package the agent installed
 * that the test app's lock doesn't pin from PyPI at the version its .venv held, and each it only listed from PyPI at the
 * newest version in its range. A lockfile entry resolved anywhere else
 * (a file:, link: or git source, a tarball URL, another registry host), a Python package installed from a URL, a path
 * or version control, one the agent installed that uv.lock or a hashed requirements.txt doesn't pin, a requirements.txt
 * with hashes and any line but a hashed requirement, a project config setting outside a short
 * allowlist, a lockfile or config file that is a link, a lockfile it can't read, several Node lockfiles or Bun's makes
 * the check Unmeasured, with a reason naming the package or file. What it can't decide refuses; nothing passes on a
 * guess. An app that started empty has no lock of ours, so `createdReinstallPlan` also takes from PyPI what its agent
 * installed or its project declares, under the same refusals.
 */
import { parse as parseYaml } from 'yaml';

import type {
  CreatedWork,
  CreatedWorkRead,
  DeclaredPackage,
} from './created-work';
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
  unknownSetting,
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
 * Where the verifier reinstalls Python packages from: uv.lock with uv, the app's hashed requirements.txt with pip, the
 * test app's own hashed lock with pip, or, for an app that started empty, PyPI alone (`pypi`).
 */
export type PythonSource = 'uv.lock' | 'requirements.txt' | 'starter' | 'pypi';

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
 * `python`; null for an ecosystem the tree doesn't use. `pythonUnlocked` is `name==version` for each package in the
 * agent's .venv the test app's own lock doesn't pin, at the version the .venv held, which the verifier installs from
 * PyPI after the lock; empty for any other source. `pythonRequirements` is the app's hashed requirements.txt as pip
 * gets it, each requirement rebuilt from its parts, for `python` 'requirements.txt'; null for any other source.
 * `pythonDeclared` is what the app lists beside a lock of its own or the .venv, which installs from PyPI at the newest
 * version in its range where they don't meet it.
 */
export interface ReinstallPlan {
  node: NpmPlan | PnpmPlan | YarnPlan | null;
  gems: LockedGem[] | null;
  python: PythonSource | null;
  pythonUnlocked: string[];
  pythonRequirements: string | null;
  pythonDeclared: DeclaredPackage[];
  /** Only for an app that started empty (`createdReinstallPlan`). */
  created?: CreatedReinstall;
}

/**
 * How the reinstall of an app that started empty differs: its Node packages install in `nodeDir`, from the app's root,
 * and the check's steps are told what the host read of the agent's work.
 */
export interface CreatedReinstall {
  work: CreatedWork;
  nodeDir: string;
}

/** The plan, or why the check can't reinstall the tree, which it reads Unmeasured with. */
export type ReinstallDecision = { plan: ReinstallPlan } | { refused: string };

/** The packages the app lists, or why they can't come from the public registry. */
export type DeclaredRead = DeclaredPackage[] | { refused: string };

/** The app installed into its own .venv as a package, which only its own build code could recreate. */
const APP_AS_PACKAGE =
  "the agent's .venv holds the app itself as a package, which the check doesn't rebuild.";

/**
 * The plan for the tree, or why its check reads Unmeasured. `starterLock` is the test app's own hashed Python lock,
 * null for a test app without one and for the customer's repository. `declared` is what the app lists, or why that
 * can't come from the public registry, read only over the test app's own lock.
 */
export function reinstallPlan(
  tree: TreeManifests,
  starterLock: string | null = null,
  declared: DeclaredRead = [],
): ReinstallDecision {
  try {
    const link = tree.linked[0];
    if (link !== undefined)
      refuse(`${shown(link)} is a link, which the check doesn't follow.`);
    const python = pythonPlan(tree, starterLock, declared);
    return {
      plan: {
        node: nodePlan(tree),
        gems: gemsPlan(tree),
        ...pythonInstall(python),
      },
    };
  } catch (error) {
    if (error instanceof Unreinstallable) return { refused: error.message };
    throw error;
  }
}

/**
 * The plan for an app that started empty, or why its check reads Unmeasured, from what the host read of the agent's work
 * (`read`). `tree` holds the Node files of the folder its Node packages reinstall in, and the root's uv.lock and
 * requirements.txt. `tree.pythonPackages` lists what every virtual environment in the tree held, and `sharedPackages`
 * what the agent installed into the sandbox's shared Python, a virtual environment's version winning. A package neither
 * lock pins installs from PyPI as a wheel at the version the agent had, and one only declared at the newest version in
 * its range. Every source outside the public registry refuses.
 */
export function createdReinstallPlan(
  tree: TreeManifests,
  sharedPackages: string,
  read: CreatedWorkRead,
): ReinstallDecision {
  try {
    const link = tree.linked[0];
    if (link !== undefined)
      refuse(`${shown(link)} is a link, which the check doesn't follow.`);
    const python =
      read.declared && createdPythonPlan(tree, sharedPackages, read.declared);
    return {
      plan: {
        node: read.nodeDir === null ? null : nodePlan(tree),
        gems: null,
        ...pythonInstall(python),
        created: { work: read.work, nodeDir: read.nodeDir ?? '.' },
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
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    const eq = line.indexOf('=');
    // npm reads a line with no `=` as a key set to true.
    const key = (eq < 0 ? line : line.slice(0, eq)).trim().toLowerCase();
    const value = eq < 0 ? '' : line.slice(eq + 1).trim();
    if (!NPMRC_ALLOWED.includes(key)) unknownSetting('.npmrc', index + 1);
    if (
      key === 'registry' &&
      !/^"?https:\/\/registry\.npmjs\.org\/?"?$/.test(value)
    )
      refuse(
        ".npmrc sets registry, so the check can't reinstall from the public registry.",
      );
    // Plug'n'Play, pnpm's third layout, leaves no node_modules the check reinstalls into.
    if (key === 'node-linker' && !['isolated', 'hoisted'].includes(value))
      notAllowed(value === 'pnp' ? 'node-linker=pnp' : 'node-linker', '.npmrc');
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
    if (!BUNDLE_CONFIG_ALLOWED.includes(key)) unknownSetting('.bundle/config');
}

/** A normalized public PEP 440 version, which a release on PyPI has: no local version, nothing else. */
const PUBLIC_VERSION =
  '(?:[0-9]+!)?[0-9]+(?:\\.[0-9]+)*(?:(?:a|b|rc)[0-9]+)?(?:\\.post[0-9]+)?(?:\\.dev[0-9]+)?';
const PUBLIC_VERSION_ONLY = new RegExp(`^${PUBLIC_VERSION}$`);

// The pieces of a hashed requirement, each read where the last ended: no pattern repeats a group that can match what
// the next one does, so reading a line takes time in proportion to its length.
const SPACES = /\s*/y;
const PYTHON_NAME = /[A-Za-z0-9][A-Za-z0-9._-]*/y;
const VERSION_WORD = /[0-9A-Za-z.!+_-]+/y;
const HASH_OPTION = /--hash(?:=|\s+)sha256:([0-9a-f]{64})(?=\s|$)/y;
/** A marker's next token: a parenthesis, a comparison, a quoted string, or a name (`and`, `or`, `not`, `in` among them). */
const MARKER_TOKEN =
  /[()]|===|==|!=|<=|>=|~=|<|>|"[^"\\\r\n]*"|'[^'\\\r\n]*'|[A-Za-z_][A-Za-z0-9_.]*/y;

/**
 * A requirements file's lines as pip reads them: split where Python's `splitlines` splits, a line ending in `\` joined
 * to the next unless it is a comment, comments and blank lines dropped, each with the number of the line it starts on.
 * A comment line ends a continuation rather than continuing, so it never hides the line after it.
 */
function requirementLines(text: string): { text: string; line: number }[] {
  const lines: { text: string; line: number }[] = [];
  const keep = (joined: string, line: number) => {
    const kept = joined.replace(/(^|\s+)#.*$/, '').trim();
    if (kept) lines.push({ text: kept, line });
  };
  let joined: string | null = null;
  let first = 0;
  // Python's splitlines also ends a line at the file, group and record separators, read here as a line separator.
  const physical = ['\x1c', '\x1d', '\x1e']
    .reduce((all, separator) => all.replaceAll(separator, '\u2028'), text)
    .split(/\r\n|[\n\r\v\f\x85\u2028\u2029]/);
  for (const [index, raw] of physical.entries()) {
    const comment = /^\s*#/.test(raw);
    if (!raw.endsWith('\\') || comment) {
      const part = comment ? ` ${raw}` : raw;
      if (joined === null) keep(part, index + 1);
      else keep(`${joined}${part}`, first);
      joined = null;
    } else {
      if (joined === null) [joined, first] = ['', index + 1];
      joined += raw.replace(/^\\+|\\+$/g, '');
    }
  }
  if (joined !== null) keep(joined, first);
  return lines;
}

/**
 * One requirement of a hashed requirements file, read left to right in one pass: `name[extras]==version`, a public
 * version, then optional environment markers after `;`, then one or more sha256 hashes, and nothing else. What it pins,
 * and the line rebuilt from those parts alone, so no option, include, path, URL or variable of the file's reaches pip;
 * null for any other line. A quoted marker string holds no space before a `-`, where pip would start reading options.
 */
function hashedRequirement(
  line: string,
): { pin: string; rebuilt: string } | null {
  let at = 0;
  const read = (pattern: RegExp): RegExpExecArray | null => {
    pattern.lastIndex = at;
    const match = pattern.exec(line);
    if (match) at = pattern.lastIndex;
    return match;
  };
  const space = () => read(SPACES)![0].length > 0;

  const name = read(PYTHON_NAME)?.[0];
  if (name === undefined) return null;
  space();
  const extras: string[] = [];
  if (line[at] === '[') {
    for (;;) {
      at++;
      space();
      const extra = read(PYTHON_NAME)?.[0];
      if (extra === undefined) return null;
      extras.push(extra);
      space();
      if (line[at] !== ',') break;
    }
    if (line[at] !== ']') return null;
    at++;
    space();
  }
  if (!line.startsWith('==', at)) return null;
  at += 2;
  space();
  const version = read(VERSION_WORD)?.[0];
  if (version === undefined || !PUBLIC_VERSION_ONLY.test(version)) return null;
  space();

  // Markers: comparisons of environment names and quoted strings, joined by `and` and `or`, in parentheses or not.
  const marker: string[] = [];
  if (line[at] === ';') {
    at++;
    let expect: 'left' | 'operator' | 'in' | 'right' | 'joiner' = 'left';
    let depth = 0;
    for (;;) {
      space();
      if (at >= line.length || line.startsWith('--hash', at)) break;
      const token = read(MARKER_TOKEN)?.[0];
      if (token === undefined) return null;
      const quoted = token[0] === '"' || token[0] === "'";
      if (quoted && /\s-/.test(token)) return null;
      if (token === '(' && expect === 'left') depth++;
      else if (token === ')' && expect === 'joiner' && depth > 0) depth--;
      else if ((token === 'and' || token === 'or') && expect === 'joiner')
        expect = 'left';
      else if (token === 'not' && expect === 'operator') expect = 'in';
      else if (
        (token === 'in' && (expect === 'operator' || expect === 'in')) ||
        (/^[=!<>~]/.test(token) && expect === 'operator')
      )
        expect = 'right';
      else if (
        (quoted || /^[A-Za-z_]/.test(token)) &&
        !['and', 'or', 'not', 'in'].includes(token) &&
        (expect === 'left' || expect === 'right')
      )
        expect = expect === 'left' ? 'operator' : 'joiner';
      else return null;
      marker.push(token);
    }
    if (expect !== 'joiner' || depth !== 0) return null;
  }

  const hashes: string[] = [];
  while (at < line.length) {
    if (!/\s/.test(line[at - 1] ?? '')) return null;
    const hash = read(HASH_OPTION)?.[1];
    if (hash === undefined) return null;
    hashes.push(`--hash=sha256:${hash}`);
    space();
  }
  if (!hashes.length) return null;
  return {
    pin: `${normalizedName(name)}==${version.toLowerCase()}`,
    rebuilt: [
      `${name}${extras.length ? `[${extras.join(',')}]` : ''}==${version}`,
      ...(marker.length ? [';', ...marker] : []),
      ...hashes,
    ].join(' '),
  };
}

/**
 * A hashed requirements file read line by line: what its requirements pin, and the file as pip gets it, each
 * requirement rebuilt from its parts; or the number of the first line that isn't a hashed requirement.
 */
function readHashedRequirements(
  text: string,
): { pins: Set<string>; rebuilt: string } | { line: number } {
  const pins = new Set<string>();
  let rebuilt = '';
  for (const { text: line, line: number } of requirementLines(text)) {
    const requirement = hashedRequirement(line);
    if (requirement === null) return { line: number };
    pins.add(requirement.pin);
    rebuilt += `${requirement.rebuilt}\n`;
  }
  return { pins, rebuilt };
}

/**
 * The app's requirements.txt as its lock, when it has hashes: every line must be a hashed requirement, and pip gets only
 * those, rebuilt. Null for a file with none. A line the check refuses is named by its number alone, so nothing written
 * in it, a credential included, is kept.
 */
function hashedLock(text: string | null) {
  if (
    text === null ||
    !requirementLines(text).some((line) => /(^|\s)--hash\b/.test(line.text))
  )
    return null;
  const read = readHashedRequirements(text);
  return 'line' in read
    ? refuse(
        `requirements.txt line ${read.line} isn't only a pinned requirement with its markers and --hash=sha256 values, so the check can't reinstall from it.`,
      )
    : read;
}

/**
 * The number of the first line of a requirements file pip can't install frozen: every requirement must be pinned with
 * `==` to a public version and carry its sha256 hashes, with nothing but extras and markers besides, so
 * `--require-hashes` holds. Undefined when there is none.
 */
export function unhashedRequirement(text: string): number | undefined {
  const read = readHashedRequirements(text);
  return 'line' in read ? read.line : undefined;
}

/** A Python package name as indexes compare it (PEP 503). */
function normalizedName(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

/**
 * A dist-info directory's name: the package's escaped name, starting with a letter or digit, then its version as a
 * normalized public PEP 440 version, which a release on PyPI has. Nothing else reads as a pin, so no pin reaches pip
 * as an option, a local version or a path to an archive.
 */
const DIST_INFO = new RegExp(
  `^([A-Za-z0-9][A-Za-z0-9_.]*)-(${PUBLIC_VERSION})\\.dist-info$`,
);
/** The app's own directory, which a project installed into its own .venv points at. */
const APP_URL = 'file:///work/app';

/** How the Python packages install, from one of the sources; null when there are none to install. */
type PythonPlan = {
  source: PythonSource;
  unlocked: string[];
  requirements: string | null;
  declared: DeclaredPackage[];
} | null;

const pythonInstall = (plan: PythonPlan) => ({
  python: plan?.source ?? null,
  pythonUnlocked: plan?.unlocked ?? [],
  pythonRequirements: plan?.requirements ?? null,
  pythonDeclared: plan?.declared ?? [],
});

/**
 * Where the verifier reinstalls Python packages from: uv.lock, else the app's requirements.txt when it has hashes, else
 * the test app's own lock. Null when the agent left no .venv, unless the test app came with one, which the check runs
 * in: that agent installed its packages somewhere else. Every package the agent's .venv held must be
 * pinned in uv.lock or requirements.txt; one the test app's lock doesn't pin, or pins at another version, is
 * `unlocked`, as `name==version` at the version the .venv held, which the verifier installs from PyPI. Over the test
 * app's lock, all the app lists is `declared`, since the agent may have installed it outside: pip leaves what
 * already meets every range, and adds the rest. A package
 * installed from a URL, a path or version control, the app installed as a package, a package no lockfile pins, or a
 * requirements.txt with hashes and any line but a hashed requirement refuses.
 */
function pythonPlan(
  tree: TreeManifests,
  starterLock: string | null,
  declared: DeclaredRead,
): PythonPlan {
  const installed =
    venvPackages(tree.pythonPackages) ?? (starterLock === null ? null : []);
  if (installed === null) return null;
  let pins: Set<string>;
  let source: PythonSource;
  let requirements: string | null = null;
  const hashed = tree.uvLock === null && hashedLock(tree.requirements);
  if (tree.uvLock !== null) {
    pins = uvLockPins(tree.uvLock);
    source = 'uv.lock';
  } else if (hashed) {
    ({ pins, rebuilt: requirements } = hashed);
    source = 'requirements.txt';
  } else if (starterLock !== null) {
    const read = readHashedRequirements(starterLock);
    if ('line' in read) return refuse(`the test app's own lock can't be read.`);
    pins = read.pins;
    source = 'starter';
  } else {
    const first = installed[0];
    if (first)
      refuse(
        `${shown(normalizedName(first.name))} in the agent's .venv isn't pinned in uv.lock or a hashed requirements.txt, so the check can't show it comes from the public registry.`,
      );
    return null;
  }
  const unlocked: string[] = [];
  for (const { name, version } of installed) {
    const pin = `${normalizedName(name)}==${version.toLowerCase()}`;
    if (pins.has(pin)) continue;
    if (source !== 'starter')
      refuse(
        `${shown(normalizedName(name))} in the agent's .venv isn't pinned in ${source}, so the check can't show it comes from the public registry.`,
      );
    unlocked.push(pin);
  }
  if (source !== 'starter')
    return { source, unlocked, requirements, declared: [] };
  if ('refused' in declared) return refuse(declared.refused);
  return { source, unlocked, requirements, declared };
}

/** Where an app that started empty reinstalls its Python packages from; null when it needs none. */
function createdPythonPlan(
  tree: TreeManifests,
  sharedPackages: string,
  declared: DeclaredPackage[],
): PythonPlan {
  let source: PythonSource = 'pypi';
  let pins = new Set<string>();
  let requirements: string | null = null;
  const hashed = tree.uvLock === null && hashedLock(tree.requirements);
  if (tree.uvLock !== null) {
    pins = uvLockPins(tree.uvLock);
    source = 'uv.lock';
  } else if (hashed) {
    ({ pins, rebuilt: requirements } = hashed);
    source = 'requirements.txt';
  }
  // Each name once: a virtual environment's version over the shared Python's.
  const had = new Map<string, string>();
  for (const { name, version } of [
    ...(venvPackages(tree.pythonPackages) ?? []),
    ...(venvPackages(sharedPackages, "the sandbox's Python") ?? []),
  ])
    if (!had.has(normalizedName(name)))
      had.set(normalizedName(name), version.toLowerCase());
  const locked = new Set([...pins].map((pin) => pin.split('==')[0]!));
  const unlocked = [...had]
    .map(([name, version]) => `${name}==${version}`)
    .filter((pin) => !pins.has(pin));
  const wanted = declared.filter(
    ({ name }) => !had.has(name) && !locked.has(name),
  );
  return source === 'pypi' && !unlocked.length && !wanted.length
    ? null
    : { source, unlocked, requirements, declared: wanted };
}

/** The packages a Python environment of the agent's held, but pip, which every one comes with; null with none. */
function venvPackages(
  listing: string | null,
  where = "the agent's .venv",
): { name: string; version: string }[] | null {
  if (listing === null) return null;
  const packages: { name: string; version: string }[] = [];
  for (const line of listing.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t');
    const dir = tab < 0 ? line : line.slice(0, tab);
    const directUrl = tab < 0 ? '' : line.slice(tab + 1).trim();
    const match = DIST_INFO.exec(dir);
    if (!match) return refuse(`${shown(dir)} in ${where} can't be read.`);
    const [, name, version] = match;
    // The shared Python's own pip was installed from a file.
    if (where !== "the agent's .venv" && normalizedName(name!) === 'pip')
      continue;
    if (directUrl) {
      const record = parseJson(directUrl, `${name}'s direct_url.json`);
      if (isObject(record) && record.url === APP_URL)
        return refuse(APP_AS_PACKAGE);
      return outsideRegistry(normalizedName(name!), where);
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
