/**
 * ABOUTME: The commands a self-run's success check runs in a fresh verifier sandbox to check the agent's work: take
 * root's files back out of the other users' reach and make the users; once the agent's work tree is copied in, without
 * its dependency or build directories, import it for the step user; reinstall its dependencies, running none of the
 * agent's code, as a user the step user can't write over; and run the after phase from root, printing its result.
 */
import { CREATED_WORK_ENV } from '../catalogue/created-work';
import type { ReinstallPlan } from '../run/dependency-sources';
import { PYPI_INDEX } from '../run/dependency-sources';
import { ASK_PYPI_PY, NOT_ON_PYPI } from './ask-pypi';
import { UV_VERSION } from './environment-scripts';
import { SANDBOX_ROOT, shellQuote } from './script';
import { RUNTIME_PATH } from './static-scripts';
import { CHECK_ROOT, checkDir } from './success-check';

/** The unprivileged user the check's steps run as, owning the app's files but no dependency. */
export const CHECK_USER = 'agentpicks-check';
/** The user the dependencies are reinstalled as, owning them. */
export const DEPS_USER = 'agentpicks-deps';
/** Root's own directory the agent's work tree is copied into, which the other users can't read. */
export const VERIFY_ROOT = `${SANDBOX_ROOT}/verify`;
/** The agent's work tree as copied in, which only root reads: what a second verifier is given when the check failed. */
export const STAGED_APP = `${VERIFY_ROOT}/app`;
/** Where the gems the test app's own install didn't hold are installed, as GEM_HOME for the install and the steps. */
export const VERIFY_GEM_HOME = `${SANDBOX_ROOT}/verify-gems`;
/** An empty directory of root's, as Bundler's app config directory, so the app's own .bundle/config is never read. */
export const VERIFY_BUNDLE_CONFIG = `${SANDBOX_ROOT}/verify-bundle`;
/** The test app's own hashed Python lock, which setup lays down. */
export const STARTER_PYTHON_LOCK = `${SANDBOX_ROOT}/locks/requirements.lock`;
/** Where root writes the app's hashed requirements as the plan rebuilt them (`pythonRequirements`), for pip to read. */
export const APP_PYTHON_LOCK = `${SANDBOX_ROOT}/locks/app-requirements.txt`;

const APP = '/work/app';
/** A folder of the app's by its path from the app's root, `.` for the root itself. */
const folderOf = (dir: string) => (dir === '.' ? APP : `${APP}/${dir}`);
const home = (user: string) => `/home/${user}`;

/** Runs the rest of a command line as `user`, with only that user's group. */
const asUser = (user: string) =>
  `setpriv --reuid=${user} --regid=${user} --clear-groups --`;

/**
 * Run once setup.sh has finished in the verifier, before any byte of the agent's reaches it: setup.sh leaves the
 * runtimes, the check's scripts' directory and /work writable by every user, and some runtime files owned by a uid the
 * users made here would get, so root takes them back; then it makes the users, with no home yet, root's own directory
 * for the import, and an empty directory for Bundler's app config. The app directory is root's, writable by the step
 * user's group and sticky, so the step user can add its build output there but can't move or replace what it doesn't
 * own: the dependency directories.
 */
export const PREPARE_VERIFIER_COMMAND = [
  'set -e',
  // Node's tarball unpacks its files as uid 1001, which a user made here would get.
  `chown -R root:root ${SANDBOX_ROOT}`,
  `chmod -R go-w ${SANDBOX_ROOT}`,
  'chmod 755 /work',
  `rm -rf ${APP}`,
  ...[CHECK_USER, DEPS_USER].map(
    (user) =>
      `useradd --no-create-home --home-dir ${home(user)} --shell /bin/bash --user-group ${user}`,
  ),
  `mkdir -m 1775 ${APP}`,
  `chown root:${CHECK_USER} ${APP}`,
  `mkdir -m 700 ${VERIFY_ROOT}`,
  `mkdir -m 755 ${VERIFY_BUNDLE_CONFIG}`,
].join('\n');

/**
 * Imports the copied tree, which the host filtered on its way, into the app for the step user, and keeps the copy;
 * exits nonzero when it can't. Root archives every file, link and directory of the copy; the step user unpacks it, so
 * nothing in it lands outside what that user can write, and the app directory itself stays root's.
 */
export const IMPORT_TREE_COMMAND = [
  'set -o pipefail',
  `cd ${STAGED_APP} || exit 1`,
  `find . -mindepth 1 -print0 | tar --create --file=- --null --no-recursion --files-from=- | ${asUser(CHECK_USER)} tar --extract --file=- --no-same-owner --no-same-permissions --no-overwrite-dir --directory=${APP}`,
].join('\n');

/**
 * Prints which of the files the reinstall is decided from the imported tree has, one per line, and `link:<name>` for
 * one that is a symbolic link or sits under one, which a package manager would read from wherever it points.
 */
export const manifestsPresentCommand = (dir = '.') =>
  `cd ${dir === '.' ? APP : shellQuote(folderOf(dir))} && for f in package.json package-lock.json npm-shrinkwrap.json .npmrc pnpm-lock.yaml pnpm-workspace.yaml yarn.lock .yarnrc .yarnrc.yml bun.lock bun.lockb Gemfile Gemfile.lock .bundle/config uv.lock requirements.txt; do if [ -L "$f" ] || [ -L "$\{f%/*}" ]; then echo "link:$f"; elif [ -f "$f" ]; then echo "$f"; fi; done; true`;

/** Prints the app's uv.lock as JSON, parsed by the verifier's own Python; prints nothing when it can't. */
export const UV_LOCK_JSON_COMMAND = `cd / && ${SANDBOX_ROOT}/python/bin/python3 -I -c 'import json, sys, tomllib; print(json.dumps(tomllib.load(open(sys.argv[1], "rb"))))' ${APP}/uv.lock 2>/dev/null; true`;

/** The exit code of each reinstall step that failed, and the step a reason names. */
export const REINSTALL_FAILURES: Record<number, string> = {
  10: 'npm ci',
  11: 'npm rebuild',
  12: 'gem install',
  13: 'python3 -m venv',
  14: 'pip install',
  15: 'uv sync',
  16: 'pnpm install',
  17: 'pnpm rebuild',
  18: 'yarn install',
  19: "pip install of the packages the test app's lock doesn't pin",
  20: 'PyPI not answering',
  21: 'pip install of the packages the agent installed',
  22: "PyPI doesn't have a listed package or its version, and the app names another index",
};

/**
 * Settings that keep the app from choosing which package manager runs, for the reinstall and the check's steps alike:
 * Corepack reads no .corepack.env of the app's, which could point it at a Yarn the app planted; Yarn never hands over
 * to a copy the app's yarnPath or yarn-path points at; pnpm reads no pnpmfile of the app's (pnpm rebuild has no flag
 * for that) and runs as itself whatever version the app names.
 */
const PACKAGE_MANAGER_ENV: Record<string, string> = {
  COREPACK_ENV_FILE: '0',
  COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
  YARN_IGNORE_PATH: '1',
  npm_config_ignore_pnpmfile: 'true',
  npm_config_manage_package_manager_versions: 'false',
};

/** Settings for the steps when gems were reinstalled: the reinstalled gems on GEM_HOME, the app's Bundler config unread. */
const GEM_STEP_ENV = {
  GEM_HOME: VERIFY_GEM_HOME,
  BUNDLE_APP_CONFIG: VERIFY_BUNDLE_CONFIG,
};

/**
 * `ruby -e GEM_INSTALL_RB <name> <version> <platform> ...`: installs each gem Gemfile.lock pins into GEM_HOME from
 * rubygems.org alone, without its dependencies (the lock pins those too), in the variant for this machine's platform
 * (a native build when the lock has only the source gem), and skips one already installed. It never reads the app's
 * Gemfile, which is the agent's code. Exits 12 when an install fails.
 */
const GEM_INSTALL_RB = `ARGV.each_slice(3).group_by { |name, version, _| [name, version] }.each do |(name, version), variants|
  platforms = variants.map(&:last)
  pick = platforms.find { |p| p != "ruby" && Gem::Platform.match_gem?(Gem::Platform.new(p), name) } || (platforms.include?("ruby") ? "ruby" : nil)
  next unless pick
  next if Gem::Specification.find_all_by_name(name, "= #{version}").any? { |s| s.platform.to_s == Gem::Platform.new(pick).to_s }
  system("gem", "install", "--no-document", "--ignore-dependencies", "--clear-sources", "--source", "https://rubygems.org/", "--install-dir", ENV.fetch("GEM_HOME"), "--platform", pick, name, "-v", version) or exit 12
end`;

/**
 * Writes to `$HOME/rebuild.list`, NUL-separated, the path of each package under node_modules whose install scripts a
 * rebuild runs: one with a preinstall, install or postinstall script, or a binding.gyp, which npm builds by default.
 * Yarn records no such list in its lockfile, so the verifier reads it from what Yarn installed.
 */
const INSTALL_SCRIPTS_JS = `const fs = require("fs"), path = require("path"), found = [];
const visit = (dir) => {
  let manifest;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); } catch { return; }
  const scripts = manifest.scripts || {};
  if (scripts.preinstall || scripts.install || scripts.postinstall || fs.existsSync(path.join(dir, "binding.gyp"))) found.push("./" + dir);
  if (fs.existsSync(path.join(dir, "node_modules"))) walk(path.join(dir, "node_modules"));
};
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
    if (!entry.name.startsWith("@")) { visit(path.join(dir, entry.name)); continue; }
    for (const scoped of fs.readdirSync(path.join(dir, entry.name), { withFileTypes: true }))
      if (scoped.isDirectory()) visit(path.join(dir, entry.name, scoped.name));
  }
};
walk("node_modules");
fs.writeFileSync(process.env.HOME + "/rebuild.list", found.join("\\0"));`;

/**
 * The steps that reinstall the app's Node packages, none running a script of the app's or a file it points the
 * package manager at: npm ci, pnpm's frozen install without the app's pnpmfile, or Yarn's frozen install without the
 * app's yarnPath or .corepack.env, each with every install script off; then the install scripts of the packages that have
 * them, by a name or path no rebuild can read as the app itself. pnpm rebuilds only the packages the app lets build,
 * as its own install would. `scripts` false runs no install script at all, for a check that only looks for the packages.
 */
function nodeSteps(
  node: NonNullable<ReinstallPlan['node']>,
  scripts: boolean,
): string[] {
  const log = '>>"$HOME/install.log" 2>&1';
  const rebuild = (names: string[], tool: string, code: number) =>
    scripts && names.length
      ? [
          `${tool} rebuild ${names.map(shellQuote).join(' ')} ${log} || exit ${code}`,
        ]
      : [];
  switch (node.manager) {
    case 'npm':
      return [
        `npm ci --ignore-scripts --no-audit --no-fund ${log} || exit 10`,
        ...rebuild(node.rebuild, 'npm', 11),
      ];
    case 'pnpm':
      return [
        `pnpm install --frozen-lockfile --ignore-scripts ${log} || exit 16`,
        ...rebuild(node.rebuild, 'pnpm', 17),
      ];
    case 'yarn':
      return [
        `corepack yarn install ${node.berry ? '--immutable --mode=skip-build' : '--frozen-lockfile --ignore-scripts --non-interactive'} ${log} || exit 18`,
        ...(scripts
          ? [
              `node -e ${shellQuote(INSTALL_SCRIPTS_JS)} ${log} || exit 11`,
              `xargs -0 -r -a "$HOME/rebuild.list" npm rebuild ${log} || exit 11`,
            ]
          : []),
      ];
  }
}

/**
 * pip of the runtimes, installing wheels from PyPI into the app's .venv. It starts the .venv's own Python, which would
 * run each package's .pth file, so those are out of its sight while it works (`HIDE_PTH`, then `SHOW_PTH`).
 */
const RUNTIME_PIP = `python3 -I -m pip --python ${APP}/.venv/bin/python install --isolated --disable-pip-version-check --index-url ${PYPI_INDEX} --only-binary :all:`;
const HIDE_PTH = `find ${APP}/.venv -name '*.pth' -exec mv {} {}.held \\; || exit 14`;
const SHOW_PTH = `find ${APP}/.venv -name '*.pth.held' -exec sh -c 'mv -n "$1" "\${1%.held}"' _ {} \\; || exit 14`;

/**
 * Installs the packages the app only lists, with their dependencies, and leaves the .pth files hidden. One PyPI doesn't
 * have is left for the check to fail on (`NOT_ON_PYPI`). A PyPI that doesn't answer fails the reinstall, and so does an
 * app that names another index, which may have the package.
 */
function declaredSteps({ pythonDeclared }: ReinstallPlan): string[] {
  const log = '>>"$HOME/install.log" 2>&1';
  return pythonDeclared.length
    ? [
        `python3 -I -c ${shellQuote(ASK_PYPI_PY)} ${shellQuote(JSON.stringify(pythonDeclared))} declared.txt ${NOT_ON_PYPI} ${log} || exit $(($? == 22 ? 22 : 20))`,
        HIDE_PTH,
        `[ ! -s declared.txt ] || ${RUNTIME_PIP} -r declared.txt ${log} || exit 14`,
      ]
    : [];
}

/**
 * The Python packages of an app that started empty, installed into its new .venv as wheels from PyPI: from its uv.lock or
 * hashed requirements when it has one, then those the agent had at the versions it had, without their dependencies, as
 * the listing names each, then those only its project declares (`declaredSteps`). pip runs from the runtimes, since uv
 * takes the .venv's own away, in an empty folder of the user's. No installed package's code runs.
 */
function createdPythonSteps(plan: ReinstallPlan): string[] {
  const log = '>>"$HOME/install.log" 2>&1';
  return [
    'mkdir -p -m 700 "$HOME/pypi" && cd "$HOME/pypi" || exit 14',
    ...(plan.python === 'requirements.txt'
      ? [
          `${RUNTIME_PIP} --require-hashes -r ${APP_PYTHON_LOCK} ${log} || exit 14`,
        ]
      : []),
    ...(plan.pythonUnlocked.length
      ? [
          HIDE_PTH,
          `${RUNTIME_PIP} --no-deps -- ${plan.pythonUnlocked.map(shellQuote).join(' ')} ${log} || exit 21`,
        ]
      : []),
    ...declaredSteps(plan),
    SHOW_PTH,
  ];
}

/**
 * Root's own hold on the folders down to `dir`, the one an app that started empty has its Node packages in: each becomes
 * root's, writable by the step user's group and sticky, as the app's root is, so the step user can add its build output
 * there but can't move or replace the packages. Refuses a folder that is a link. Nothing of the agent's runs yet.
 */
function holdFolders(dir: string): string[] {
  const folders = dir === '.' ? [] : dir.split('/');
  return folders.map((_, i) => {
    const folder = shellQuote(folderOf(folders.slice(0, i + 1).join('/')));
    return `[ -d ${folder} ] && [ ! -L ${folder} ] && chown root:${CHECK_USER} ${folder} && chmod 1775 ${folder} || exit 9`;
  });
}

/**
 * Runs `steps` as `user` in a shell that reads no startup file, under `env -i` with only that user's home, the
 * runtimes on PATH and `extra`: nothing of root's.
 */
function runAs(user: string, extra: string[], steps: string[]): string {
  const env = [
    `HOME=${home(user)}`,
    `USER=${user}`,
    `LOGNAME=${user}`,
    'LANG=C.UTF-8',
    'TERM=dumb',
    `PATH=${RUNTIME_PATH}`,
    'CI=1',
    ...extra,
  ];
  return `${asUser(user)} env -i ${env.join(' ')} bash --noprofile --norc -c ${shellQuote(steps.join('\n'))}`;
}

/**
 * Reinstalls the tree's dependencies as a user the step user can't write over, in a shell that reads no startup file,
 * with only that user's home and no variable of root's, and runs none of the agent's code: the Node packages from the
 * app's lockfile (`nodeSteps`); the gems Gemfile.lock pins, from rubygems.org; and the Python packages into a new
 * .venv as wheels from PyPI, with uv from uv.lock or pip with the hashes from `APP_PYTHON_LOCK`, which the caller
 * writes first, or the test app's lock, then those the agent installed that the test app's lock doesn't pin, at the
 * versions its .venv held, and those the app only lists. Root creates the home and each dependency
 * directory first, so nothing in the tree can have planted a file there, and afterwards kills what the user left and
 * deletes its temporary files. node_modules then takes the step user's group
 * and the sticky bit, so a build can add its own output there, as SvelteKit's does, but can't move or replace a package.
 * Exits with the failing step's code from `REINSTALL_FAILURES`; 0 at once with nothing to reinstall.
 */
export function reinstallCommand(plan: ReinstallPlan): string {
  const steps: string[] = [];
  const dirs: string[] = [];
  const nodeDir = plan.created?.nodeDir ?? '.';
  const nodeApp = folderOf(nodeDir);
  const nodeModules =
    nodeDir === '.'
      ? `${APP}/node_modules`
      : shellQuote(`${nodeApp}/node_modules`);
  if (plan.node) {
    dirs.push(nodeModules);
    if (nodeDir !== '.') steps.push(`cd ${shellQuote(nodeApp)} || exit 9`);
    // The packages' own scripts can matter to a build, never to a check that looks for their files.
    steps.push(
      ...nodeSteps(plan.node, !plan.created || 'build' in plan.created.work),
    );
    if (nodeDir !== '.') steps.push(`cd ${APP} || exit 9`);
  }
  if (plan.gems?.length) {
    dirs.push(VERIFY_GEM_HOME);
    const args = plan.gems.flatMap(({ name, version, platform }) => [
      name,
      version,
      platform,
    ]);
    steps.push(
      `ruby -e ${shellQuote(GEM_INSTALL_RB)} ${args.map(shellQuote).join(' ')} >>"$HOME/install.log" 2>&1 || exit 12`,
    );
  }
  if (plan.python) {
    dirs.push(`${APP}/.venv`);
    // -I keeps the app's folder off Python's import path, so no file of the app's stands in for venv or pip.
    steps.push(
      'python3 -I -m venv .venv >>"$HOME/install.log" 2>&1 || exit 13',
    );
    const log = '>>"$HOME/install.log" 2>&1';
    if (plan.python === 'uv.lock')
      steps.push(
        // uv goes into the home: a test app's setup doesn't install it.
        `python3 -I -m pip install --isolated --disable-pip-version-check --index-url ${PYPI_INDEX} --target "$HOME/uv" uv==${UV_VERSION} ${log} || exit 15`,
        // Wheels only, so no package's build runs. uv reads the project, not the directory it runs in, and installs
        // only the files uv.lock names, each of which the plan checked is on PyPI.
        `"$HOME/uv/bin/uv" sync --frozen --no-build --no-install-project --all-extras --all-groups ${log} || exit 15`,
      );
    else if (!plan.created) {
      // pip runs from a directory it makes empty in the home, outside the app, so no file the agent left can stand in
      // for a requirement, and reads no file of the app's: its hashed requirements come rebuilt, from root's copy;
      // wheels only, so no package's build runs.
      const pip = `${APP}/.venv/bin/pip install --isolated --disable-pip-version-check --index-url ${PYPI_INDEX} --only-binary :all:`;
      steps.push(
        `mkdir -m 700 "$HOME/pypi" && cd "$HOME/pypi" || exit 14`,
        plan.python === 'requirements.txt'
          ? `${pip} --require-hashes -r ${APP_PYTHON_LOCK} ${log} || exit 14`
          : `${pip} --require-hashes --no-deps -r ${STARTER_PYTHON_LOCK} ${log} || exit 14`,
      );
      // Apart from the hashed install, which takes no requirement without a hash, and without their dependencies, as
      // the .venv's listing names each; after `--` pip reads each only as a requirement.
      if (plan.pythonUnlocked.length)
        steps.push(
          `${pip} --no-deps -- ${plan.pythonUnlocked.map(shellQuote).join(' ')} ${log} || exit 19`,
        );
      if (plan.pythonDeclared.length)
        steps.push(...declaredSteps(plan), SHOW_PTH);
    }
    if (plan.created) steps.push(...createdPythonSteps(plan));
  }
  if (!steps.length) return 'exit 0';
  const deps = home(DEPS_USER);
  return [
    ...(plan.node ? holdFolders(nodeDir) : []),
    ...[deps, ...dirs].map(
      (dir) =>
        `mkdir -m ${dir === deps ? 700 : 755} ${dir} && chown ${DEPS_USER}: ${dir} || exit 9`,
    ),
    `${runAs(
      DEPS_USER,
      [
        'npm_config_registry=https://registry.npmjs.org/',
        'npm_config_userconfig=/dev/null',
        ...Object.entries(PACKAGE_MANAGER_ENV).map(
          ([name, value]) => `${name}=${value}`,
        ),
        // The machine's own certificates, which hold the firewall's for a host it forwards.
        'NODE_USE_SYSTEM_CA=1',
        // pnpm keeps its store in the home; Yarn runs no script and keeps its cache and state there.
        `npm_config_store_dir=${deps}/.pnpm-store`,
        'YARN_ENABLE_SCRIPTS=0',
        'YARN_ENABLE_GLOBAL_CACHE=1',
        `YARN_GLOBAL_FOLDER=${deps}/.yarn/berry`,
        `YARN_INSTALL_STATE_PATH=${deps}/install-state.gz`,
        'YARN_NPM_REGISTRY_SERVER=https://registry.yarnpkg.com',
        'YARN_ENABLE_TELEMETRY=0',
        `GEM_HOME=${VERIFY_GEM_HOME}`,
        `UV_CACHE_DIR=${deps}/.cache/uv`,
        'UV_NO_CONFIG=1',
        'UV_PYTHON_DOWNLOADS=never',
        'UV_LINK_MODE=copy',
      ],
      [`cd ${APP} || exit 9`, ...steps],
    )}`,
    'code=$?',
    `${asUser(DEPS_USER)} kill -KILL -1 2>/dev/null`,
    `find /tmp /var/tmp /dev/shm -xdev -user ${DEPS_USER} -delete 2>/dev/null`,
    '[ "$code" = 0 ] || exit $code',
    ...(plan.node
      ? [
          `install -d -o ${DEPS_USER} -g ${DEPS_USER} -m 755 ${nodeModules}/.bin && chown ${DEPS_USER}:${CHECK_USER} ${nodeModules} && chmod 1775 ${nodeModules} || exit 9`,
        ]
      : []),
    'exit 0',
  ].join('\n');
}

/**
 * The step user's environment beside the runner's own, for check.json: the runtimes, the package manager settings the
 * reinstall runs under, the gems' when reinstalled, and what the host read of the agent's work in an app that started
 * empty.
 */
export function checkStepEnv(plan: ReinstallPlan): Record<string, string> {
  return {
    PATH: RUNTIME_PATH,
    ...PACKAGE_MANAGER_ENV,
    ...(plan.gems?.length ? GEM_STEP_ENV : {}),
    ...(plan.created
      ? { [CREATED_WORK_ENV]: JSON.stringify(plan.created.work) }
      : {}),
  };
}

/**
 * Runs the after phase from root, with root's own home and outside the app, its steps as the step user (check.json
 * names it), and prints its result: the verdict comes from this command's output, which nothing the step user runs can
 * write to.
 */
export const VERIFIED_CHECK_COMMAND = `cd / && bash ${CHECK_ROOT}/check.sh after >/dev/null 2>&1; cat ${checkDir('after')}/result.json 2>/dev/null; true`;

/**
 * Exits nonzero unless only root could write the after phase's result: the file, its directory and the one above are
 * root's, and no other user can write to them. A daemon that runs commands with an open umask leaves them writable.
 */
export const RESULT_IS_ROOTS_COMMAND = `test -z "$(find ${CHECK_ROOT} ${checkDir('after')} ${checkDir('after')}/result.json -maxdepth 0 '(' ! -user root -o -perm /022 ')' 2>&1)"`;
