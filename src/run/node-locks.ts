/**
 * ABOUTME: The verifier's registry rule for an app locked with pnpm or Yarn: every package in pnpm-lock.yaml or
 * yarn.lock must come from the public npm registry, the app must be its only workspace, and the app's pnpm and Yarn
 * settings must stay inside short allowlists, so no setting fetches from elsewhere, patches a package or loads the
 * app's own code into the install. A lock written with a pnpmfile, a yarn.lock line not spelled as Yarn writes it, Yarn
 * Plug'n'Play, and a packageManager that isn't a plain Yarn release or doesn't match the lock's Yarn refuse too.
 */
import { parse as parseYaml } from 'yaml';

import {
  isObject,
  notAllowed,
  NPM_NAME,
  NPM_REGISTRY_HOST,
  onHost,
  outsideRegistry,
  PLAIN_VERSION,
  refuse,
  unknownSetting,
} from './source-rules';

/** Yarn's own mirror of the npm registry, which Yarn's lockfiles name. */
const YARN_REGISTRY_HOST = 'registry.yarnpkg.com';

/** How pnpm reinstalls: the packages the app lets build, by name, whose install scripts it reruns. */
export interface PnpmPlan {
  manager: 'pnpm';
  rebuild: string[];
}

/** How Yarn reinstalls: classic Yarn 1 or Yarn 2 and later (`berry`), whose lockfiles differ. */
export interface YarnPlan {
  manager: 'yarn';
  berry: boolean;
}

function parseYamlOrRefuse(text: string, file: string): unknown {
  try {
    return parseYaml(text);
  } catch {
    return refuse(`${file} can't be read.`);
  }
}

/**
 * pnpm settings, in package.json's `pnpm` or in pnpm-workspace.yaml, that change neither where packages come from nor
 * what runs at install. Any other setting refuses: patchedDependencies patches a package, packageExtensions rewrites
 * one, and a pnpmfile setting loads the app's code.
 */
const PNPM_SETTINGS = [
  'packages',
  'onlyBuiltDependencies',
  'ignoredBuiltDependencies',
  'neverBuiltDependencies',
  'catalog',
  'catalogs',
  'overrides',
  'peerDependencyRules',
  'allowedDeprecatedVersions',
  'shamefullyHoist',
  'autoInstallPeers',
  'strictPeerDependencies',
  'publicHoistPattern',
  'hoistPattern',
  'nodeLinker',
];

/** The packages `settings` lets build, after checking every setting is allowed. */
function pnpmSettings(settings: unknown, file: string): string[] {
  if (settings === undefined || settings === null) return [];
  if (!isObject(settings)) return refuse(`${file} can't be read.`);
  for (const key of Object.keys(settings))
    if (!PNPM_SETTINGS.includes(key)) unknownSetting(file);
  if (
    settings.nodeLinker !== undefined &&
    settings.nodeLinker !== 'isolated' &&
    settings.nodeLinker !== 'hoisted'
  )
    notAllowed('nodeLinker', file);
  const built = settings.onlyBuiltDependencies;
  if (built === undefined) return [];
  if (!Array.isArray(built) || !built.every((name) => typeof name === 'string'))
    return refuse(`${file} can't be read.`);
  return built;
}

const DEPENDENCY_FIELDS = [
  'dependencies',
  'devDependencies',
  'optionalDependencies',
];
const REGISTRY_NAME = new RegExp(`^${NPM_NAME}$`, 'i');

/**
 * The plan for an app locked with pnpm-lock.yaml (`text`, pnpm 9's format, which pnpm 10 installs frozen): the app is
 * its only importer, each package resolves to the public registry by its integrity alone or by a tarball there, and
 * no dependency is patched. `manifest` is package.json and `workspace` pnpm-workspace.yaml, null when absent; the
 * packages either lets build, and the lock holds, are rebuilt by name.
 */
export function pnpmPlan(
  text: string,
  manifest: Record<string, unknown>,
  workspace: string | null,
): PnpmPlan {
  const file = 'pnpm-lock.yaml';
  const lock = parseYamlOrRefuse(text, file);
  if (!isObject(lock) || lock.lockfileVersion !== '9.0')
    return refuse(`${file} can't be read.`);
  if (lock.patchedDependencies !== undefined)
    notAllowed('patchedDependencies', file);
  // pnpm records a pnpmfile's checksum, and its frozen install refuses a lock whose pnpmfile it doesn't read.
  if (lock.pnpmfileChecksum !== undefined)
    refuse("this app has a pnpmfile, whose code the check doesn't run.");
  if (!isObject(lock.importers)) return refuse(`${file} can't be read.`);
  for (const [importer, entry] of Object.entries(lock.importers)) {
    if (importer !== '.') outsideRegistry(importer, file);
    if (!isObject(entry)) return refuse(`${file} can't be read.`);
    for (const field of DEPENDENCY_FIELDS) {
      const dependencies = entry[field] ?? {};
      if (!isObject(dependencies)) return refuse(`${file} can't be read.`);
      for (const [name, dependency] of Object.entries(dependencies)) {
        const version = isObject(dependency) ? dependency.version : undefined;
        if (typeof version !== 'string')
          return refuse(`${file} can't be read.`);
        if (/^(link|file|workspace):/.test(version))
          outsideRegistry(name, file);
      }
    }
  }
  const packages = lock.packages ?? {};
  if (!isObject(packages)) return refuse(`${file} can't be read.`);
  const names = new Set<string>();
  for (const [key, entry] of Object.entries(packages)) {
    const at = key.lastIndexOf('@');
    const name = at > 0 ? key.slice(0, at) : key;
    const resolution = isObject(entry) ? entry.resolution : undefined;
    if (!isObject(resolution) || typeof resolution.integrity !== 'string')
      return outsideRegistry(name, file);
    const extra = Object.keys(resolution).filter((k) => k !== 'integrity');
    if (
      extra.some((k) => k !== 'tarball') ||
      (resolution.tarball !== undefined &&
        !onHost(resolution.tarball, [NPM_REGISTRY_HOST]))
    )
      outsideRegistry(name, file);
    names.add(name);
  }
  const built = [
    ...pnpmSettings(manifest.pnpm, 'package.json'),
    ...(workspace === null
      ? []
      : pnpmSettings(
          parseYamlOrRefuse(workspace, 'pnpm-workspace.yaml'),
          'pnpm-workspace.yaml',
        )),
  ];
  const rebuild = [...new Set(built)].filter(
    (name) => REGISTRY_NAME.test(name) && names.has(name),
  );
  return { manager: 'pnpm', rebuild: rebuild.sort() };
}

/** Classic Yarn's .yarnrc settings that change neither where packages come from nor what runs. */
const YARNRC_ALLOWED = [
  // Ignored at reinstall and in the check's steps: Yarn never hands over to a copy the app points at.
  'yarn-path',
  'registry',
  'lastUpdateCheck',
  'network-timeout',
  'save-prefix',
  'disable-self-update-check',
  'ignore-engines',
];

/** Yarn 2 and later's .yarnrc.yml settings that change neither where packages come from nor what runs. */
const YARNRC_YML_ALLOWED = [
  'nodeLinker',
  // Ignored at reinstall and in the check's steps: Yarn never hands over to a copy the app points at.
  'yarnPath',
  'enableTelemetry',
  'enableGlobalCache',
  'compressionLevel',
  'npmRegistryServer',
  'enableImmutableInstalls',
];

const PUBLIC_REGISTRY =
  /^"?https:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?"?$/;

const yarnRegistry = (file: string) =>
  refuse(
    `${file} sets a registry, so the check can't reinstall from the public registry.`,
  );

function yarnrcAllowed(text: string): void {
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [key = '', ...rest] = line.split(/\s+/);
    const name = key.replace(/^"|"$/g, '');
    if (!YARNRC_ALLOWED.includes(name)) unknownSetting('.yarnrc', index + 1);
    if (name === 'registry' && !PUBLIC_REGISTRY.test(rest.join(' ')))
      yarnRegistry('.yarnrc');
  }
}

function yarnrcYmlAllowed(text: string | null): void {
  const file = '.yarnrc.yml';
  const config = text === null ? {} : (parseYamlOrRefuse(text, file) ?? {});
  if (!isObject(config)) return refuse(`${file} can't be read.`);
  for (const key of Object.keys(config))
    if (!YARNRC_YML_ALLOWED.includes(key)) unknownSetting(file);
  // Plug'n'Play is Yarn's default layout; Yarn's pnpm-style layout refuses too, as a setting.
  if (config.nodeLinker === undefined || config.nodeLinker === 'pnp')
    refuse(
      "this app installs with Yarn Plug'n'Play, which the check doesn't reinstall.",
    );
  if (config.nodeLinker !== 'node-modules') notAllowed('nodeLinker', file);
  if (
    config.npmRegistryServer !== undefined &&
    !PUBLIC_REGISTRY.test(String(config.npmRegistryServer))
  )
    yarnRegistry(file);
}

/** A classic yarn.lock entry's package name, from the first descriptor of its header line. */
function classicName(header: string): string {
  const first = header
    .replace(/:$/, '')
    .split(',')[0]!
    .trim()
    .replace(/^"|"$/g, '');
  const at = first.lastIndexOf('@');
  return at > 0 ? first.slice(0, at) : first;
}

/** A key or value as Yarn 1 writes it: quoted, or bare with no space or quote. */
const CLASSIC_WORD = String.raw`(?:"[^"]*"|[^\s"]+)`;
/** The lines Yarn 1 writes, each spelled exactly so; Yarn's own parser reads other spellings this check wouldn't. */
const CLASSIC_LINE = {
  header: new RegExp(`^${CLASSIC_WORD}(?:, ${CLASSIC_WORD})*:$`),
  field: new RegExp(`^ {2}(?:version|uid|integrity) ${CLASSIC_WORD}$`),
  resolved: /^ {2}resolved "([^"]+)"$/,
  group: /^ {2}(?:dependencies|optionalDependencies):$/,
  dependency: new RegExp(`^ {4}${CLASSIC_WORD} ${CLASSIC_WORD}$`),
};

/**
 * Checks a Yarn 1 lockfile: every entry resolved, once, to a tarball on the public registry or Yarn's mirror of it. A
 * line not spelled as Yarn 1 writes it refuses, as Yarn's parser may read it as a second address.
 */
function classicLock(text: string): void {
  const file = 'yarn.lock';
  let name: string | null = null;
  let resolved = false;
  const close = () => {
    if (name !== null && !resolved) outsideRegistry(name, file);
  };
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    if (CLASSIC_LINE.header.test(line)) {
      close();
      name = classicName(line);
      resolved = false;
      continue;
    }
    const address = CLASSIC_LINE.resolved.exec(line);
    if (address && name !== null && !resolved) {
      if (
        !onHost(address[1]!.split('#')[0], [
          NPM_REGISTRY_HOST,
          YARN_REGISTRY_HOST,
        ])
      )
        outsideRegistry(name, file);
      resolved = true;
      continue;
    }
    if (
      name === null ||
      address ||
      !(
        CLASSIC_LINE.field.test(line) ||
        CLASSIC_LINE.group.test(line) ||
        CLASSIC_LINE.dependency.test(line)
      )
    )
      refuse(`${file} can't be read.`);
  }
  close();
}

/**
 * Checks a Yarn 2 and later lockfile: the app is its only workspace, and every other package resolves to an npm
 * registry version, or to the patch Yarn itself ships for one (`builtin<compat/...>`).
 */
function berryLock(text: string): void {
  const file = 'yarn.lock';
  const lock = parseYamlOrRefuse(text, file);
  if (!isObject(lock)) return refuse(`${file} can't be read.`);
  for (const [key, entry] of Object.entries(lock)) {
    if (key === '__metadata') continue;
    const resolution = isObject(entry) ? entry.resolution : undefined;
    if (typeof resolution !== 'string') return refuse(`${file} can't be read.`);
    const at = resolution.indexOf('@', 1);
    const name = at > 0 ? resolution.slice(0, at) : resolution;
    const reference = at > 0 ? resolution.slice(at + 1) : '';
    const registry =
      reference.startsWith('npm:') && PLAIN_VERSION.test(reference.slice(4));
    const patched = reference.startsWith(`patch:${name}@npm%3A`)
      ? reference.slice(`patch:${name}@npm%3A`.length)
      : '';
    const hash = patched.indexOf('#');
    const builtinPatch =
      hash > 0 &&
      PLAIN_VERSION.test(patched.slice(0, hash)) &&
      /^#(optional!)?builtin<compat\/[\w-]+>(::|$)/.test(patched.slice(hash));
    if (!registry && !builtinPatch && reference !== 'workspace:.')
      outsideRegistry(name, file);
  }
}

/** A packageManager naming a Yarn release, its major version first, with Corepack's optional hash. */
const YARN_RELEASE =
  /^yarn@(\d+)\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?:\+[0-9A-Za-z.]+)?$/;

/**
 * The plan for an app locked with yarn.lock (`text`): Yarn 1's format or, with a `__metadata` section, Yarn 2 and
 * later's, which must install into node_modules. `manifest` is package.json; `yarnrc` and `yarnrcYml` are the app's
 * Yarn settings, null when absent.
 */
export function yarnPlan(
  text: string,
  manifest: Record<string, unknown>,
  yarnrc: string | null,
  yarnrcYml: string | null,
): YarnPlan {
  const { packageManager, workspaces } = manifest;
  const release =
    typeof packageManager === 'string'
      ? YARN_RELEASE.exec(packageManager)
      : null;
  if (packageManager !== undefined && !release)
    notAllowed('packageManager', 'package.json');
  if (workspaces !== undefined) notAllowed('workspaces', 'package.json');
  if (yarnrc !== null) yarnrcAllowed(yarnrc);
  const berry = /^__metadata:/m.test(text);
  // Corepack runs the Yarn packageManager names, Yarn 1 when it names none; Yarn 1 ignores Yarn 2's install flags.
  if (berry !== Number(release?.[1] ?? 1) >= 2)
    refuse(
      "package.json's packageManager doesn't name the Yarn that wrote yarn.lock.",
    );
  if (berry) {
    yarnrcYmlAllowed(yarnrcYml);
    berryLock(text);
  } else classicLock(text);
  return { manager: 'yarn', berry };
}
