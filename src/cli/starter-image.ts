/**
 * ABOUTME: The Rails starter app (`SAVED_STARTER`) installed once for several runs: an image built on an agent's, by a
 * run's own install steps, that later runs of the app with that agent start from. It is only a shortcut: whatever goes
 * wrong with it, the runs start from the agent's image and install the app themselves.
 */
import {
  SAVED_STARTER,
  STARTER_IMAGE_COPY,
  STARTER_IMAGE_RUN,
  starterImageAssets,
} from '../assets/sandbox-assets';
import { bundleManifestSchema } from '../bundle/schema';
import {
  assertFreeSpace,
  DOCKER_SANDBOX_DISK_CAP_BYTES,
  DOCKER_SANDBOX_MIN_FREE_BYTES,
  docker,
} from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import type { HostAgent } from './discover';
import { knownDockerFailure } from './docker-setup';
import { RUNNER } from './help';
import {
  buildImage,
  type DockerRun,
  freeSpaceArgs,
  imageBuilder,
  imageFor,
  recipeDigest,
} from './image';
import {
  agentStages,
  installingStarter,
  type RunProgress,
} from './run-progress';
import { findBundles, readJson } from './upload';

/** Docker disk a starter image's build takes, image and cache: rounded up from the 1.3 GB measured. */
const BUILD_BYTES = 1.5e9;
/** How long looking for a starter image, building it and checking it may hold up a run, which can go on without it. */
const LIMIT_SEC = 300;
/** The installs, by one agent version, from which saving the image costs a command no time: it is one of them. */
const WORTH_INSTALLS = 2;

/**
 * Whether this command should build the image for `agent`: when its own `installs` of the app, with the runs
 * an earlier command of this version left in `outDir`, first reach `WORTH_INSTALLS`. Only the command that reaches it
 * builds, so an image that can't be built holds up one command, not each later one.
 */
export function worthStarterImage({
  outDir,
  agent,
  installs,
}: {
  outDir: string;
  agent: Pick<HostAgent, 'kind' | 'sandboxVersion'>;
  installs: number;
}): boolean {
  let dirs: string[] = [];
  try {
    dirs = findBundles(outDir, {}, { allowEmpty: true });
  } catch {
    // A folder that can't be read counts as one with no runs.
  }
  let earlier = 0;
  for (const dir of dirs) {
    try {
      const { stack, ...run } = bundleManifestSchema.parse(
        readJson(dir, 'manifest.json'),
      );
      if (
        stack?.starter === SAVED_STARTER &&
        run.agent.kind === agent.kind &&
        run.agent.version === agent.sandboxVersion &&
        run.runner.version === RUNNER.version &&
        ++earlier >= WORTH_INSTALLS
      )
        return false;
    } catch {
      // A record that can't be read is not a run of the app; the others still count.
    }
  }
  return earlier + installs >= WORTH_INSTALLS;
}

/**
 * Starts a run's sandbox (`start`) from the image that holds the app installed on the agent's image, or from the
 * agent's, whose run installs the app itself. The first run missing the image builds it, once, when `build` is set, on
 * its own stage, while the others wait. The agent's image is used when there is none, Docker's disk lacks room for it
 * beyond what the runs need, the images build on the classic builder (`builderEnv`), its build fails, or all of that
 * outlasts `LIMIT_SEC`; and when no sandbox starts from it, unless Docker names a cause of its own (`knownDockerFailure`). Once one run went without
 * it, so do the command's later ones. Aborting `signal` stops whatever is going and throws.
 * The classic builder would run the app's install scripts on Docker's shared bridge, which a run keeps them off, so the
 * build asks for BuildKit whatever this machine's DOCKER_BUILDKIT says. The image's tag extends the agent image's and
 * its label is the same, so what replaces or removes that image takes this one too.
 */
export function starterImage({
  build,
  runsAtOnce,
  platform,
  run = docker,
  signal,
}: {
  build: boolean;
  /** The invocation's runs at once, whose disk a build leaves free. */
  runsAtOnce: number;
  platform: SandboxPlatform;
  run?: DockerRun;
  signal?: AbortSignal;
}) {
  let built: Promise<void> | undefined;
  let building = false;
  let usable = true;
  const find = async (agentImage: string, stage: RunProgress['stage']) => {
    const limit = AbortSignal.timeout(LIMIT_SEC * 1000);
    const stop = signal ? AbortSignal.any([signal, limit]) : limit;
    const limited: DockerRun = (args, options) =>
      run(args, { ...options, signal: stop });
    const assets = starterImageAssets();
    const dockerfile = `FROM ${agentImage}\nCOPY ${STARTER_IMAGE_COPY}\nRUN ["bash", "-lc", "${STARTER_IMAGE_RUN}"]\n`;
    const tag = `${agentImage}-${SAVED_STARTER}-${recipeDigest(dockerfile, assets).slice(0, 12)}`;
    const save = async () => {
      const builder = await imageBuilder(limited);
      if (builder === null) return;
      assertFreeSpace(
        await limited(freeSpaceArgs(agentImage, platform)),
        tag,
        DOCKER_SANDBOX_MIN_FREE_BYTES +
          (runsAtOnce - 1) * DOCKER_SANDBOX_DISK_CAP_BYTES +
          BUILD_BYTES,
      );
      stop.throwIfAborted();
      building = true;
      stage(installingStarter(SAVED_STARTER));
      await buildImage({
        tag,
        dockerfile,
        dir: 'agentpicks-starter',
        assets,
        env: { DOCKER_BUILDKIT: '1', BUILDX_BUILDER: builder },
        platform,
        run: limited,
        signal: stop,
      }).finally(() => (building = false));
    };
    if (await imageFor(tag, platform, limited)) return tag;
    if (!build) return null;
    if (building) stage(agentStages.waiting(`the ${SAVED_STARTER} app`));
    await (built ??= save());
    return (await imageFor(tag, platform, limited)) ? tag : null;
  };
  return async <T>(
    agentImage: string,
    stage: RunProgress['stage'],
    start: (image: string) => Promise<T>,
  ): Promise<T> => {
    let saved: string | null = null;
    try {
      if (usable) saved = await find(agentImage, stage);
    } catch {
      // Without the image the run only takes longer.
    }
    signal?.throwIfAborted();
    if (saved)
      try {
        return await start(saved);
      } catch (error) {
        signal?.throwIfAborted();
        if (knownDockerFailure(error)) throw error;
      }
    usable = false;
    return start(agentImage);
  };
}
