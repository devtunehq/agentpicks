/**
 * ABOUTME: Finds the one app an agent created from nothing in a sandbox, and says how to build it and serve it: with its
 * framework's own binary, never a manifest script, since the agent can write those.
 */
import { z } from 'zod/v3';

import { shellQuote } from '../assets/script';
import type { DefaultSuccessCheck } from '../catalogue/success-checks';
import type { Sandbox } from '../sandbox/provider';
import { withoutComments } from './comments';

/** The frameworks an app can be built with, each named as its package and its binary are. */
export type CreatedAppFramework = 'next' | 'astro' | 'nuxt' | 'vite';

/** An app under `/work/app`: `dir` is its folder from there, `.` for the root. */
export interface CreatedApp {
  dir: string;
  framework: CreatedAppFramework;
}

/** Frameworks an app has Vite underneath, so one of them names it whatever its manifest says of Vite. */
const OUTER = ['next', 'astro', 'nuxt'] as const;

/** Frameworks that also run on Vite but whose app `vite build` doesn't build. */
const OTHER_BUILDERS = [
  '@builder.io/qwik-city',
  '@qwik.dev/router',
  '@react-router/dev',
  '@remix-run/dev',
  'vinxi',
];

/** A config file's names, by the kinds of module it can be. */
const configFiles = (name: string) =>
  ['js', 'mjs', 'ts', 'cjs', 'mts', 'cts'].map(
    (extension) => `${name}.config.${extension}`,
  );

/** One of these beside a manifest that lists Vite says Vite builds an app there, rather than only running its tests. */
const VITE_APP_FILES = ['index.html', ...configFiles('vite')];

/** The largest manifest or config that is read, in bytes. */
export const CREATED_APP_FILE_BYTES = 256 * 1024;

/** The most manifests looked at; an agent that left more left no single app. */
const CREATED_APP_MANIFESTS = 50;

/**
 * Prints, as JSON, each file of `read` (its text, null when it isn't there, false when it is a symlink, sits behind one,
 * is not a plain file, is too large or is not UTF-8) and which paths of `exists` are files.
 */
const LOOK_PY = `import json, os, stat, sys
ROOT, LIMIT = "/work/app", ${CREATED_APP_FILE_BYTES}
asked = json.loads(sys.argv[1])

def read(path):
    at = ROOT
    for part in path.split("/"):
        at = os.path.join(at, part)
        if os.path.islink(at):
            return False
    try:
        file = os.open(at, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except (FileNotFoundError, NotADirectoryError):
        return None
    except OSError:
        return False
    with os.fdopen(file, "rb") as f:
        if not stat.S_ISREG(os.fstat(f.fileno()).st_mode):
            return False
        data = f.read(LIMIT + 1)
    try:
        return False if len(data) > LIMIT else data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return False

print(json.dumps({
    "read": [read(path) for path in asked["read"]],
    "exists": [path for path in asked["exists"] if os.path.isfile(os.path.join(ROOT, path))],
}))
`;

const lookSchema = z.object({
  read: z.array(z.union([z.string(), z.null(), z.literal(false)])),
  exists: z.array(z.string()),
});

/** What `LOOK_PY` prints for these paths, or null when it didn't answer for every one. */
async function look(
  box: Sandbox,
  asked: { read: string[]; exists: string[] },
): Promise<z.infer<typeof lookSchema> | null> {
  const { exitCode, stdout } = await box.exec(
    `python3 -I -c ${shellQuote(LOOK_PY)} ${shellQuote(JSON.stringify(asked))}`,
    { timeoutSec: 30 },
  );
  if (exitCode !== 0) return null;
  try {
    const answer = lookSchema.parse(JSON.parse(stdout));
    return answer.read.length === asked.read.length ? answer : null;
  } catch {
    return null;
  }
}

const packagesSchema = z.record(z.string(), z.unknown()).default({});
const manifestSchema = z.object({
  dependencies: packagesSchema,
  devDependencies: packagesSchema,
});

/** The packages a manifest lists for its own code, or null when it isn't a manifest. */
function listedPackages(text: string): Set<string> | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const manifest = manifestSchema.safeParse(json);
  return manifest.success
    ? new Set([
        ...Object.keys(manifest.data.dependencies),
        ...Object.keys(manifest.data.devDependencies),
      ])
    : null;
}

/** `folder/name`, from `/work/app`. */
const inside = (dir: string, name: string) =>
  dir === '.' ? name : `${dir}/${name}`;

/** Where a framework's binary is, from its app's folder. */
const binary = (framework: string) => `node_modules/.bin/${framework}`;

/** The folders of the manifests among `paths` that can hold the app, or null when one has a path no change can have. */
function manifestFolders(paths: readonly string[]): string[] | null {
  const folders = new Set<string>();
  for (const path of paths) {
    const parts = path.split('/');
    if (parts.at(-1) !== 'package.json') continue;
    // An absolute path starts with an empty part.
    if (parts.some((part) => /^\.{0,2}$/.test(part) || part.includes('\0')))
      return null;
    if (parts.length > 3 || parts.includes('node_modules')) continue;
    folders.add(parts.slice(0, -1).join('/') || '.');
  }
  return [...folders];
}

/** The apps among an agent's manifests, whether another tool builds one on Vite, and whether each framework is installed. */
interface CreatedApps {
  apps: CreatedApp[];
  otherBuilders: boolean;
  installed(app: CreatedApp): boolean;
}

/**
 * The apps among the files an agent changed, `changed` being their paths from `/work/app`: each `package.json` there or
 * up to two folders down that lists Next.js, Astro, Nuxt or Vite. Null when they can't be told: a path no change can
 * have, too many manifests, one that can't be read, since that could be another app, or one with two outer frameworks.
 * Throws when the sandbox doesn't answer, which says nothing about the agent's work.
 */
export async function readCreatedApps(
  box: Sandbox,
  changed: readonly string[],
): Promise<CreatedApps | null> {
  const folders = manifestFolders(changed);
  if (!folders || folders.length > CREATED_APP_MANIFESTS) return null;
  if (!folders.length)
    return { apps: [], otherBuilders: false, installed: () => false };
  const found = await look(box, {
    read: folders.map((dir) => inside(dir, 'package.json')),
    exists: folders.flatMap((dir) =>
      [...VITE_APP_FILES, ...[...OUTER, 'vite'].map(binary)].map((name) =>
        inside(dir, name),
      ),
    ),
  });
  if (!found) throw new Error('The sandbox did not say which app it holds');
  const holds = (dir: string, name: string) =>
    found.exists.includes(inside(dir, name));
  const apps: CreatedApp[] = [];
  let otherBuilders = false;
  for (const [i, dir] of folders.entries()) {
    const text = found.read[i]!;
    // The change can be that the manifest is gone.
    if (text === null) continue;
    const packages = text === false ? null : listedPackages(text);
    if (!packages) return null;
    const outer = OUTER.filter((name) => packages.has(name));
    if (outer.length > 1) return null;
    if (outer[0]) apps.push({ dir, framework: outer[0] });
    else if (OTHER_BUILDERS.some((name) => packages.has(name)))
      otherBuilders = true;
    else if (
      packages.has('vite') &&
      VITE_APP_FILES.some((name) => holds(dir, name))
    )
      apps.push({ dir, framework: 'vite' });
  }
  return {
    apps,
    otherBuilders,
    installed: (app) => holds(app.dir, binary(app.framework)),
  };
}

/**
 * The one app among the files an agent changed (`readCreatedApps`), with its framework installed beside it. `no_build`
 * when there is none, or more than one, or they can't be told.
 */
export async function findCreatedApp(
  box: Sandbox,
  changed: readonly string[],
): Promise<CreatedApp | 'no_build'> {
  const found = await readCreatedApps(box, changed);
  const [app, second] = found?.apps ?? [];
  return found && app && !second && found.installed(app) ? app : 'no_build';
}

/** `args` given to the app's own framework binary in its folder, as a command run from `/work/app`. */
const frameworkCommand = ({ dir, framework }: CreatedApp, args: string) =>
  // The leading `./` keeps a folder from reading as an option or being looked up in CDPATH.
  `cd ${shellQuote(`./${dir}`)} && ${binary(framework)} ${args}`;

/**
 * The app's build check, which `startSuccessCheck` runs from `/work/app`. It depends on no files: a created app has no
 * untouched copy to compare them with, so ask `hidesBuildErrors` before trusting a pass.
 */
export const createdAppCheck = (app: CreatedApp): DefaultSuccessCheck => ({
  steps: [
    {
      kind: 'build',
      command: frameworkCommand(app, 'build'),
    },
  ],
  dependsOn: [],
});

/** What each framework's dev server is given to serve on `port`. */
const SERVE: Record<CreatedAppFramework, (port: number) => string> = {
  next: (port) => `dev -p ${port}`,
  astro: (port) => `dev --port ${port}`,
  nuxt: (port) => `dev --port ${port}`,
  vite: (port) => `dev --port ${port} --strictPort`,
};

/** The command, run from `/work/app`, that serves the app on `port` with its framework's dev server. */
export const createdAppServe = (app: CreatedApp, port: number) =>
  frameworkCommand(app, SERVE[app.framework](port));

/** A Next.js setting that lets a build pass over type errors or lint errors, unless it is written as `false`, its default. */
const HIDES_ERRORS =
  /(?:ignoreBuildErrors|ignoreDuringBuilds)(?!["']?\s*:\s*false\b)/;

/** Whether a Next.js config's text, less its comments, turns build errors off. */
const configHidesErrors = (text: string) =>
  HIDES_ERRORS.test(
    withoutComments(
      'next.config.ts',
      text.split('\n').map((line) => ({ text: line, added: true })),
    ).join('\n'),
  );

/**
 * Whether the app's build can pass over errors its framework would stop on, so its pass proves nothing: a Next.js config
 * that sets `ignoreBuildErrors` or `ignoreDuringBuilds`. A config that can't be read counts as one that does. Settings
 * it takes from another file are not looked for.
 */
export async function hidesBuildErrors(
  box: Sandbox,
  { dir, framework }: CreatedApp,
): Promise<boolean> {
  if (framework !== 'next') return false;
  const configs = await look(box, {
    read: configFiles('next').map((name) => inside(dir, name)),
    exists: [],
  });
  return (
    !configs ||
    configs.read.some(
      (text) => text === false || (text !== null && configHidesErrors(text)),
    )
  );
}
