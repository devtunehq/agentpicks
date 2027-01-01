/**
 * ABOUTME: Parity of a self-run's after-check against the local Docker daemon: on the same Express tree, the check run
 * in the agent's own sandbox, as self-runs ran it before #7648, and the check run in a fresh verifier sandbox
 * (`runVerifiedCheck`) give the same verdict, on a clean tree and on a broken one; the verifier's steps run unprivileged,
 * unable to move or write the reinstalled dependencies; a package the agent added with npm, pnpm or Yarn, or pinned in
 * uv.lock or a hashed requirements.txt, is reinstalled and works, its dependencies' install scripts rerun; and
 * the verifier's tree holds the agent's ignored files, while no dependency or build folder reaches it at all, with no
 * copy left on the host. Builds this version's Claude Code sandbox image as `agentpicks run` does when Docker lacks it,
 * and skips, printing why, when `docker info` fails. Run it with `pnpm test:integration`.
 */
import { type SpawnOptions, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { runCheckPhase } from '../assets/self-run-check';
import { checkDir } from '../assets/success-check';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import { RUNNER } from '../cli/help';
import { hostIo } from '../cli/host';
import { ensureAgentImage } from '../cli/image';
import { ensureSandboxImage } from '../cli/sandbox-image';
import { docker, DockerSandboxProvider } from '../sandbox/docker';
import type { SandboxProvider } from '../sandbox/provider';
import type { SetupCheck } from '../setup/rules';
import { agentPinVersions, CODE_AGENT_PINS } from './agent-pins';
import { SETUP_TIMEOUT_SEC } from './limits';
import {
  setupCommand,
  uploadRunInputs,
  type SandboxRunJob,
} from './sandbox-run';
import {
  successCheckDefinition,
  type SuccessCheckDefinition,
} from './success-check-definition';
import { TreeFilter } from './tree-filter';
import { runVerifiedCheck, VERIFIER_UNMEASURED } from './verified-check';

const TEST_LABEL = 'dev.devtune.agentpicks.integration';
const testId = randomUUID();
const testFilter = `label=${TEST_LABEL}=${testId}`;

// Use real Docker, but restrict the provider's expiry sweeps to this spec's resources.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn(file: string, args: string[], options: SpawnOptions) {
      const inventory =
        args[0] === 'ps' || (args[0] === 'network' && args[1] === 'ls');
      return actual.spawn(
        file,
        file === 'docker' && inventory
          ? [...args, '--filter', testFilter]
          : args,
        options,
      );
    },
  };
});

const dockerInfo = spawnSync('docker', ['info'], { encoding: 'utf8' });
const skipReason =
  dockerInfo.status === 0
    ? null
    : (dockerInfo.error?.message ?? dockerInfo.stderr.trim().split('\n')[0]);
if (skipReason !== null)
  process.stderr.write(
    `Skipping the verified check parity spec: docker info failed (${skipReason})\n`,
  );

/** This version's Claude Code image, built if Docker lacks it. */
async function agentImage(): Promise<string> {
  const io = hostIo();
  const platform = await new DockerSandboxProvider().platform();
  const { tag } = await ensureSandboxImage({
    version: RUNNER.version,
    platform,
    dockerfileDir: resolve(__dirname, '../../docker'),
    readFile: io.readFile,
    env: io.env,
  });
  return ensureAgentImage({
    sandbox: tag,
    agent: {
      kind: 'claude_code',
      name: 'Claude Code',
      sandboxVersion: agentPinVersions(CODE_AGENT_PINS).claude_code,
    },
    platform,
    stage: () => {},
    env: io.env,
    removeOthers: false,
  });
}

const job: SandboxRunJob = {
  id: `parity-${testId}`,
  environment: findEnvironment('express')!,
  signals: { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! },
  agent: 'claude_code',
  model: 'default',
  prompt: '',
  selfRun: true,
  agentInstalled: true,
};
/** `environment`'s check under `pinned`, the setup's check (null for the default). */
function checkFor(
  environment: string,
  pinned: SetupCheck | null,
): SuccessCheckDefinition {
  const check = successCheckDefinition(environment, pinned);
  if (!check) throw new Error(`${environment} has a default check`);
  return check;
}
const expressCheck = (pinned: SetupCheck | null) => checkFor('express', pinned);
const definition = expressCheck(null);

describe.skipIf(skipReason !== null)('a verified check against Docker', () => {
  let provider: DockerSandboxProvider;

  beforeAll(async () => {
    provider = new DockerSandboxProvider({
      image: await agentImage(),
      labels: { [TEST_LABEL]: testId },
    });
  }, 15 * 60_000);

  afterAll(async () => {
    const r = await docker([
      'ps',
      '--all',
      '--no-trunc',
      '--quiet',
      '--filter',
      testFilter,
    ]);
    for (const id of r.stdout.trim().split('\n').filter(Boolean))
      await docker(['rm', '--force', id]);
  });

  /** An agent sandbox set up as `runJob`'s is, its baseline passed, with `change` made to its tree. */
  async function agentSandbox(change: string, runJob = job) {
    const box = await provider.create({ timeoutMin: 30 });
    await uploadRunInputs(box, runJob, '');
    const setup = await box.exec(setupCommand(runJob), {
      timeoutSec: SETUP_TIMEOUT_SEC,
    });
    expect(setup.exitCode, setup.stdout + setup.stderr).toBe(0);
    const baseline = await runCheckPhase(
      box,
      checkFor(runJob.environment.slug, null),
      'baseline',
    );
    expect(baseline?.result.status).toBe('passed');
    expect((await box.exec(change)).exitCode).toBe(0);
    return box;
  }

  it.each([
    { tree: 'clean', change: 'true', verdict: 'passed' },
    {
      tree: 'broken',
      change: "printf '\\nthis is not javascript\\n' >> /work/app/app.js",
      verdict: 'failed',
    },
  ])(
    'gives the $tree tree the same verdict in the agent sandbox and in a verifier',
    async ({ change, verdict }) => {
      const box = await agentSandbox(change);
      const inPlace = await runCheckPhase(box, definition, 'after');
      const verified = await runVerifiedCheck({
        agentBox: box,
        provider,
        job,
        definition,
      });

      expect(verified.unmeasured).toBeNull();
      const same = (read: typeof inPlace) => ({
        status: read?.result.status,
        exitCode: read?.result.exitCode,
        failedStep: read?.result.failedStep,
        hashes: read?.result.hashes,
      });
      expect(same(verified.read)).toEqual(same(inPlace));
      expect(verified.read?.result.status).toBe(verdict);
    },
    20 * 60_000,
  );

  it(
    'runs a failed check again on a clean sandbox and returns what both tries read',
    async () => {
      const box = await agentSandbox('true');
      const baseline = await runCheckPhase(box, definition, 'baseline');
      await box.exec(
        "printf '\\nthis is not javascript\\n' >> /work/app/app.js",
      );
      const verified = await runVerifiedCheck({
        agentBox: box,
        provider,
        job,
        definition,
        baseline,
      });

      expect(verified.read?.result.status).toBe('failed');
      expect(verified.again?.read?.result.status).toBe('failed');
    },
    20 * 60_000,
  );

  it(
    "runs the steps as a user who can't write the check's result, root's files, the runtimes or the dependencies",
    async () => {
      // Passes only for a step that isn't root and can write none of the places a forged pass would need.
      const guarded = expressCheck({
        default: true,
        command: [
          'test "$(id -u)" != 0',
          '! touch /opt/agent-picks/check/after/forged 2>/dev/null',
          '! touch /etc/profile.d/forged.sh 2>/dev/null',
          '! touch /opt/agent-picks/node/bin/forged 2>/dev/null',
          'test -z "$(find /opt/agent-picks/node /opt/agent-picks/python ! -user root -print -quit)"',
          '! touch /root/forged 2>/dev/null',
          'test "$HOME" != /root',
          'test -d node_modules/express',
          '! touch node_modules/express/forged 2>/dev/null',
          '! touch node_modules/.bin/forged 2>/dev/null',
          '! mv node_modules/express node_modules/moved 2>/dev/null',
          '! mv node_modules moved 2>/dev/null',
        ].join(' && '),
        timeout: 60,
      });
      const box = await agentSandbox('true');
      const inPlace = await runCheckPhase(box, guarded, 'after');
      const verified = await runVerifiedCheck({
        agentBox: box,
        provider,
        job,
        definition: guarded,
      });
      expect(inPlace?.result.custom?.status).toBe('failed');
      expect(verified.read?.result.custom?.status).toBe('passed');
    },
    20 * 60_000,
  );

  it(
    'gives no result when the app could have written over it',
    async () => {
      const box = await agentSandbox('true');
      const open: SandboxProvider = {
        name: provider.name,
        get: (id) => provider.get(id),
        async create(options) {
          const verifier = await provider.create(options);
          const write = verifier.writeFile.bind(verifier);
          verifier.writeFile = async (path, content) => {
            await write(path, content);
            if (path.startsWith(checkDir('after')))
              await verifier.exec(`chmod a+w ${checkDir('after')}`);
          };
          return verifier;
        },
      };
      const verified = await runVerifiedCheck({
        agentBox: box,
        provider: open,
        job,
        definition,
      });
      expect(verified).toEqual({
        read: null,
        unmeasured: VERIFIER_UNMEASURED.open,
      });
    },
    20 * 60_000,
  );

  // The agent moves the app to each package manager, then adds a package with it.
  const toManager = (install: string) =>
    `cd /work/app && rm -rf node_modules package-lock.json && export COREPACK_ENABLE_DOWNLOAD_PROMPT=0 && ${install} >/dev/null 2>&1`;
  it.each([
    {
      manager: 'npm',
      change:
        'cd /work/app && npm install --no-audit --no-fund semver@7.7.2 esbuild@0.25.5 >/dev/null 2>&1',
    },
    {
      manager: 'pnpm',
      change: toManager(
        "printf 'onlyBuiltDependencies:\\n  - esbuild\\n' > pnpm-workspace.yaml && pnpm add semver@7.7.2 esbuild@0.25.5",
      ),
    },
    {
      manager: 'Yarn 1',
      change: toManager(
        'corepack yarn@1.22.22 add semver@7.7.2 esbuild@0.25.5',
      ),
    },
    {
      manager: 'Yarn 4',
      change: toManager(
        "npm pkg set packageManager=yarn@4.9.2 && printf 'nodeLinker: node-modules\\n' > .yarnrc.yml && corepack yarn add semver@7.7.2 esbuild@0.25.5",
      ),
    },
  ])(
    'reinstalls packages the agent added with $manager, so their bins and modules work and install scripts ran',
    async ({ change }) => {
      // esbuild's install script swaps its JavaScript launcher for the native binary.
      const added = expressCheck({
        default: true,
        command: `node_modules/.bin/semver 1.2.3 -r '>=1' && node -e "require('semver')" && head -c4 node_modules/esbuild/bin/esbuild | grep -q ELF`,
        timeout: 60,
      });
      const box = await agentSandbox(change);
      const verified = await runVerifiedCheck({
        agentBox: box,
        provider,
        job,
        definition: added,
      });
      expect(verified.unmeasured).toBeNull();
      expect(verified.read?.result.custom?.status).toBe('passed');
    },
    20 * 60_000,
  );

  const fastapiJob: SandboxRunJob = {
    ...job,
    id: `parity-fastapi-${testId}`,
    environment: findEnvironment('fastapi')!,
  };
  // The agent pins the test app's packages and one more in a lockfile of its own, and makes its .venv hold exactly them.
  const pinned = (lock: string) =>
    `cd /work/app && export UV_PYTHON_DOWNLOADS=never && python3 -m pip install -q --disable-pip-version-check uv==0.13.0 && ${lock} >/dev/null 2>&1`;
  it.each([
    {
      lockfile: 'uv.lock',
      change: pinned(
        `printf '[project]\\nname = "app"\\nversion = "0"\\nrequires-python = ">=3.10"\\ndependencies = ["fastapi[standard]==0.143.0", "six==1.17.0"]\\n' > pyproject.toml && python3 -m uv lock && python3 -m uv sync --frozen`,
      ),
    },
    {
      lockfile: 'a hashed requirements.txt',
      change: pinned(
        `printf 'fastapi[standard]==0.143.0\\nsix==1.17.0\\n' > requirements.in && python3 -m uv pip compile --generate-hashes requirements.in -o requirements.txt && python3 -m uv pip sync --python .venv/bin/python requirements.txt`,
      ),
    },
  ])(
    'reinstalls Python packages the agent pinned in $lockfile, so they import in the check',
    async ({ change }) => {
      const box = await agentSandbox(change, fastapiJob);
      const verified = await runVerifiedCheck({
        agentBox: box,
        provider,
        job: fastapiJob,
        definition: checkFor('fastapi', {
          default: true,
          command: `.venv/bin/python -c 'import six, fastapi'`,
          timeout: 60,
        }),
      });
      expect(verified.unmeasured).toBeNull();
      expect(verified.read?.result.custom?.status).toBe('passed');
    },
    20 * 60_000,
  );

  // The agent installs what the app imports outside the test app's .venv.
  const elsewhere = (list: string, install: string) =>
    `cd /work/app && printf '\\nimport six\\n' >> main.py && ${list} && ${install} >/dev/null 2>&1`;
  const LIST = "printf 'six==1.17.0\\n' >> requirements.txt";
  const SHARED = 'python3 -m pip install --disable-pip-version-check six';
  it.each([
    {
      app: 'whose package is in requirements.txt',
      change: elsewhere(LIST, SHARED),
      status: 'passed',
    },
    {
      app: 'with an environment of its own in place of .venv',
      change: elsewhere(
        LIST,
        'rm -rf .venv && python3 -m venv venv && venv/bin/pip install -r requirements.txt',
      ),
      status: 'passed',
    },
    {
      app: 'that lists an extra of a package it already has',
      change:
        "cd /work/app && printf '\\nimport socksio\\n' >> main.py && printf 'httpx[socks]\\n' >> requirements.txt && python3 -m pip install --disable-pip-version-check 'httpx[socks]' >/dev/null 2>&1",
      status: 'passed',
    },
    {
      app: 'that lists the package nowhere',
      change: elsewhere('true', SHARED),
      status: 'failed',
    },
    {
      app: 'that lists a package PyPI does not have, and runs without it',
      change:
        "cd /work/app && printf 'devtune-no-such-package\\n' >> requirements.txt",
      status: 'failed',
    },
    {
      // PyPI has it as source only, which the check never builds.
      app: 'that lists a package with no build for this machine',
      change: "cd /work/app && printf 'pycrypto==2.6.1\\n' >> requirements.txt",
      status: null,
    },
    {
      app: 'that lists its package from outside the registry',
      change: elsewhere(
        "printf 'six @ https://example.com/six.whl\\n' >> requirements.txt",
        SHARED,
      ),
      status: null,
    },
  ])(
    'reads $status for a FastAPI app $app',
    async ({ change, status }) => {
      const verified = await runVerifiedCheck({
        agentBox: await agentSandbox(change, fastapiJob),
        provider,
        job: fastapiJob,
        definition: checkFor('fastapi', null),
      });
      expect(verified.read?.result.status ?? null).toBe(status);
      expect(verified.unmeasured === null).toBe(status !== null);
    },
    20 * 60_000,
  );

  it(
    'leaves dependency and build folders out of the copy before it reaches the other sandbox',
    async () => {
      const from = await provider.create({ timeoutMin: 10 });
      const to = await provider.create({ timeoutMin: 10 });
      try {
        await from.exec(
          'mkdir -p /work/app/node_modules/x /work/app/dist /work/app/lib && touch /work/app/node_modules/x/i.js /work/app/dist/out.js /work/app/lib/a.js /work/app/.env.local',
        );
        await to.exec('mkdir -p /tmp/into');
        expect(
          await from.copyTreeTo!(
            '/work/app',
            to,
            '/tmp/into',
            60,
            new TreeFilter('app', []),
          ),
        ).toBe(true);
        const listed = await to.exec('cd /tmp/into && find . | sort');
        expect(listed.stdout.trim().split('\n')).toEqual([
          '.',
          './app',
          './app/.env.local',
          './app/lib',
          './app/lib/a.js',
        ]);
      } finally {
        await from.destroy();
        await to.destroy();
      }
    },
    5 * 60_000,
  );

  it(
    "carries the agent's ignored files but not its dependency or build folders, and keeps no copy of the tree in the host's temp folder",
    async () => {
      // The marker is sent only in two halves joined by the shell, so only the copied tree can hold it whole.
      const [head, tail] = [randomUUID(), randomUUID()];
      const marker = `${head}${tail}`;
      const carried = expressCheck({
        default: true,
        command: `grep -q "${head}""${tail}" .env.local && test ! -e dist/planted && test ! -e lib/node_modules/planted`,
        timeout: 60,
      });
      const started = mkdtempSync(join(tmpdir(), 'verified-check-'));
      const ref = join(started, 'ref');
      writeFileSync(ref, '');
      try {
        const box = await agentSandbox(
          `cd /work/app && echo .env.local >> .gitignore && echo "SECRET=${head}""${tail}" > .env.local && mkdir -p dist lib/node_modules && touch dist/planted lib/node_modules/planted`,
        );
        const verified = await runVerifiedCheck({
          agentBox: box,
          provider,
          job,
          definition: carried,
        });
        expect(verified.read?.result.custom?.status).toBe('passed');
        expect(tempFilesHolding(ref, marker)).toEqual([]);
      } finally {
        rmSync(started, { recursive: true, force: true });
      }
    },
    20 * 60_000,
  );
});

/** The files in the host's temp folder written after `ref` whose bytes hold `marker`. */
function tempFilesHolding(ref: string, marker: string): string[] {
  // find also exits nonzero for folders other users own, which hold nothing this run wrote.
  const found = spawnSync(
    'find',
    [tmpdir(), '-xdev', '-type', 'f', '-newer', ref, '-print0'],
    { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 },
  );
  return found.stdout
    .split('\0')
    .filter(Boolean)
    .filter((path) => {
      try {
        return readFileSync(path).includes(marker);
      } catch {
        // A file gone or unreadable since find listed it isn't one this run kept.
        return false;
      }
    });
}
