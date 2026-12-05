/**
 * ABOUTME: The images a self-run starts from. The sandbox image is built for the Docker host's platform from the
 * Dockerfile shipped in the package when this version's tag is missing or was built for
 * another platform, labelled `dev.devtune.agentpicks` so the runner can
 * find its own, with other runner versions' images removed after a build. A build whose tag doesn't land in this
 * machine's Docker (a remote builder such as Depot kept it) is refused. Each agent's image is the sandbox image
 * with the runtimes and one agent CLI at one version installed, built in a step of its own before the agent's first
 * run and reused by every later run. `cleanupDocker` removes every labelled
 * container, its network, expired orphan networks and labelled images, then the build cache the agent images' builds left. Also states what a run needs from Docker,
 * from the provider's limits.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { sandboxArchitecture } from '../assets/architecture';
import {
  AGENT_IMAGE_INSTALL_SH,
  agentImageAssets,
} from '../assets/sandbox-assets';
import { isVersionedAgent } from '../run/agent-version';
import { SETUP_TIMEOUT_SEC } from '../run/limits';
import {
  assertFreeSpace,
  DOCKER_SANDBOX_CPUS,
  DOCKER_SANDBOX_DISK_CAP_BYTES,
  DOCKER_SANDBOX_LABEL,
  DOCKER_SANDBOX_MEMORY,
  DOCKER_SANDBOX_MIN_FREE_BYTES,
  DOCKER_SANDBOX_NETWORK_LABEL,
  DockerRequiredError,
  docker,
  FREE_SPACE_COMMAND,
  type DockerResult,
  removeSandboxNetwork,
  removeSandboxNetworks,
} from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import { SandboxSetupError, type SandboxProvider } from '../sandbox/provider';
import type { HostAgent } from './discover';
import { hostIo, type HostIo } from './host';
import { STARTING_SANDBOX } from './run-progress';

export const SANDBOX_IMAGE_REPOSITORY = 'agentpicks-sandbox';

/** Runs `docker` with an argument array, killing the client at `timeoutMs` or when `signal` aborts; injectable for tests. */
export type DockerRun = (
  args: string[],
  options?: { timeoutMs?: number; signal?: AbortSignal },
) => Promise<DockerResult>;

/**
 * Builds an image; resolves to the exit code and Docker's output, which with `stream` goes to this process's stderr as
 * it comes instead (`output` is then empty). `timeoutMs` and `signal` stop the build as `DockerRun` does, resolving
 * -1. Injectable for tests.
 */
export type DockerBuild = (
  args: string[],
  options?: { stream?: boolean; timeoutMs?: number; signal?: AbortSignal },
) => Promise<{ exitCode: number; output: string }>;

/** How many of a failed build's last output lines its error shows, and in at most how many characters. */
const BUILD_TAIL_LINES = 40;
const BUILD_TAIL_CHARS = 1200;

/**
 * What follows `failed (docker build exit N)` in a failed build's error: where Docker's output went with `verbose`,
 * else its last lines, short enough that a run's error (cut at 1500 characters) still ends with them.
 */
function buildFailure(verbose: boolean, output: string): string {
  if (verbose) return "; Docker's output is above.";
  const lines = output.trimEnd().split('\n').slice(-BUILD_TAIL_LINES);
  while (lines.length > 1 && lines.join('\n').length > BUILD_TAIL_CHARS)
    lines.shift();
  return `. The end of Docker's output:\n${lines.join('\n').slice(-BUILD_TAIL_CHARS)}`;
}

export function sandboxImageTag(version: string): string {
  return `${SANDBOX_IMAGE_REPOSITORY}:${version}`;
}

/** What one run needs from Docker, from the provider's limits. */
export function runRequirements(): string {
  return `Each run needs Docker with ${DOCKER_SANDBOX_CPUS} CPUs, ${DOCKER_SANDBOX_MEMORY.replace('g', ' GB')} of memory and ${DOCKER_SANDBOX_MIN_FREE_BYTES / 1e9} GB free on Docker's disk, and may write up to ${DOCKER_SANDBOX_DISK_CAP_BYTES / 1e9} GB there while it runs.`;
}

/**
 * The sandbox image for this runner version and `platform`: reused when its tag exists for that
 * platform, otherwise built for it from `dockerfileDir` (replacing a tag built for another
 * platform), after which every other runner version's labelled image is removed. A build that leaves no such tag
 * in this machine's Docker, because a remote builder kept it, is refused. `beforeBuild` runs only when a
 * build is about to start, and refuses it by throwing. Docker's output streams to stderr with `verbose`; otherwise
 * only a failed build shows it, as the end of its output in the error.
 */
export async function ensureSandboxImage({
  version,
  platform,
  dockerfileDir,
  run = docker,
  build = dockerBuild,
  beforeBuild,
  verbose = false,
  signal,
}: {
  version: string;
  platform: SandboxPlatform;
  dockerfileDir: string;
  run?: DockerRun;
  build?: DockerBuild;
  beforeBuild?: () => Promise<void>;
  verbose?: boolean;
  /** Stops the build: an interrupt. */
  signal?: AbortSignal;
}): Promise<{ tag: string; built: boolean; removed: string[] }> {
  const tag = sandboxImageTag(version);
  if (await imageFor(tag, platform, run))
    return { tag, built: false, removed: [] };
  await beforeBuild?.();
  const { exitCode: code, output } = await build(
    [
      'build',
      '--platform',
      platform,
      '--label',
      `${DOCKER_SANDBOX_LABEL}=image`,
      '--label',
      `${DOCKER_SANDBOX_LABEL}.version=${version}`,
      '--tag',
      tag,
      dockerfileDir,
    ],
    { stream: verbose, signal },
  );
  signal?.throwIfAborted();
  if (code !== 0)
    throw new Error(
      `Building the sandbox image ${tag} failed (docker build exit ${code})${buildFailure(verbose, output)}`,
    );
  if (!(await imageFor(tag, platform, run)))
    throw new Error(remoteBuilderMessage(tag, platform));
  return { tag, built: true, removed: await removeOlderImages(version, run) };
}

/**
 * The command an agent image's build runs. BuildKit describes the cache record of that step by it, and no other
 * build's step runs it, so it names the build cache `cleanupDocker` removes.
 */
const AGENT_IMAGE_RUN = `bash ${AGENT_IMAGE_INSTALL_SH} && rm -rf ~/.npm`;

/** The label value that marks an agent's image among the labelled images. */
export const AGENT_IMAGE_LABEL_VALUE = 'agent';

/**
 * The tag of an agent's image: the sandbox tag, the agent and its version, then the first 12 hex digits of
 * `digest`, which covers everything else the image is built from.
 */
export function agentImageTag(
  sandbox: string,
  agent: HostAgent['kind'],
  version: string,
  digest: string,
): string {
  return `${sandbox}-${agent}-${version.replace(/[^\w.-]/g, '_')}-${digest.slice(0, 12)}`;
}

/**
 * A provider whose sandboxes start from the agent's image on the sandbox image `sandbox`, through `provider`: its
 * first creation ensures the image (`ensureAgentImage`), so it is built just before the agent's first run, and at
 * most once. Each creation then starts the run's `Starting the sandbox` stage. A failed build fails that creation at
 * `setup` (`SandboxSetupError`), as a failed install did, and every
 * later one with the same error without building again, leaving other agents' runs alone. Aborting `signal` stops a build in progress.
 */
export function agentImageProvider({
  provider,
  ...image
}: Parameters<typeof ensureAgentImage>[0] & {
  provider: (image: string) => SandboxProvider;
}): SandboxProvider {
  let built: Promise<string> | undefined;
  return {
    name: 'docker',
    create: async (options) => {
      const tag = await (built ??= ensureAgentImage(image));
      // A built image skips ensureAgentImage's own check: once the run is interrupted, no sandbox starts.
      image.signal?.throwIfAborted();
      // Once, after any install, so a run that builds the image shows the install, then the sandbox starting.
      image.stage(STARTING_SANDBOX);
      return provider(tag).create(options);
    },
    get: (id) => provider(image.sandbox).get(id),
  };
}

/**
 * The agent's image on the sandbox image `sandbox`: the runtimes and the agent CLI at its sandbox version, installed
 * by setup.sh's own install steps (`agentImageAssets`), with npm's download cache dropped in the same step. Its tag
 * is the cache key: the sandbox image's id, the agent, its version, the platform's architecture and every file the
 * build reads. It is reused when the tag exists for `platform`; else, once Docker's disk has the room a run needs,
 * it is built in a `docker build` of its own from files that hold no sign-in material, as a stage of its own (`stage`).
 * The build is stopped at the setup deadline, or when `signal` aborts, and its build files are removed either way;
 * once `signal` has aborted, nothing more is built.
 * Runs start containers from the image and never mount it, so no run can change what a later run starts from. A
 * failed build whose tag another agentpicks built meanwhile (two runs started at once) reuses that image.
 */
export async function ensureAgentImage({
  sandbox,
  agent,
  platform,
  stage,
  env,
  run = docker,
  build = dockerBuild,
  signal,
  verbose = false,
}: {
  sandbox: string;
  agent: Pick<HostAgent, 'kind' | 'name' | 'sandboxVersion'>;
  platform: SandboxPlatform;
  /** Starts the run's progress stage for the install, which shows only when it builds, and not with `verbose`. */
  stage: (label: string) => void;
  env?: HostIo['env'];
  run?: DockerRun;
  /** Runs the build with `verbose`, which streams Docker's output; without it the build goes through `run`. */
  build?: DockerBuild;
  signal?: AbortSignal;
  /** Streams Docker's output to stderr, as the sandbox image build does with --verbose. */
  verbose?: boolean;
}): Promise<string> {
  // An interrupted invocation's later runs start nothing.
  signal?.throwIfAborted();
  const base = await run(['image', 'inspect', '--format', '{{.Id}}', sandbox]);
  if (base.exitCode !== 0)
    throw new Error(
      `inspecting the sandbox image ${sandbox} failed: ${base.stderr.trim()}`,
    );
  // A self-run installs the version an agent with an npm release reports here; the others run their pins.
  const assets = agentImageAssets(agent.kind, {
    ...(isVersionedAgent(agent.kind)
      ? { agentVersion: agent.sandboxVersion }
      : {}),
    architecture: sandboxArchitecture(platform),
  });
  const dockerfile = `FROM ${sandbox}\nCOPY root/ /\nRUN ["bash", "-lc", "${AGENT_IMAGE_RUN}"]\n`;
  const baseId = base.stdout.trim();
  const hash = createHash('sha256').update(`${baseId}\0${dockerfile}`);
  for (const asset of assets) hash.update(`\0${asset.path}\0${asset.content}`);
  const tag = agentImageTag(
    sandbox,
    agent.kind,
    agent.sandboxVersion,
    hash.digest('hex'),
  );
  if (await imageFor(tag, platform, run)) return tag;
  assertFreeSpace(
    await run([
      'run',
      '--rm',
      '--pull',
      'never',
      '--platform',
      platform,
      sandbox,
      ...FREE_SPACE_COMMAND,
    ]),
    `a container from ${sandbox}`,
    undefined,
    env,
  );
  // With --verbose, Docker's own output is the progress, on stderr, where a status line would garble it.
  if (!verbose)
    stage(
      `Installing ${agent.name} ${agent.sandboxVersion} into a cached image (once per version)`,
    );
  const context = mkdtempSync(join(tmpdir(), 'agentpicks-agent-image-'));
  try {
    writeFileSync(join(context, 'Dockerfile'), dockerfile);
    for (const asset of assets) {
      const path = join(context, 'root', asset.path);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, asset.content);
    }
    const args = [
      'build',
      '--platform',
      platform,
      '--label',
      `${DOCKER_SANDBOX_LABEL}=${AGENT_IMAGE_LABEL_VALUE}`,
      '--tag',
      tag,
      context,
    ];
    const limits = { timeoutMs: SETUP_TIMEOUT_SEC * 1000, signal };
    const built = verbose
      ? await build(args, { ...limits, stream: true })
      : await run(args, limits).then((r) => ({
          exitCode: r.exitCode,
          output: r.stdout + r.stderr,
        }));
    signal?.throwIfAborted();
    if (await imageFor(tag, platform, run)) return tag;
    // An interrupt during that inspect is the interrupt, not a failed install.
    signal?.throwIfAborted();
    const installing = `Installing ${agent.name} ${agent.sandboxVersion} into the image ${tag}`;
    if (built.exitCode === -1)
      throw new SandboxSetupError(
        `${installing} took longer than ${SETUP_TIMEOUT_SEC} s, so docker build was stopped${buildFailure(verbose, built.output)}`,
      );
    if (built.exitCode !== 0)
      throw new SandboxSetupError(
        `${installing} failed (docker build exit ${built.exitCode})${buildFailure(verbose, built.output)}`,
      );
    throw new SandboxSetupError(remoteBuilderMessage(tag, platform));
  } finally {
    rmSync(context, { recursive: true, force: true });
  }
}

/** Whether `tag` is in this machine's Docker, built for `platform`. */
async function imageFor(
  tag: string,
  platform: SandboxPlatform,
  run: DockerRun,
): Promise<boolean> {
  const inspect = await run([
    'image',
    'inspect',
    '--format',
    '{{.Os}}/{{.Architecture}}',
    tag,
  ]);
  return inspect.exitCode === 0 && inspect.stdout.trim() === platform;
}

/** Why a run can't start after a build that left no `tag` for `platform` in this machine's Docker. */
function remoteBuilderMessage(tag: string, platform: SandboxPlatform): string {
  return `docker build finished, but this machine's Docker has no ${tag} for ${platform}, so no run can start. The build went to a builder that keeps its images elsewhere, such as Depot after depot configure-docker. Run depot configure-docker --uninstall, or docker buildx use default, then run agentpicks again.`;
}

/**
 * Removes every labelled image another runner version built: its sandbox image, builds of it left untagged, and
 * agents' images on it, which carry its version label from the sandbox image. Every image of `version` stays, even
 * a build no tag names any more (one for another platform, or another agentpicks' build of the same tag) and the
 * agents' images on it, since another agentpicks may be about to start a run from one; `cleanupDocker` removes those.
 */
export async function removeOlderImages(
  version: string,
  run: DockerRun = docker,
): Promise<string[]> {
  // Listed before this version's images, so an image that lands between the two listings stays.
  const images = await labelledImages(run);
  const current = new Set(
    (
      await labelledImages(run, `${DOCKER_SANDBOX_LABEL}.version=${version}`)
    ).map((image) => image.id),
  );
  return removeImages(
    images.filter((image) => !current.has(image.id)),
    run,
  );
}

/**
 * Removes every labelled container and its network, expired orphan networks, then every labelled image and the build cache of the agent
 * images' install step (`pruneAgentBuildCache`), reading the environment and Docker CLI config as `docker build`
 * does.
 */
export async function cleanupDocker(
  run: DockerRun = docker,
  host: Pick<HostIo, 'env' | 'home' | 'readFile'> = hostIo(),
): Promise<{
  containers: string[];
  images: string[];
  /** Null when it wasn't removed, or Docker's answer can't show it was. */
  buildCacheBytes: number | null;
}> {
  const containers = await removeContainers(
    `label=${DOCKER_SANDBOX_LABEL}`,
    run,
  );
  await removeSandboxNetworks(undefined, run);
  const images = await removeImages(await labelledImages(run), run);
  // After the images: BuildKit keeps a record an image still shares.
  return {
    containers,
    images,
    buildCacheBytes: await pruneAgentBuildCache(run, host),
  };
}

/**
 * What `agentpicks cleanup` prints about the build cache `cleanupDocker` removed (`buildCacheBytes`): an error, with
 * how to look at it and remove it by hand, when it wasn't removed; a line when Docker reports freeing some; nothing
 * when Docker reports none, which an older Docker that ignores the filter reports too.
 */
export function buildCacheLine(
  bytes: number | null,
): { error: boolean; line: string } | null {
  if (bytes === null)
    return {
      error: true,
      line: "agentpicks couldn't remove the build cache its agent image builds left. Run docker system df to see Docker's build cache.",
    };
  return bytes > 0
    ? {
        error: false,
        line: `Removed ${Number((bytes / 1e9).toFixed(1))} GB of build cache the agent images' builds left.`,
      }
    : null;
}

/**
 * `text` as a regular expression that matches only itself, with each metacharacter in a class of its own: Docker's
 * filter syntax refuses a backslash, so none can be escaped that way.
 */
function literalPattern(text: string): string {
  if (/[\\[\]^"]/.test(text))
    throw new Error(`no filter pattern without a backslash matches ${text}`);
  return text.replace(/[.*+?$(){}|]/g, '[$&]');
}

/**
 * The `docker buildx prune` filter that matches only the build cache record of the agent images' install step: its
 * whole description, which BuildKit writes as the step's command after `mount / from exec`.
 */
const AGENT_BUILD_CACHE_FILTER = `description~="^${literalPattern(`mount / from exec bash -lc ${AGENT_IMAGE_RUN}`)}$"`;

/**
 * Removes the build cache records of the agent images' install step, the 2 to 3 GB each build leaves, from the
 * builder `docker build` used, and returns the bytes Docker reports freed. Docker can't label build cache, so the
 * records are found by the step's whole description, and no other cache is touched. BuildKit removes only records
 * nothing uses: a build in progress keeps its own, and an image still on disk keeps the record it shares.
 * `docker build` builds on the current Docker context's builder, whatever `docker buildx use` chose, unless
 * BUILDX_BUILDER is set (the docker CLI's version decides whether it is honoured) or the Docker CLI config aliases
 * `builder` (`docker buildx install`), when it builds on buildx's chosen builder. Null, with nothing removed, when
 * the builder can't be known, and whenever Docker doesn't answer with the total it freed: no buildx, a buildx or
 * daemon that refuses the filter, or any other failure.
 */
async function pruneAgentBuildCache(
  run: DockerRun,
  host: Pick<HostIo, 'env' | 'home' | 'readFile'>,
): Promise<number | null> {
  if (host.env.BUILDX_BUILDER || !buildsOnContextBuilder(host)) return null;
  const context = await run(['context', 'show']);
  const builder = context.stdout.trim();
  if (context.exitCode !== 0 || !/^\S+$/.test(builder)) return null;
  const r = await run([
    'buildx',
    'prune',
    '--builder',
    builder,
    '--force',
    '--filter',
    AGENT_BUILD_CACHE_FILTER,
  ]);
  const total = /^Total:\s*(\S+)\s*$/m.exec(r.stdout)?.[1];
  return r.exitCode === 0 && total ? dockerBytes(total) : null;
}

/**
 * Whether the Docker CLI config (`$DOCKER_CONFIG/config.json`, else `~/.docker/config.json`) leaves `docker build` on
 * the context's builder: no `builder` alias. A config that can't be parsed leaves it unknown, so false.
 */
function buildsOnContextBuilder({
  env,
  home,
  readFile,
}: Pick<HostIo, 'env' | 'home' | 'readFile'>): boolean {
  const text = readFile(
    join(env.DOCKER_CONFIG || join(home, '.docker'), 'config.json'),
  );
  if (text === null) return true;
  try {
    const config: unknown = JSON.parse(text);
    if (typeof config !== 'object' || config === null) return false;
    // Docker reads the config's keys case-insensitively (`Aliases` works too).
    const aliases = Object.entries(config).find(
      ([key]) => key.toLowerCase() === 'aliases',
    )?.[1];
    if (aliases === undefined) return true;
    if (typeof aliases !== 'object' || aliases === null) return false;
    return !Object.keys(aliases).some((key) => key.toLowerCase() === 'builder');
  } catch {
    return false;
  }
}

/** Bytes in a size Docker prints (`4.541GB`, `8.504kB`, `0B`), in its decimal units; null for one it can't read. */
function dockerBytes(size: string): number | null {
  const match = /^(\d+(?:\.\d+)?)(B|kB|KB|MB|GB|TB)$/.exec(size);
  if (!match) return null;
  const units = { B: 1, kB: 1e3, KB: 1e3, MB: 1e6, GB: 1e9, TB: 1e12 };
  return Math.round(Number(match[1]) * units[match[2] as keyof typeof units]);
}

/** The label that names the `agentpicks` invocation a container or network belongs to. */
export const SESSION_LABEL = `${DOCKER_SANDBOX_LABEL}.session`;

/**
 * Removes every container this invocation made, found by its session label, so one whose
 * `docker run` was interrupted before its id came back is removed too.
 */
export function removeSessionContainers(
  session: string,
  run: DockerRun = docker,
): Promise<string[]> {
  return removeContainers(`label=${SESSION_LABEL}=${session}`, run);
}

/** Removes matching containers and their networks, using IDs captured before Docker detaches them. */
async function removeContainers(
  filter: string,
  run: DockerRun,
): Promise<string[]> {
  const ps = await run([
    'ps',
    '--all',
    '--filter',
    filter,
    '--format',
    `{{.ID}} {{.Label "${DOCKER_SANDBOX_NETWORK_LABEL}"}}`,
  ]);
  if (ps.exitCode !== 0)
    throw new Error(
      `listing agentpicks containers failed: ${ps.stderr.trim()}`,
    );
  const listed = ps.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => line.trim().split(' '));
  const containers = listed.map(([id]) => id!);
  if (containers.length > 0) {
    const rm = await run(['rm', '--force', ...containers]);
    if (rm.exitCode !== 0 && !/no such container/i.test(rm.stderr))
      throw new Error(
        `removing agentpicks containers failed: ${rm.stderr.trim()}`,
      );
  }
  for (const [, network] of listed) {
    if (network) await removeSandboxNetwork(network, run);
  }
  return containers;
}

/**
 * Every image Docker lists with `label` (a key, or `key=value`), intermediate images left out: the legacy builder
 * writes each label as a build step, so its intermediate images carry the label too and are parents of the
 * image, which Docker refuses to remove. Removing an image removes its untagged parents with it.
 */
async function labelledImages(
  run: DockerRun,
  label = DOCKER_SANDBOX_LABEL,
): Promise<{ id: string; ref: string }[]> {
  const r = await run([
    'image',
    'ls',
    '--no-trunc',
    '--filter',
    `label=${label}`,
    '--format',
    '{{.ID}} {{.Repository}}:{{.Tag}}',
  ]);
  if (r.exitCode !== 0)
    throw new Error(`listing agentpicks images failed: ${r.stderr.trim()}`);
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id, ref] = line.trim().split(' ');
      return { id: id!, ref: ref ?? '' };
    });
}

/** Removes images by tag where they have one, by id where they don't; reports what went. */
async function removeImages(
  images: { id: string; ref: string }[],
  run: DockerRun,
): Promise<string[]> {
  const refs = [
    ...new Set(
      images.map((image) =>
        image.ref.includes('<none>') ? image.id : image.ref,
      ),
    ),
  ];
  if (refs.length === 0) return [];
  const r = await run(['image', 'rm', '--force', ...refs]);
  if (r.exitCode !== 0 && !/no such image/i.test(r.stderr))
    throw new Error(`removing agentpicks images failed: ${r.stderr.trim()}`);
  return refs;
}

/**
 * `docker <args>`: with `stream`, Docker's own output goes to this process's stderr, and `timeoutMs` or `signal` kills
 * the client's process group as `docker` does; without it, `docker` runs it and keeps the output.
 */
function dockerBuild(
  args: string[],
  {
    stream = false,
    timeoutMs,
    signal,
  }: { stream?: boolean; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ exitCode: number; output: string }> {
  if (!stream)
    return docker(args, { timeoutMs, signal }).then((r) => ({
      exitCode: r.exitCode,
      output: r.stdout + r.stderr,
    }));
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, {
      stdio: ['ignore', process.stderr, process.stderr],
      detached: true,
    });
    let stopped = false;
    const stop = () => {
      stopped = true;
      try {
        if (child.pid === undefined) child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group already exited.
      }
    };
    const timer =
      timeoutMs === undefined ? undefined : setTimeout(stop, timeoutMs);
    if (signal?.aborted) stop();
    else signal?.addEventListener('abort', stop, { once: true });
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    };
    child.on('error', (error: NodeJS.ErrnoException) => {
      done();
      reject(
        error.code === 'ENOENT'
          ? new DockerRequiredError(
              'agentpicks requires Docker, and no docker command is on PATH. Install Docker and try again.',
            )
          : error,
      );
    });
    child.on('close', (code) => {
      done();
      resolve({ exitCode: stopped ? -1 : (code ?? 1), output: '' });
    });
  });
}
