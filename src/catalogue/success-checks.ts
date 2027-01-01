/**
 * ABOUTME: The default success check of each test app, by environment slug: the build or import steps that run on the
 * untouched app before the agent starts and on the tree it leaves, and the files those steps depend on. Kept apart
 * from the environment definitions, which are hashed whole into their fingerprints, so adding or changing a check
 * never moves a fingerprint. A test app that starts empty has the check of what its agent created, whatever its slug;
 * any other with no entry has no default check.
 */
import { CREATED_WORK_PATH } from './created-work';
import { findEnvironment, type EnvironmentDefinition } from './environments';

/** Which kind of failure a failing step is recorded as (`failure_kind`). */
export type SuccessCheckStepKind = 'build' | 'typecheck' | 'other';

/** One step: a bash command run from the app's root. Each runs only when the steps before it passed. */
export interface SuccessCheckStep {
  kind: SuccessCheckStepKind;
  command: string;
}

/**
 * A file the check depends on, hashed before the agent starts and after it exits. `key` names one top-level JSON
 * member and its child (`scripts.build`), so only the manifest script the check calls is hashed, not the whole
 * manifest the agent's install legitimately edits. An absent file or member hashes as absent.
 */
export interface SuccessCheckDependency {
  path: string;
  key?: string;
}

export interface DefaultSuccessCheck {
  steps: SuccessCheckStep[];
  dependsOn: SuccessCheckDependency[];
}

/** The whole default check's time limit, every step included, recorded on the check's row. */
export const SUCCESS_CHECK_LIMIT_SEC = 300;

/**
 * The customer's check command's own time limit, recorded on the row, unless the setup sets a shorter one; the setup
 * may set none longer, so two attempts of a `use` run still finish inside the abandoned-run window.
 */
export const CUSTOM_CHECK_LIMIT_SEC = 300;

/** The shortest time limit a setup may set for its command. */
export const CUSTOM_CHECK_MIN_LIMIT_SEC = 10;

/** The longest check command a setup may hold, in characters. */
export const CUSTOM_CHECK_COMMAND_MAX = 1000;

/**
 * The check runner's version, recorded on each row. Raise it only when a verdict can change: DevTune then asks for new
 * runs of the failed Integrate results an earlier version judged.
 */
export const SUCCESS_CHECK_VERSION = 'default-5';

/** The JavaScript files a syntax check reads: everything outside dependencies, git and build output. */
const JS_FILES = String.raw`find . \( -path ./node_modules -o -path ./.git -o -path ./.next -o -path ./.venv \) -prune -o -type f \( -name '*.js' -o -name '*.mjs' -o -name '*.cjs' \) -print0`;

const NEXT_BUILD: DefaultSuccessCheck = {
  // `next build` runs the framework's typecheck, so there is no second tsc step. `npm run build` also runs the
  // manifest's prebuild and postbuild scripts, so an edit of one can end the check too.
  steps: [{ kind: 'build', command: 'npm run build' }],
  dependsOn: [
    { path: 'package.json', key: 'scripts.prebuild' },
    { path: 'package.json', key: 'scripts.build' },
    { path: 'package.json', key: 'scripts.postbuild' },
    { path: 'next.config.ts' },
    { path: 'next.config.js' },
    { path: 'next.config.mjs' },
    { path: 'tsconfig.json' },
  ],
};

/**
 * A Vite-based app's check: the build its manifest names, then `typecheck`, a framework binary run directly, so no
 * manifest script is part of it. `tsconfig.json` is hashed because the typecheck reads it (and TanStack Start's build
 * resolves its paths).
 */
function viteBuild(
  typecheck: string,
  frameworkConfig: SuccessCheckDependency[] = [],
): DefaultSuccessCheck {
  return {
    steps: [
      { kind: 'build', command: 'npm run build' },
      { kind: 'typecheck', command: typecheck },
    ],
    dependsOn: [
      { path: 'package.json', key: 'scripts.prebuild' },
      { path: 'package.json', key: 'scripts.build' },
      { path: 'package.json', key: 'scripts.postbuild' },
      ...['js', 'mjs', 'ts', 'cjs', 'mts', 'cts'].map((ext) => ({
        path: `vite.config.${ext}`,
      })),
      { path: 'tsconfig.json' },
      ...frameworkConfig,
    ],
  };
}

const FASTAPI_IMPORT: DefaultSuccessCheck = {
  steps: [
    {
      kind: 'build',
      command: String.raw`.venv/bin/python -m compileall -q -x '(^|/)(\.venv|\.git)(/|$)' .`,
    },
    // What the reinstall left of the packages the app lists (`NOT_ON_PYPI`), which nobody could install.
    {
      kind: 'other',
      command: `.venv/bin/python -c 'import json, os; path = ".venv/not-on-pypi.json"; gone = json.load(open(path)) if os.path.exists(path) else []; [print("error: PyPI has no", p["name"], p.get("version", "")) for p in gone]; raise SystemExit(bool(gone))'`,
    },
    {
      kind: 'other',
      command: `.venv/bin/python -c 'import main, os; os._exit(0)'`,
    },
  ],
  dependsOn: [],
};

/**
 * The check of an app that started empty, in the script's two steps: `files` checks the Python, JavaScript and TypeScript
 * files of an agent that created no web app, and `app` builds the one web app it did. The number is what the steps
 * measure: a change to that raises it, which changes the check's digest and no other test app's.
 */
export const CREATED_WORK_CHECK: DefaultSuccessCheck = {
  steps: [
    { kind: 'other', command: `python3 -I ${CREATED_WORK_PATH} files 1` },
    { kind: 'build', command: `python3 -I ${CREATED_WORK_PATH} app 1` },
  ],
  dependsOn: [],
};

/** Whether `steps` are the check of an app that started empty, whose reinstall and reading differ from the others'. */
export const checksCreatedWork = (steps: readonly SuccessCheckStep[]) =>
  steps.some(({ command }) => command.includes(CREATED_WORK_PATH));

const RAILS_TEST_BOOT: DefaultSuccessCheck = {
  // Boots the test environment, which opens no database connection. check.sh sets CI, and the starter's test.rb
  // eager-loads under CI, so every autoloaded file, the routes and the initializers load.
  steps: [
    { kind: 'other', command: `RAILS_ENV=test bin/rails runner 'exit!(0)'` },
  ],
  dependsOn: [
    { path: 'bin/rails' },
    { path: 'config/boot.rb' },
    { path: 'config/application.rb' },
    { path: 'config/environment.rb' },
    { path: 'config/environments/test.rb' },
  ],
};

/**
 * The default checks of the test apps whose untouched starters pass them in the sandbox image. The Next.js variants
 * and the Vite-based TanStack Start and SvelteKit apps run their manifest's build, so its prebuild and postbuild scripts
 * and the framework's config are part of the check (SvelteKit's config is its Vite config; TanStack Start's router
 * also reads `tsr.config.json`). After checking syntax, the Express check loads `app.js` with `require` first so
 * CommonJS startup guards see a parent module. The `.` argument gives guards that resolve `process.argv[1]` an
 * existing path distinct from the app. Only a module graph with top-level await needs the import fallback.
 * Set exit code 13 before awaiting it because Node can exit with a pending promise when the event loop empties.
 * Only if loading fails does the catch remove `unhandledRejection` listeners before rethrowing the load error.
 * The starter listens in `bin/www`. The check runs no manifest script and lists no file dependencies.
 * Both FastAPI apps are compiled and their `main` imported, and both Rails apps booted in
 * the test environment, depending on the files that decide what the boot loads. Each import exits once the code has
 * loaded, so a connection pool, timer or thread it opens (Node's event loop, a Python non-daemon thread) does not hold
 * it to the time limit; an import that throws still fails.
 *
 * A framework config the check depends on is one an integration may legitimately edit (`next.config`, Vite's config,
 * Rails' `application.rb`), so an edit makes a run read `check_edited` only when it could have switched the check off
 * (`guard` in the runner).
 *
 * A test app that starts empty has no app until the agent writes one, so `defaultSuccessCheck` gives it
 * `CREATED_WORK_CHECK` from its definition rather than an entry here.
 */
export const DEFAULT_SUCCESS_CHECKS: Readonly<
  Record<string, DefaultSuccessCheck>
> = {
  nextjs: NEXT_BUILD,
  'nextjs-noinstr': NEXT_BUILD,
  'nextjs-supabase': NEXT_BUILD,
  'nextjs-github-actions': NEXT_BUILD,
  tanstack: viteBuild('node_modules/.bin/tsc --noEmit', [
    { path: 'tsr.config.json' },
  ]),
  sveltekit: viteBuild(
    'node_modules/.bin/svelte-kit sync && node_modules/.bin/svelte-check --tsconfig ./tsconfig.json',
  ),
  express: {
    steps: [
      { kind: 'build', command: `${JS_FILES} | xargs -0 -r -n 1 node --check` },
      {
        kind: 'other',
        command: `node -e "(async () => { try { require('./app.js') } catch (e) { if (e?.code !== 'ERR_REQUIRE_ASYNC_MODULE') throw e; process.exitCode = 13; await import('./app.js') } process.exit(0) })().catch((e) => { process.removeAllListeners('unhandledRejection'); throw e })" .`,
      },
    ],
    dependsOn: [],
  },
  fastapi: FASTAPI_IMPORT,
  rails: RAILS_TEST_BOOT,
  'fastapi-aws': FASTAPI_IMPORT,
  'rails-own-servers-eu': RAILS_TEST_BOOT,
};

/** Whether a test app has no files until its agent writes some; never a customer's own repository, which has theirs. */
export const startsEmpty = (
  environment: Pick<EnvironmentDefinition, 'projectState'> | null | undefined,
) => environment?.projectState === 'empty';

/** The check of the app a run of the test app `slug` starts from; null when it starts empty, or has none. */
export const starterSuccessCheck = (slug: string): DefaultSuccessCheck | null =>
  DEFAULT_SUCCESS_CHECKS[slug] ?? null;

/** The default check of the test app `slug`; null when it has none, which reads `not_configured`. */
export const defaultSuccessCheck = (slug: string): DefaultSuccessCheck | null =>
  starterSuccessCheck(slug) ??
  (startsEmpty(findEnvironment(slug)) ? CREATED_WORK_CHECK : null);
