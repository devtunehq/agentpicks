/**
 * ABOUTME: Covers the sandbox image step against a fake Docker daemon: reuse by the pinned digest or this version's
 * recipe, never by the tag alone; the pull by digest, then the tag; the local build of the published recipe when the
 * pull fails, isn't allowed or has no pin; an interrupted pull; and the recipe the CLI computes matching the one the
 * release's context script prints.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  SANDBOX_IMAGE_RUN,
  sandboxImageContext,
} from '../sandbox-image/context';
import type { SandboxPlatform } from '../sandbox/platform';
import { FAKE_DOCKER_DIR, fakeHost, SHIPPED_DOCKERFILE } from './fake-host';
import type { DockerBuild, DockerRun } from './image';
import {
  ensureSandboxImage,
  localRecipe,
  parseSandboxImage,
  pinnedImage,
  SANDBOX_IMAGE_FORMAT,
  sandboxImageReuse,
} from './sandbox-image';

const TAG = 'agentpicks-sandbox:0.2.0';
const DIGEST = `sha256:${'ab'.repeat(32)}`;
const REF = `ghcr.io/devtunehq/agentpicks-sandbox@${DIGEST}`;
const IMAGES_JSON = `${JSON.stringify({ sandbox: REF }, null, 2)}\n`;
const RECIPE = {
  'linux/amd64': sandboxImageContext(SHIPPED_DOCKERFILE, 'x86_64').recipe,
  'linux/arm64': sandboxImageContext(SHIPPED_DOCKERFILE, 'aarch64').recipe,
};
/** The labels the release gives the published image. */
const PUBLISHED_LABELS = {
  'dev.devtune.agentpicks': 'image',
  'dev.devtune.agentpicks.version': '0.2.0',
  'dev.devtune.agentpicks.recipe': RECIPE['linux/amd64'],
  'org.opencontainers.image.source': 'https://github.com/devtunehq/agentpicks',
};

interface Image {
  id: string;
  platform: string;
  repoDigests: string[];
  labels: Record<string, string>;
  tags: string[];
}

/**
 * A Docker daemon holding `images`: `pull` lands the pinned image for the platform asked (or `pulledPlatform`), or
 * answers `pullReply`,
 * `tag` and a build move a tag onto an image, `image inspect` reads the sandbox format, and `image ls` and
 * `image rm` list and remove labelled images, and `buildx version` answers unless `buildx` is false. Every call is
 * recorded; each build's Dockerfile and options are kept.
 */
function daemon({
  images = [],
  pullReply,
  pulledPlatform,
  buildx = true,
}: {
  images?: Omit<Image, 'id'>[];
  pullReply?: { exitCode: number; stdout?: string; stderr: string };
  /** The platform the pull lands, when not the one asked for. */
  pulledPlatform?: string;
  /** Whether Docker's buildx plugin is installed. */
  buildx?: boolean;
} = {}) {
  const store: Image[] = images.map((image, i) => ({
    ...image,
    id: `sha256:old${i}`,
  }));
  const calls: string[][] = [];
  const dockerfiles: string[] = [];
  const buildOptions: Parameters<DockerBuild>[1][] = [];
  const retag = (tag: string, image: Image) => {
    for (const each of store) each.tags = each.tags.filter((t) => t !== tag);
    image.tags.push(tag);
  };
  const ok = (stdout = '') => ({ exitCode: 0, stdout, stderr: '' });
  const run: DockerRun = async (args) => {
    calls.push(args);
    const [command, sub] = args;
    if (command === 'buildx' && sub === 'version')
      return buildx
        ? ok('github.com/docker/buildx v0.12.1\n')
        : {
            exitCode: 1,
            stdout: '',
            stderr: "docker: 'buildx' is not a docker command.\n",
          };
    if (command === 'pull') {
      if (pullReply) return { stdout: '', ...pullReply };
      const platform = pulledPlatform ?? args[2]!;
      // The reference then names the image pulled for that platform, as the classic image store keeps it.
      if (
        !store.some(
          (i) => i.repoDigests.includes(args[3]!) && i.platform === platform,
        )
      ) {
        for (const each of store)
          each.repoDigests = each.repoDigests.filter((r) => r !== args[3]);
        store.push({
          id: `sha256:pulled${store.length}`,
          platform,
          repoDigests: [args[3]!],
          labels: PUBLISHED_LABELS,
          tags: [],
        });
      }
      return ok(`Digest: ${DIGEST}\n`);
    }
    if (command === 'tag') {
      const image = store.find((i) => i.repoDigests.includes(args[1]!));
      if (!image) return { exitCode: 1, stdout: '', stderr: 'No such image\n' };
      retag(args[2]!, image);
      return ok();
    }
    if (command === 'image' && sub === 'inspect') {
      expect(args[3]).toBe(SANDBOX_IMAGE_FORMAT);
      const image = store.find((i) => i.tags.includes(args[4]!));
      if (!image)
        return {
          exitCode: 1,
          stdout: '',
          stderr: `Error: No such image: ${args[4]}\n`,
        };
      // As the containerd store lists it: a digest under the local tag's own name too.
      const digests = [
        ...image.repoDigests,
        ...image.tags.map((t) => `${t.split(':')[0]}@${image.id}`),
      ];
      return ok(
        `${image.platform} 2454884458 [] ${JSON.stringify(digests)} ${JSON.stringify(image.labels)}\n`,
      );
    }
    if (command === 'image' && sub === 'ls') {
      const filter = args[args.indexOf('--filter') + 1]!.slice('label='.length);
      const [key, value] = filter.split('=');
      return ok(
        store
          .filter(
            (i) =>
              key! in i.labels &&
              (value === undefined || i.labels[key!] === value),
          )
          .flatMap((i) =>
            i.tags.length
              ? i.tags.map((t) => `${i.id} ${t}`)
              : [`${i.id} <none>:<none>`],
          )
          .join('\n'),
      );
    }
    if (command === 'image' && sub === 'rm') {
      for (const ref of args.slice(3)) {
        const at = store.findIndex((i) => i.id === ref || i.tags.includes(ref));
        if (at >= 0) store.splice(at, 1);
      }
      return ok();
    }
    throw new Error(`unexpected docker ${args.join(' ')}`);
  };
  const build: DockerBuild = async (args, options) => {
    calls.push(args);
    buildOptions.push(options);
    dockerfiles.push(readFileSync(join(args.at(-1)!, 'Dockerfile'), 'utf8'));
    const labels = Object.fromEntries(
      args
        .filter((_, i) => args[i - 1] === '--label')
        .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
    );
    const image: Image = {
      id: `sha256:built${store.length}`,
      platform: args[args.indexOf('--platform') + 1]!,
      repoDigests: [],
      labels,
      tags: [],
    };
    store.push(image);
    retag(args[args.indexOf('--tag') + 1]!, image);
    return { exitCode: 0, output: '' };
  };
  return { run, build, calls, dockerfiles, buildOptions, store };
}

/** `ensureSandboxImage` for version 0.2.0 on `docker`, with `images.json` when `pinned`, recording its hooks. */
async function ensure(
  docker: ReturnType<typeof daemon>,
  {
    pinned = true,
    env = {},
    platform = 'linux/amd64',
    signal,
  }: {
    pinned?: boolean;
    env?: Record<string, string>;
    platform?: SandboxPlatform;
    signal?: AbortSignal;
  } = {},
) {
  const steps: string[] = [];
  const notices: string[] = [];
  const result = await ensureSandboxImage({
    version: '0.2.0',
    platform,
    dockerfileDir: FAKE_DOCKER_DIR,
    readFile: fakeHost({
      files: pinned ? { [`${FAKE_DOCKER_DIR}/images.json`]: IMAGES_JSON } : {},
    }).readFile,
    env,
    run: docker.run,
    build: docker.build,
    before: async (step) => void steps.push(step),
    notice: (line) => notices.push(line),
    signal,
  });
  return { result, steps, notices };
}

/** The first two words of each Docker call. */
const commands = (calls: string[][]) =>
  calls.map((call) => call.slice(0, call[0] === 'image' ? 2 : 1).join(' '));

/** The build the step runs: the published recipe's context, labelled as the published image is. */
function expectRecipeBuild(
  docker: ReturnType<typeof daemon>,
  platform: SandboxPlatform = 'linux/amd64',
) {
  const build = docker.calls.find((call) => call[0] === 'build')!;
  expect(build.slice(0, -1)).toEqual([
    'build',
    '--platform',
    platform,
    '--label',
    'dev.devtune.agentpicks=image',
    '--label',
    'dev.devtune.agentpicks.version=0.2.0',
    '--label',
    `dev.devtune.agentpicks.recipe=${RECIPE[platform]}`,
    '--tag',
    TAG,
  ]);
  expect(docker.dockerfiles).toEqual([
    sandboxImageContext(
      SHIPPED_DOCKERFILE,
      platform === 'linux/amd64' ? 'x86_64' : 'aarch64',
    ).files.find((f) => f.path === 'Dockerfile')!.content,
  ]);
  expect(docker.dockerfiles[0]).toContain(
    `RUN ["bash", "-lc", "${SANDBOX_IMAGE_RUN}"]`,
  );
}

describe('ensureSandboxImage', () => {
  it('pulls the pinned image by digest for the platform, then tags it, building nothing', async () => {
    const docker = daemon({
      images: [
        {
          platform: 'linux/amd64',
          repoDigests: [],
          labels: {
            'dev.devtune.agentpicks': 'image',
            'dev.devtune.agentpicks.version': '0.1.0',
          },
          tags: ['agentpicks-sandbox:0.1.0'],
        },
      ],
    });
    const { result, steps, notices } = await ensure(docker);
    expect(result).toEqual({
      tag: TAG,
      source: 'pulled',
      removed: ['agentpicks-sandbox:0.1.0'],
    });
    expect(steps).toEqual(['pull']);
    expect(notices).toEqual([]);
    expect(docker.calls).toContainEqual([
      'pull',
      '--platform',
      'linux/amd64',
      REF,
    ]);
    expect(docker.calls).toContainEqual(['tag', REF, TAG]);
    expect(commands(docker.calls)).toEqual([
      'image inspect',
      'pull',
      'tag',
      'image inspect',
      'image ls',
      'image ls',
      'image rm',
    ]);
  });

  it('builds the published recipe here, after one line, when the pull fails', async () => {
    const docker = daemon({
      pullReply: {
        exitCode: 1,
        stderr:
          'Error response from daemon: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host\nmore detail\n',
      },
    });
    const { result, steps, notices } = await ensure(docker);
    expect(notices).toEqual([
      `Couldn't pull the sandbox image from ghcr.io: Error response from daemon: Get "https://ghcr.io/v2/": dial tcp: lookup ghcr.io: no such host. Building it here instead.`,
    ]);
    expect(steps).toEqual(['pull', 'build']);
    expect(result).toEqual({ tag: TAG, source: 'built', removed: [] });
    expect(docker.calls.some((call) => call[0] === 'tag')).toBe(false);
    expectRecipeBuild(docker);
  });

  it('tries the pull again on the next run after a failed pull whose build failed too', async () => {
    const docker = daemon();
    let pulls = 0;
    const run: DockerRun = async (args, options) =>
      args[0] === 'pull' && pulls++ === 0
        ? { exitCode: 1, stdout: '', stderr: 'denied\n' }
        : docker.run(args, options);
    const attempt = (build: DockerBuild) =>
      ensureSandboxImage({
        version: '0.2.0',
        platform: 'linux/amd64',
        dockerfileDir: FAKE_DOCKER_DIR,
        readFile: fakeHost({
          files: { [`${FAKE_DOCKER_DIR}/images.json`]: IMAGES_JSON },
        }).readFile,
        env: {},
        run,
        build,
      });
    await expect(
      attempt(async () => ({ exitCode: 1, output: 'no network\n' })),
    ).rejects.toThrow('docker build exit 1');
    expect((await attempt(docker.build)).source).toBe('pulled');
    expect(pulls).toBe(2);
  });

  it.each([
    ['no images.json (a monorepo checkout)', { pinned: false }],
    ['AGENTPICKS_NO_PULL set', { env: { AGENTPICKS_NO_PULL: '1' } }],
  ])('builds with no pull when there is %s', async (_, options) => {
    const docker = daemon();
    const { result, steps, notices } = await ensure(docker, options);
    expect(result).toEqual({ tag: TAG, source: 'built', removed: [] });
    expect(steps).toEqual(['build']);
    expect(notices).toEqual([]);
    expect(docker.calls.some((call) => call[0] === 'pull')).toBe(false);
    expectRecipeBuild(docker);
  });

  it('builds on the classic builder when Docker has no buildx, and leaves the builder to Docker when it has', async () => {
    const without = daemon({ buildx: false });
    expect((await ensure(without, { pinned: false })).result.source).toBe(
      'built',
    );
    expect(without.buildOptions).toEqual([
      { stream: false, signal: undefined, env: { DOCKER_BUILDKIT: '0' } },
    ]);
    expectRecipeBuild(without);
    const withBuildx = daemon();
    await ensure(withBuildx, { pinned: false });
    expect(withBuildx.buildOptions).toEqual([
      { stream: false, signal: undefined },
    ]);
  });

  it("builds the arm64 recipe on an arm64 host, labelled with that recipe's hash", async () => {
    const docker = daemon();
    await ensure(docker, { pinned: false, platform: 'linux/arm64' });
    expectRecipeBuild(docker, 'linux/arm64');
    expect(RECIPE['linux/arm64']).not.toBe(RECIPE['linux/amd64']);
  });

  it.each([
    ['the pinned digest', [REF], {}],
    [
      'this version’s recipe',
      [],
      { 'dev.devtune.agentpicks.recipe': RECIPE['linux/amd64'] },
    ],
  ])(
    'reuses a tag holding %s for the platform, pulling and building nothing',
    async (_, repoDigests, labels) => {
      const envs: Record<string, string>[] = [{}, { AGENTPICKS_NO_PULL: '1' }];
      for (const env of envs) {
        const docker = daemon({
          images: [
            { platform: 'linux/amd64', repoDigests, labels, tags: [TAG] },
          ],
        });
        const { result, steps } = await ensure(docker, { env });
        expect(result).toEqual({ tag: TAG, source: 'present', removed: [] });
        expect(steps).toEqual([]);
        expect(commands(docker.calls)).toEqual(['image inspect']);
      }
    },
  );

  it.each([
    [
      'another image (another recipe, no digest)',
      {
        platform: 'linux/amd64',
        repoDigests: ['agentpicks-sandbox@sha256:handmade'],
        labels: { 'dev.devtune.agentpicks.recipe': 'sha256:older' },
      },
    ],
    [
      'an image with no recipe (an older agentpicks’ build)',
      { platform: 'linux/amd64', repoDigests: [], labels: {} },
    ],
    [
      'the published image for the other platform',
      {
        platform: 'linux/arm64',
        repoDigests: [REF],
        labels: PUBLISHED_LABELS,
      },
    ],
  ])('replaces a same-version tag on %s', async (_, held) => {
    for (const pinned of [true, false]) {
      const docker = daemon({ images: [{ ...held, tags: [TAG] }] });
      const { result } = await ensure(docker, { pinned });
      expect(result.source).toBe(pinned ? 'pulled' : 'built');
      const tagged = docker.store.find((i) => i.tags.includes(TAG))!;
      expect(tagged.platform).toBe('linux/amd64');
      // The replaced image stays, untagged and this version's, until cleanup.
      expect(docker.calls.some((call) => call[1] === 'rm')).toBe(false);
    }
  });

  it('builds here when the pulled image is not for the platform', async () => {
    const docker = daemon({ pulledPlatform: 'linux/arm64' });
    const { result, notices } = await ensure(docker);
    expect(notices).toEqual([
      `Couldn't pull the sandbox image from ghcr.io: Docker has no ${REF} for linux/amd64 after the pull. Building it here instead.`,
    ]);
    expect(result.source).toBe('built');
  });

  it('writes no tag when the pull is interrupted, so the next run starts again', async () => {
    const docker = daemon();
    const interrupt = new AbortController();
    const run: DockerRun = async (args, options) => {
      if (args[0] === 'pull') {
        expect(options?.signal).toBe(interrupt.signal);
        interrupt.abort();
        return { exitCode: -1, stdout: '', stderr: '' };
      }
      return docker.run(args, options);
    };
    await expect(
      ensureSandboxImage({
        version: '0.2.0',
        platform: 'linux/amd64',
        dockerfileDir: FAKE_DOCKER_DIR,
        readFile: fakeHost({
          files: { [`${FAKE_DOCKER_DIR}/images.json`]: IMAGES_JSON },
        }).readFile,
        env: {},
        run,
        build: docker.build,
        signal: interrupt.signal,
      }),
    ).rejects.toThrow('This operation was aborted');
    expect(commands(docker.calls)).toEqual(['image inspect']);
  });

  it('refuses a build that leaves no usable tag in this Docker, as a remote builder does', async () => {
    const docker = daemon();
    await expect(
      ensureSandboxImage({
        version: '0.2.0',
        platform: 'linux/amd64',
        dockerfileDir: FAKE_DOCKER_DIR,
        readFile: fakeHost().readFile,
        env: {},
        run: docker.run,
        build: async () => ({ exitCode: 0, output: '' }),
      }),
    ).rejects.toThrow(
      "docker build finished, but this machine's Docker has no agentpicks-sandbox:0.2.0 for linux/amd64, so no run can start.",
    );
  });

  it("fails, naming the tag, when the build fails, with the end of Docker's output unless it streamed", async () => {
    const docker = daemon();
    const log = Array.from({ length: 100 }, (_, i) => `#${i + 1} step`);
    const failing = (verbose: boolean) =>
      ensureSandboxImage({
        version: '0.2.0',
        platform: 'linux/amd64',
        dockerfileDir: FAKE_DOCKER_DIR,
        readFile: fakeHost().readFile,
        env: {},
        run: docker.run,
        build: async (_args, options) => {
          expect(options?.stream).toBe(verbose);
          return { exitCode: 1, output: verbose ? '' : `${log.join('\n')}\n` };
        },
        verbose,
      });
    await expect(failing(false)).rejects.toThrow(
      `Building the sandbox image agentpicks-sandbox:0.2.0 failed (docker build exit 1). The end of Docker's output:\n${log.slice(-40).join('\n')}`,
    );
    await expect(failing(true)).rejects.toThrow(
      "Building the sandbox image agentpicks-sandbox:0.2.0 failed (docker build exit 1); Docker's output is above.",
    );
  });
});

describe('sandboxImageReuse', () => {
  const image = (text: string) => parseSandboxImage(text);
  it('compares by digest, so a digest Docker lists under a local tag’s name never counts as the pin', () => {
    const pin = { ref: REF, digest: DIGEST };
    expect(
      sandboxImageReuse(
        image(
          `linux/amd64 1 [] ["agentpicks-sandbox@sha256:${'cd'.repeat(32)}"] null`,
        ),
        'linux/amd64',
        pin,
        null,
      ),
    ).toBeNull();
    expect(
      sandboxImageReuse(
        image(`linux/amd64 1 [] ["${REF}"] null`),
        'linux/amd64',
        pin,
        null,
      ),
    ).toBe('pulled');
    expect(
      sandboxImageReuse(
        image(`linux/amd64 1 [] ["${REF}"] null`),
        'linux/arm64',
        pin,
        null,
      ),
    ).toBeNull();
  });

  it('reads labels with spaces in their values, and an image with no labels', () => {
    expect(
      image(
        'linux/amd64 5 ["sha256:a"] [] {"note":"a b","dev.devtune.agentpicks.recipe":"sha256:r"}',
      ),
    ).toEqual({
      platform: 'linux/amd64',
      bytes: 5,
      layers: ['sha256:a'],
      repoDigests: [],
      recipe: 'sha256:r',
    });
    expect(image('linux/amd64 5 null [] null').recipe).toBeNull();
  });
});

describe('pinnedImage', () => {
  const read = (text: string | null) => () => text;
  it('reads the digest the release pinned, and none in a checkout without images.json', () => {
    expect(pinnedImage('/pkg/docker', read(IMAGES_JSON))).toEqual({
      ref: REF,
      digest: DIGEST,
    });
    expect(pinnedImage('/pkg/docker', read(null))).toBeNull();
  });

  it('refuses a file that names no published image by digest', () => {
    for (const text of [
      '{',
      '{}',
      JSON.stringify({ sandbox: 'ghcr.io/devtunehq/agentpicks-sandbox:0.2.0' }),
      JSON.stringify({ sandbox: `docker.io/someone/else@${DIGEST}` }),
    ])
      expect(() => pinnedImage('/pkg/docker', read(text)), text).toThrow(
        "/pkg/docker/images.json doesn't name the sandbox image by digest. Reinstall @devtune/agentpicks.",
      );
  });
});

describe('the recipe the CLI builds', () => {
  it('matches, for each architecture, the recipe the release script prints for the shipped Dockerfile', () => {
    const out = mkdtempSync(join(tmpdir(), 'agentpicks-recipe-parity-'));
    try {
      const printed: unknown = JSON.parse(
        execFileSync(
          process.execPath,
          [join(__dirname, '../../scripts/write-image-contexts.mjs'), out],
          { encoding: 'utf8' },
        ),
      );
      const dockerDir = join(__dirname, '../../docker');
      const read = (path: string) => readFileSync(path, 'utf8');
      expect(printed).toMatchObject({
        x86_64: { recipe: localRecipe(dockerDir, 'linux/amd64', read) },
        aarch64: { recipe: localRecipe(dockerDir, 'linux/arm64', read) },
      });
      expect(localRecipe(dockerDir, 'linux/amd64', read)).toMatch(
        /^sha256:[0-9a-f]{64}$/,
      );
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  });
});
