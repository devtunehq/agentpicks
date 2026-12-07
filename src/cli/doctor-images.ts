/**
 * ABOUTME: `agentpicks doctor`'s image checks: the sandbox image, read through the same reuse check `run` applies
 * (`sandbox-image.ts`), with where it came from, or what the first run does when it isn't usable; and this version's
 * cached agent images with the disk each takes beyond the sandbox image, and the build cache `cleanup` removes. No
 * network call: the image's registry digests and recipe label say where it came from.
 */
import { z } from 'zod';

import { DOCKER_SANDBOX_LABEL, type DockerResult } from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import type { DoctorCheck } from './doctor';
import { RUNNER } from './help';
import type { HostIo } from './host';
import {
  AGENT_IMAGE_LABEL_VALUE,
  buildCacheFilter,
  dockerBytes,
  IMAGE_BUILD_CACHE_STEPS,
  imageBuilder,
  sandboxImageTag,
} from './image';
import {
  parseSandboxImage,
  publishedDigest,
  sandboxImageReuse,
  type PinnedImage,
} from './sandbox-image';
import { SELF_RUN_AGENTS } from './self-run-agents';

/** Every platform a sandbox image is built for. */
const PLATFORMS: SandboxPlatform[] = ['linux/amd64', 'linux/arm64'];

// The two-agent review used about 9 GB with build cache. Its images alone used about 5 GB.
const CLEANUP_BYTES = 5e9;

/** Bytes in GB, to one decimal place below 100 GB. */
export function gb(bytes: number): string {
  return `${(bytes / 1e9).toFixed(bytes < 100e9 ? 1 : 0).replace(/\.0$/, '')} GB`;
}

/**
 * The sandbox image for this version: usable as `run` would reuse it, with its size and whether it was pulled from
 * ghcr.io (its digest there) or built here; otherwise what the first run does, pull or build (`noPull` is
 * `AGENTPICKS_NO_PULL`), whether no image holds the tag, one for another platform than Docker's does (when the Docker
 * check read one), or another image does. An inspect that failed for another reason than a missing image is a
 * warning: doctor couldn't check.
 */
export function sandboxImageCheck({
  platform,
  inspect,
  invocation,
  pin,
  recipeFor,
  noPull,
}: {
  platform: SandboxPlatform | null;
  inspect: DockerResult;
  invocation: string;
  pin: PinnedImage | null;
  /** The recipe this version builds for a platform; null when unknown. */
  recipeFor: (platform: SandboxPlatform) => string | null;
  noPull: boolean;
}): DoctorCheck {
  const tag = sandboxImageTag(RUNNER.version);
  const missing =
    inspect.exitCode !== 0 && /no such image/i.test(inspect.stderr);
  if (inspect.exitCode !== 0 && !missing)
    return {
      check: 'sandbox-image',
      status: 'warn',
      summary: `Sandbox image ${tag}: couldn't check`,
      fix: `Run ${invocation} doctor again; if it still fails, run docker version or restart Docker.`,
      data: { tag, built: null, sizeBytes: null, source: null },
    };
  const firstRun = noPull
    ? 'first run builds it; AGENTPICKS_NO_PULL is set'
    : pin
      ? 'first run pulls it from ghcr.io'
      : 'first run builds it';
  const unusable = (state: string): DoctorCheck => ({
    check: 'sandbox-image',
    status: 'ok',
    summary: `Sandbox image ${tag}: ${state} (${firstRun})`,
    data: { tag, built: false, sizeBytes: null, source: null },
  });
  if (missing) return unusable('not on this machine yet');
  const image = parseSandboxImage(inspect.stdout);
  if (platform !== null && image.platform !== platform)
    return unusable(`not on this machine for ${platform} yet`);
  // With Docker's platform unknown, the image's own is the one `run` would compare it with.
  const own = platform ?? PLATFORMS.find((p) => p === image.platform);
  const recipe = own ? recipeFor(own) : null;
  if (sandboxImageReuse(image, platform, pin, recipe) === null)
    return unusable("the image with this tag isn't this version's");
  const digest = publishedDigest(image);
  const size = image.bytes === null ? '' : `, ${gb(image.bytes)}`;
  return {
    check: 'sandbox-image',
    status: 'ok',
    summary: `Sandbox image ${tag}${size}, ${digest ? `pulled from ghcr.io (${digest.slice(0, 'sha256:'.length + 8)})` : 'built here'}`,
    data: {
      tag,
      built: true,
      sizeBytes: image.bytes,
      source: digest ? 'pulled' : 'built-here',
    },
  };
}

/** An image's size, as Docker reports it (an agent image's includes the layers it is built on), and its layers. */
export interface ImageSize {
  bytes: number;
  /** Null when Docker didn't report them. */
  layers: string[] | null;
}

/** `{{.Size}} {{json .RootFS.Layers}}` from `docker image inspect`, or null when it isn't that. */
function imageSize(text: string): ImageSize | null {
  const [size = '', layers = ''] = text.trim().split(' ');
  const bytes = Number(size);
  if (size === '' || !Number.isFinite(bytes)) return null;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(layers);
  } catch {
    // No layers to compare: the image is counted whole.
  }
  return {
    bytes,
    layers:
      Array.isArray(parsed) && parsed.every((l) => typeof l === 'string')
        ? parsed
        : null,
  };
}

/**
 * This runner version's cached agent images (`ensureAgentImage`), found by their label, then sized in one inspect,
 * both under doctor's Docker deadline (`ask`). Null when Docker didn't list or size them.
 */
export async function readAgentImages(
  ask: (args: string[]) => Promise<DockerResult>,
): Promise<(ImageSize & { tag: string })[] | null> {
  const ls = await ask([
    'image',
    'ls',
    '--filter',
    `label=${DOCKER_SANDBOX_LABEL}=${AGENT_IMAGE_LABEL_VALUE}`,
    '--filter',
    `label=${DOCKER_SANDBOX_LABEL}.version=${RUNNER.version}`,
    '--format',
    '{{.Repository}}:{{.Tag}}',
  ]);
  if (ls.exitCode !== 0) return null;
  const tags = ls.stdout
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => tag && !tag.includes('<none>'));
  if (tags.length === 0) return [];
  const inspect = await ask([
    'image',
    'inspect',
    '--format',
    '{{.Size}} {{json .RootFS.Layers}}',
    ...tags,
  ]);
  const sizes = inspect.stdout.trim().split('\n').map(imageSize);
  if (
    inspect.exitCode !== 0 ||
    sizes.length !== tags.length ||
    sizes.includes(null)
  )
    return null;
  return tags.map((tag, i) => ({ tag, ...sizes[i]! }));
}

/** The fields of a `docker buildx du --format json` line `readBuildCache` reads. */
const BuildCacheRecord = z.object({
  Description: z.string(),
  Shared: z.boolean(),
  Size: z.string(),
});

/**
 * The bytes the build cache records `cleanup` removes (`IMAGE_BUILD_CACHE_STEPS`) hold on the builder `docker build`
 * used, read with `docker buildx du`, one filter at a time, under doctor's Docker deadline (`ask`); it changes
 * nothing. Only a record with a step's whole description counts, so a buildx that ignores the filter adds nothing.
 * A record BuildKit reports as shared is left out, since its disk may be the cached images' own layers: the figure
 * can read below `docker system df` and below what `cleanup` frees. Null when the builder can't be known or Docker
 * doesn't answer every read with records it can parse: no buildx, a buildx without `du --format`, or any failure.
 */
export async function readBuildCache(
  ask: (args: string[]) => Promise<DockerResult>,
  host: Pick<HostIo, 'env' | 'home' | 'readFile'>,
): Promise<number | null> {
  const builder = await imageBuilder(ask, host);
  if (builder === null) return null;
  const sizes = await Promise.all(
    IMAGE_BUILD_CACHE_STEPS.map(async (step) => {
      const du = await ask([
        'buildx',
        'du',
        '--builder',
        builder,
        '--filter',
        buildCacheFilter(step),
        '--format',
        'json',
      ]);
      if (du.exitCode !== 0) return null;
      let total = 0;
      for (const line of du.stdout.split('\n').filter((l) => l.trim())) {
        let record;
        try {
          record = BuildCacheRecord.parse(JSON.parse(line));
        } catch {
          return null;
        }
        if (record.Description !== step || record.Shared) continue;
        // Docker's docs show a bare byte count; buildx 0.38 prints a size with a unit (`4.096kB`).
        const bytes = /^\d+$/.test(record.Size)
          ? Number(record.Size)
          : dockerBytes(record.Size);
        if (bytes === null) return null;
        total += bytes;
      }
      return total;
    }),
  );
  return sizes.reduce<number | null>(
    (sum, bytes) => (sum === null || bytes === null ? null : sum + bytes),
    0,
  );
}

/** The sandbox image's size and layers from its inspect (`SANDBOX_IMAGE_FORMAT`), or null when Docker didn't report them. */
export function sandboxImage(inspect: DockerResult): ImageSize | null {
  if (inspect.exitCode !== 0) return null;
  const { bytes, layers } = parseSandboxImage(inspect.stdout);
  return bytes === null ? null : { bytes, layers };
}

/**
 * One line naming each cached agent image with the disk it takes, and their total, then the build cache `cleanup`
 * removes (`readBuildCache`), so the cost is visible before `cleanup`; none when there are no images and no
 * cache to show. An agent image whose layers start with the sandbox image's holds them, so it is counted beyond the
 * sandbox image, and the lines add up to what Docker's disk holds; one built on an older build of the sandbox image
 * (rebuilt for this version since), or whose layers Docker didn't report, is counted whole. A build cache Docker
 * didn't report (`buildCache` null) is left out of the line and the cleanup threshold. Docker's error text is never
 * printed.
 */
export function agentImagesCheck(
  images: (ImageSize & { tag: string })[] | null,
  sandbox: ImageSize | null,
  buildCache: number | null,
  invocation: string,
): DoctorCheck[] {
  if (images === null)
    return [
      {
        check: 'agent-images',
        status: 'warn',
        summary: "Agent images: couldn't check",
        fix: `Run ${invocation} doctor again; if it still fails, run docker version or restart Docker.`,
        data: {
          count: null,
          totalBytes: null,
          images: null,
          buildCacheBytes: buildCache,
        },
      },
    ];
  // Below 0.05 GB it would read as 0 GB.
  const cache =
    buildCache !== null && gb(buildCache) !== gb(0) ? gb(buildCache) : null;
  if (images.length === 0 && cache === null) return [];
  const own = images.map(({ tag, bytes, layers }) => {
    const base =
      sandbox?.layers?.length &&
      sandbox.layers.every((layer, i) => layers?.[i] === layer)
        ? sandbox.bytes
        : null;
    return {
      tag,
      name: agentImageName(tag),
      bytes: base === null ? bytes : Math.max(0, bytes - base),
      beyond: base !== null,
    };
  });
  const total = own.reduce((sum, image) => sum + image.bytes, 0);
  const all = own.every((image) => image.beyond);
  // Said once when it holds for every image, else on each image it holds for.
  const beyond = ' beyond the sandbox image';
  const named =
    own.length === 0
      ? null
      : `Agent images, ${gb(total)}${all ? beyond : ''}: ${own.map((image) => `${image.name} ${gb(image.bytes)}${!all && image.beyond ? beyond : ''}`).join(', ')}`;
  return [
    {
      check: 'agent-images',
      status: 'ok',
      details:
        total + (sandbox?.bytes ?? 0) + (buildCache ?? 0) >= CLEANUP_BYTES
          ? `Run ${invocation} cleanup to remove Agent Picks images and their build cache.`
          : undefined,
      // With no agent image of this version, the line names only the cache: older versions' images may remain.
      summary:
        named === null
          ? `Agent Picks build cache, ${cache}`
          : `${named}${cache ? `; build cache ${cache}` : ''}`,
      data: {
        count: images.length,
        totalBytes: total,
        images: own.map((image) => ({
          tag: image.tag,
          sizeBytes: image.bytes,
          beyondSandboxImage: image.beyond,
        })),
        buildCacheBytes: buildCache,
      },
    },
  ];
}

/** The agent and version an agent image's tag (`agentImageTag`) names, or the tag itself when it names none. */
function agentImageName(tag: string): string {
  const prefix = `${sandboxImageTag(RUNNER.version)}-`;
  const [, kind, version] =
    /^([a-z_]+)-(.+)-[0-9a-f]{12}$/.exec(
      tag.startsWith(prefix) ? tag.slice(prefix.length) : '',
    ) ?? [];
  const agent = SELF_RUN_AGENTS.find((a) => a.kind === kind);
  return agent && version ? `${agent.name} ${version}` : tag;
}
