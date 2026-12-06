/**
 * ABOUTME: The sandbox image a self-run's agent images build on, `agentpicks-sandbox:<version>`. A local image under
 * that tag is reused only when it is for the run's platform and is either the image the release published (its
 * digest, pinned in the package's `docker/images.json`) or a local build of the recipe this version builds (its
 * recipe label). Otherwise the published image is pulled by digest and tagged, and when the pull fails, or no pull
 * is allowed (`AGENTPICKS_NO_PULL`, or no `images.json` in a monorepo checkout), the same recipe is built here. Either
 * way older versions' images are removed after. `doctor` reads the image through the same check.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { z } from 'zod';

import { sandboxArchitecture } from '../assets/architecture';
import {
  sandboxImageContext,
  writeSandboxImageContext,
} from '../sandbox-image/context';
import { DOCKER_SANDBOX_LABEL, docker } from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import type { HostIo } from './host';
import {
  buildFailure,
  builderEnv,
  dockerBuild,
  type DockerBuild,
  type DockerRun,
  remoteBuilderMessage,
  removeOlderImages,
  sandboxImageTag,
} from './image';

/** Where the release publishes the sandbox image. */
export const PUBLISHED_SANDBOX_REPOSITORY =
  'ghcr.io/devtunehq/agentpicks-sandbox';

/** The label holding the recipe hash a sandbox image was built from (`sandboxImageContext`). */
export const RECIPE_LABEL = `${DOCKER_SANDBOX_LABEL}.recipe`;

/** The published image the package pins: `<repository>@<digest>`. */
export interface PinnedImage {
  ref: string;
  digest: string;
}

/**
 * The published image `<dockerfileDir>/images.json` pins, or null when there is no such file (a monorepo checkout).
 * Only the release writes the file, after pulling the image back anonymously, so one that doesn't name an image of
 * the published repository by digest is a broken install and refused.
 */
export function pinnedImage(
  dockerfileDir: string,
  readFile: HostIo['readFile'],
): PinnedImage | null {
  const path = join(dockerfileDir, 'images.json');
  const text = readFile(path);
  if (text === null) return null;
  const ref = imagesJson.safeParse(json(text)).data?.sandbox ?? '';
  const digest = ref.slice(`${PUBLISHED_SANDBOX_REPOSITORY}@`.length);
  if (
    !ref.startsWith(`${PUBLISHED_SANDBOX_REPOSITORY}@`) ||
    !/^sha256:[0-9a-f]{64}$/.test(digest)
  )
    throw new Error(
      `${path} doesn't name the sandbox image by digest. Reinstall @devtune/agentpicks.`,
    );
  return { ref, digest };
}

/** `images.json` as the release writes it. */
const imagesJson = z.object({ sandbox: z.string() });

/** `text` parsed as JSON, or null when it isn't JSON. */
function json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The recipe hash of the sandbox image this version builds for `platform`, from the Dockerfile shipped in
 * `dockerfileDir`; null when that file can't be read.
 */
export function localRecipe(
  dockerfileDir: string,
  platform: SandboxPlatform,
  readFile: HostIo['readFile'],
): string | null {
  const base = readFile(join(dockerfileDir, 'Dockerfile'));
  return base === null
    ? null
    : sandboxImageContext(base, sandboxArchitecture(platform)).recipe;
}

/** `docker image inspect`'s format for a sandbox image, read by `parseSandboxImage`. */
export const SANDBOX_IMAGE_FORMAT =
  '{{.Os}}/{{.Architecture}} {{.Size}} {{json .RootFS.Layers}} {{json .RepoDigests}} {{json .Config.Labels}}';

/** A sandbox image as Docker describes it. */
export interface SandboxImageState {
  platform: string;
  bytes: number | null;
  /** Null when Docker didn't report them. */
  layers: string[] | null;
  /** `<repository>@<digest>` for each registry digest Docker knows the image by. */
  repoDigests: string[];
  recipe: string | null;
}

/** One `SANDBOX_IMAGE_FORMAT` line; a field Docker left out reads as unknown or empty. */
export function parseSandboxImage(text: string): SandboxImageState {
  const [platform = '', size = '', layers = '', digests = '', ...labels] = text
    .trim()
    .split(' ');
  const recipe = z
    .record(z.string(), z.unknown())
    .safeParse(json(labels.join(' '))).data?.[RECIPE_LABEL];
  const bytes = Number(size);
  return {
    platform,
    bytes: size !== '' && Number.isFinite(bytes) ? bytes : null,
    layers: z.array(z.string()).safeParse(json(layers)).data ?? null,
    repoDigests: z.array(z.string()).safeParse(json(digests)).data ?? [],
    recipe: typeof recipe === 'string' ? recipe : null,
  };
}

/**
 * How a sandbox image may be reused for `platform`: `pulled` when Docker knows it by the pinned digest (compared by
 * digest, since Docker also lists a digest under each local tag's name), `built` when its recipe label is the recipe
 * this version builds, null when neither holds or it is for another platform. A null `platform` (unknown) matches
 * any.
 */
export function sandboxImageReuse(
  image: SandboxImageState,
  platform: SandboxPlatform | null,
  pin: PinnedImage | null,
  recipe: string | null,
): 'pulled' | 'built' | null {
  if (platform !== null && image.platform !== platform) return null;
  if (pin && image.repoDigests.some((ref) => ref.endsWith(`@${pin.digest}`)))
    return 'pulled';
  return recipe !== null && image.recipe === recipe ? 'built' : null;
}

/** The digest Docker knows an image by in the published repository, or null for an image never pulled from it. */
export function publishedDigest(image: SandboxImageState): string | null {
  const ref = image.repoDigests.find((r) =>
    r.startsWith(`${PUBLISHED_SANDBOX_REPOSITORY}@`),
  );
  return ref ? ref.slice(ref.indexOf('@') + 1) : null;
}

/** Whether the pull is turned off: `AGENTPICKS_NO_PULL` set to a non-empty value. */
export function pullDisabled(env: HostIo['env']): boolean {
  return Boolean(env.AGENTPICKS_NO_PULL);
}

/** The first line of a failed Docker command's error, else of its output, else its exit code. */
function firstErrorLine(r: {
  exitCode: number;
  stdout: string;
  stderr: string;
}): string {
  const line = (text: string) =>
    text
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean);
  return line(r.stderr) ?? line(r.stdout) ?? `docker exit ${r.exitCode}`;
}

/**
 * This runner version's sandbox image for `platform`. The image under its tag is reused when `sandboxImageReuse`
 * allows it. Otherwise, with a pin (`images.json`) and no `AGENTPICKS_NO_PULL` in `env`, the pinned image is pulled for
 * the platform by digest and tagged; Docker's output is kept, never printed. When that pull fails, `notice` gets one
 * line saying so, with Docker's first error line, and the image is built here from the same recipe, labelled as the
 * published image is, replacing whatever held the tag, on the classic builder when Docker has no buildx
 * (`builderEnv`). An image pulled or built that still fails the check is not
 * used. Every other runner version's labelled image is removed once this one is in place. `before` runs just before
 * a pull or build starts (its stage), and refuses it by throwing. With `verbose` the build's output streams to
 * stderr; otherwise only a failed build shows it, as the end of its output in the error. Aborting `signal` stops a
 * pull or build, and no tag is written for an interrupted pull. Two invocations at once may both pull, tagging the
 * same digest (harmless), or one may build while the other pulls: the tag ends on whichever finished last, both pass
 * the check, and the other image stays, untagged, until `cleanup`.
 */
export async function ensureSandboxImage({
  version,
  platform,
  dockerfileDir,
  readFile,
  env,
  run = docker,
  build = dockerBuild,
  before,
  notice = () => {},
  verbose = false,
  signal,
}: {
  version: string;
  platform: SandboxPlatform;
  /** The package's `docker` directory: the shipped Dockerfile and, in a release, `images.json`. */
  dockerfileDir: string;
  readFile: HostIo['readFile'];
  env: HostIo['env'];
  run?: DockerRun;
  build?: DockerBuild;
  before?: (step: 'pull' | 'build') => Promise<void>;
  notice?: (line: string) => void;
  verbose?: boolean;
  /** Stops a pull or build: an interrupt. */
  signal?: AbortSignal;
}): Promise<{
  tag: string;
  source: 'present' | 'pulled' | 'built';
  removed: string[];
}> {
  const tag = sandboxImageTag(version);
  const pin = pinnedImage(dockerfileDir, readFile);
  const base = readFile(join(dockerfileDir, 'Dockerfile'));
  if (base === null)
    throw new Error(
      `${join(dockerfileDir, 'Dockerfile')} can't be read, so agentpicks can't check or build its sandbox image. Reinstall @devtune/agentpicks.`,
    );
  const context = sandboxImageContext(base, sandboxArchitecture(platform));
  const usable = async () => {
    const inspect = await run([
      'image',
      'inspect',
      '--format',
      SANDBOX_IMAGE_FORMAT,
      tag,
    ]);
    return (
      inspect.exitCode === 0 &&
      sandboxImageReuse(
        parseSandboxImage(inspect.stdout),
        platform,
        pin,
        context.recipe,
      ) !== null
    );
  };
  if (await usable()) return { tag, source: 'present', removed: [] };
  if (pin && !pullDisabled(env)) {
    await before?.('pull');
    const failure = await pull(pin, tag, platform, run, signal, usable);
    if (failure === null)
      return {
        tag,
        source: 'pulled',
        removed: await removeOlderImages(version, run),
      };
    notice(
      `Couldn't pull the sandbox image from ghcr.io: ${failure}. Building it here instead.`,
    );
  }
  await before?.('build');
  const dir = mkdtempSync(join(tmpdir(), 'agentpicks-sandbox-image-'));
  try {
    writeSandboxImageContext(dir, context);
    const env = await builderEnv(run);
    const { exitCode: code, output } = await build(
      [
        'build',
        '--platform',
        platform,
        '--label',
        `${DOCKER_SANDBOX_LABEL}=image`,
        '--label',
        `${DOCKER_SANDBOX_LABEL}.version=${version}`,
        '--label',
        `${RECIPE_LABEL}=${context.recipe}`,
        '--tag',
        tag,
        dir,
      ],
      { stream: verbose, signal, ...(env ? { env } : {}) },
    );
    signal?.throwIfAborted();
    if (code !== 0)
      throw new Error(
        `Building the sandbox image ${tag} failed (docker build exit ${code})${buildFailure(verbose, output)}`,
      );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  if (!(await usable())) throw new Error(remoteBuilderMessage(tag, platform));
  return {
    tag,
    source: 'built',
    removed: await removeOlderImages(version, run),
  };
}

/**
 * Pulls `pin` for `platform` and tags it `tag`; null once the tag passes `usable`, else why not, as one line. Docker's
 * own words are its first error line. Nothing is tagged once `signal` has aborted, which throws.
 */
async function pull(
  pin: PinnedImage,
  tag: string,
  platform: SandboxPlatform,
  run: DockerRun,
  signal: AbortSignal | undefined,
  usable: () => Promise<boolean>,
): Promise<string | null> {
  const pulled = await run(['pull', '--platform', platform, pin.ref], {
    signal,
  });
  signal?.throwIfAborted();
  if (pulled.exitCode !== 0) return firstErrorLine(pulled);
  const tagged = await run(['tag', pin.ref, tag]);
  if (tagged.exitCode !== 0) return firstErrorLine(tagged);
  return (await usable())
    ? null
    : `Docker has no ${pin.ref} for ${platform} after the pull`;
}
