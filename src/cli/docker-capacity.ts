/**
 * ABOUTME: Whether Docker has room for more than one `run` at once, checked once the sandbox image is ready and before
 * any run starts. CPUs and memory are read from `docker info`, which on Docker Desktop is the VM, not the host; free
 * disk space from `df` in a container of the sandbox image. Each run takes 2 CPUs, 5 GB of memory and 15 GB of disk,
 * with 5 GB of disk kept spare and 0.6 GB more for each agent image still to build (an estimate). An explicit
 * `--concurrency <n>` refuses when they don't fit; the default of 2 at once goes one at a time instead, and says why.
 * A value Docker doesn't return is named, never guessed: it allows one run at a time.
 */
import {
  DOCKER_SANDBOX_CPUS,
  DOCKER_SANDBOX_DISK_CAP_BYTES,
  DOCKER_SANDBOX_MIN_FREE_BYTES,
  docker,
} from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import { DEFAULT_CONCURRENCY, MAX_CONCURRENCY } from './args';
import type { HostAgent } from './discover';
import { DISK_PROBE_TIMEOUT_MS, freeSpaceProbe } from './docker-disk';
import { agentImageReady, type DockerRun } from './image';

/** Docker memory each run at once takes: the sandbox's 4 GB limit (`DOCKER_SANDBOX_MEMORY`) and headroom. */
const RUN_MEMORY_BYTES = 5e9;
/** Docker disk kept free beside the runs' own writes. */
const SPARE_DISK_BYTES =
  DOCKER_SANDBOX_MIN_FREE_BYTES - DOCKER_SANDBOX_DISK_CAP_BYTES;
/** Docker disk an agent image's build takes, image and cache: an estimate until the images' sizes are measured. */
const AGENT_IMAGE_BUILD_BYTES = 0.6e9;

/** `--concurrency` asks for more runs at once than Docker has room for, or than can be known. */
export class DockerCapacityError extends Error {
  override readonly name = 'DockerCapacityError';
}

/** What Docker has for runs at once; null where Docker returned no usable value. */
export interface DockerCapacity {
  cpus: number | null;
  memoryBytes: number | null;
  freeBytes: number | null;
  /** Agent images no run has built yet, each of which a run builds before its sandbox starts. */
  builds: number;
}

/**
 * Refuses with `DockerCapacityError` when `concurrency` runs at once, of the invocation's `runs`, need more than Docker
 * has, or when Docker didn't return a value the check needs. `image` is the sandbox image, ready; `agents` are the
 * invocation's agents.
 */
export async function assertDockerCapacity({
  concurrency,
  runs,
  image,
  platform,
  session,
  agents,
  run = (args) => docker(args, { timeoutMs: DISK_PROBE_TIMEOUT_MS }),
}: {
  concurrency: number;
  runs: number;
  image: string;
  platform: SandboxPlatform;
  session: string;
  agents: Pick<HostAgent, 'kind' | 'sandboxVersion'>[];
  run?: DockerRun;
}): Promise<void> {
  if (Math.min(concurrency, runs) <= 1) return;
  const capacity = await readDockerCapacity({
    image,
    platform,
    session,
    agents,
    run,
  });
  const refusal = capacityRefusal(concurrency, capacity, image, runs);
  if (refusal) throw new DockerCapacityError(refusal);
}

/**
 * For `run`'s default of `DEFAULT_CONCURRENCY` at once, with more runs than one: null when Docker has room for them,
 * else the line saying the runs go one after another, and why. Takes what `assertDockerCapacity` takes but `concurrency`.
 */
export async function defaultCapacityFallback(
  options: Omit<Parameters<typeof assertDockerCapacity>[0], 'concurrency'>,
): Promise<string | null> {
  const {
    image,
    run = (args) => docker(args, { timeoutMs: DISK_PROBE_TIMEOUT_MS }),
  } = options;
  const capacity = await readDockerCapacity({ ...options, run });
  const short = shortfall(DEFAULT_CONCURRENCY, capacity, image);
  if (short === null) return null;
  if ('unread' in short)
    return `agentpicks couldn't read Docker's ${short.unread.join(' or ')}, so the runs go one after another.`;
  // The formula can find room for none: one still goes, as --concurrency 1 runs without a check.
  const room =
    short.allowed >= 1
      ? 'Docker has room for one run at a time'
      : `Docker lacks room for ${DEFAULT_CONCURRENCY} runs at once`;
  return `${room} (${DEFAULT_CONCURRENCY} runs at once need ${short.need}, and Docker has ${short.has}), so the runs go one after another.`;
}

async function readDockerCapacity({
  image,
  platform,
  session,
  agents,
  run,
}: {
  image: string;
  platform: SandboxPlatform;
  session: string;
  agents: Pick<HostAgent, 'kind' | 'sandboxVersion'>[];
  run: DockerRun;
}): Promise<DockerCapacity> {
  const info = await run(['info', '--format', '{{.NCPU}} {{.MemTotal}}']);
  const [cpus, memory] =
    info.exitCode === 0 ? info.stdout.trim().split(/\s+/) : [];
  const df = await run(freeSpaceProbe(image, platform, session));
  const free =
    df.exitCode === 0 ? df.stdout.trim().split('\n').at(-1)?.trim() : undefined;
  // One build per agent and version, however many of the invocation's agents name it.
  const unique = new Map(
    agents.map((agent) => [`${agent.kind}\0${agent.sandboxVersion}`, agent]),
  );
  let builds = 0;
  for (const agent of unique.values()) {
    if (!(await agentImageReady({ sandbox: image, agent, platform, run })))
      builds++;
  }
  return {
    cpus: positive(cpus),
    memoryBytes: positive(memory),
    freeBytes: free !== undefined && /^\d+$/.test(free) ? Number(free) : null,
    builds,
  };
}

/** What each of several runs at once needs of Docker's memory, as the check reads it (`RUN_MEMORY_BYTES`). */
export function runsAtOnceMemory(): string {
  return `Each run at once needs ${gb(RUN_MEMORY_BYTES)} of Docker's memory.`;
}

/** A whole number above 0; Docker reports 0 for a value it doesn't know. */
function positive(value: string | undefined): number | null {
  return value !== undefined && /^\d+$/.test(value) && Number(value) > 0
    ? Number(value)
    : null;
}

/**
 * Why `concurrency` runs at once can't go ahead on `capacity`, naming the resource that limits them, what they need
 * and what Docker has, then the most that fit; or the value Docker didn't return. With fewer `runs` than
 * `concurrency`, only that many go at once, and only they are checked. Null when they fit, or for 1.
 */
export function capacityRefusal(
  concurrency: number,
  capacity: DockerCapacity,
  image: string,
  runs = concurrency,
): string | null {
  const atOnce = Math.min(concurrency, runs);
  const short = shortfall(atOnce, capacity, image);
  if (short === null) return null;
  if ('unread' in short)
    return `--concurrency ${concurrency} needs Docker's CPUs, memory and free disk space, and agentpicks couldn't read ${short.unread.map((value) => `its ${value}`).join(' or ')}. Use --concurrency 1.`;
  const asked =
    atOnce === concurrency
      ? `--concurrency ${concurrency} needs`
      : `${atOnce} runs at once need`;
  return `${asked} ${short.need}, and Docker has ${short.has}. ${short.allowed <= 1 ? 'Use --concurrency 1.' : `Use --concurrency ${short.allowed} or less.`}`;
}

/**
 * What stops `atOnce` runs going at once on `capacity`: the values Docker didn't return, or the limiting resource,
 * with what the runs need, what Docker has and the most that fit. Null when they fit, or for 1.
 */
function shortfall(
  atOnce: number,
  capacity: DockerCapacity,
  image: string,
):
  | { unread: string[] }
  | { need: string; has: string; allowed: number }
  | null {
  if (atOnce <= 1) return null;
  const { cpus, memoryBytes, freeBytes, builds } = capacity;
  if (cpus === null || memoryBytes === null || freeBytes === null) {
    const unread = [
      cpus === null ? "CPUs (docker info's NCPU)" : null,
      memoryBytes === null ? "memory (docker info's MemTotal)" : null,
      freeBytes === null
        ? `free disk space (df in a container from ${image})`
        : null,
    ].filter((value) => value !== null);
    return { unread };
  }
  const buildBytes = builds * AGENT_IMAGE_BUILD_BYTES;
  const limits = [
    {
      slots: Math.floor(cpus / DOCKER_SANDBOX_CPUS),
      need: `${atOnce * DOCKER_SANDBOX_CPUS} CPUs`,
      has: `${cpus}`,
    },
    {
      slots: Math.floor(memoryBytes / RUN_MEMORY_BYTES),
      need: `${gb(atOnce * RUN_MEMORY_BYTES)} of Docker memory`,
      has: gb(memoryBytes, Math.floor),
    },
    {
      slots: Math.floor(
        (freeBytes - SPARE_DISK_BYTES - buildBytes) /
          DOCKER_SANDBOX_DISK_CAP_BYTES,
      ),
      need: `${gb(atOnce * DOCKER_SANDBOX_DISK_CAP_BYTES + SPARE_DISK_BYTES + buildBytes)} free on Docker's disk`,
      has: `${gb(freeBytes, Math.floor)} free`,
    },
  ];
  const limit = limits.reduce((least, each) =>
    each.slots < least.slots ? each : least,
  );
  const allowed = Math.min(MAX_CONCURRENCY, limit.slots);
  return atOnce <= allowed
    ? null
    : { need: limit.need, has: limit.has, allowed };
}

/**
 * Bytes as gigabytes, to one decimal place where there is one: 20 GB, 15.6 GB. What Docker has is rounded down
 * (`Math.floor`), so it never reads as the need it falls short of.
 */
function gb(
  bytes: number,
  round: (tenths: number) => number = Math.round,
): string {
  return `${round(bytes / 1e8 + 1e-6) / 10} GB`;
}
