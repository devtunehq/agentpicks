/**
 * ABOUTME: Covers removing older versions' images, `cleanup`, and each agent's image: its key, reuse, build, its
 * deadline and interrupt, a build lost to another agentpicks, and its removal, against a recording fake docker.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { ENVIRONMENTS } from '../catalogue/environments';
import { ANTIGRAVITY_LOCK } from '../run/antigravity-lock';
import { runInSandbox } from '../run/sandbox-run';
import { SANDBOX_IMAGE_RUN } from '../sandbox-image/context';
import type { DockerResult } from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import { SandboxSetupError } from '../sandbox/provider';
import { FAKE_DOCKER_DIR, fakeHost } from './fake-host';
import {
  agentImageProvider,
  buildCacheLine,
  cleanupDocker,
  ensureAgentImage,
  removeOlderImages,
  removeSessionContainers,
  runRequirements,
  type DockerBuild,
  type DockerRun,
} from './image';
import { cancelSandboxes, trackSandboxes } from './run-command';
import { describeOutcome } from './run-outcome';
import type { NamedStage } from './run-progress';
import { ensureSandboxImage } from './sandbox-image';

const OK = { exitCode: 0, stdout: '', stderr: '' };

type Reply = Partial<DockerResult> | (() => Partial<DockerResult>);

/** A docker that answers by the first argument it matches, recording every call. */
function fakeDocker(answers: [string, Reply][]) {
  const calls: string[][] = [];
  const run: DockerRun = async (args) => {
    calls.push(args);
    const reply = answers.find(([match]) =>
      args.join(' ').startsWith(match),
    )?.[1];
    return { ...OK, ...(typeof reply === 'function' ? reply() : reply) };
  };
  return { run, calls };
}

/** The listing of every labelled image. */
const LABELLED =
  'image ls --no-trunc --filter label=dev.devtune.agentpicks --format';
/** The listing of version 0.2.0's labelled images. */
const CURRENT =
  'image ls --no-trunc --filter label=dev.devtune.agentpicks.version=0.2.0';

const IMAGES = [
  'sha256:new agentpicks-sandbox:0.2.0',
  'sha256:old agentpicks-sandbox:0.1.0',
  'sha256:dangling <none>:<none>',
].join('\n');

/** What a stage shows on a run's own line. */
const stageLabel = (stage: string | NamedStage) =>
  typeof stage === 'string' ? stage : stage.label;

/** A build that finished, its output streamed or empty. */
const BUILT = { exitCode: 0, output: '' };

const CODEX = {
  kind: 'codex',
  name: 'Codex',
  sandboxVersion: '0.173.0',
} as const;
const SANDBOX = 'agentpicks-sandbox:0.6.0';

/** Every file of a build context, by its path in the context. */
function readContext(dir: string): Record<string, string> {
  const files: Record<string, string> = {};
  const walk = (path: string) => {
    for (const entry of readdirSync(path, { withFileTypes: true }))
      if (entry.isDirectory()) walk(join(path, entry.name));
      else
        files[relative(dir, join(path, entry.name))] = readFileSync(
          join(path, entry.name),
          'utf8',
        );
  };
  walk(dir);
  return files;
}

/**
 * A docker holding the sandbox image `id` and, once `present` says so, the agent's image for linux/amd64, whose
 * containers find `free` bytes free; `build` answers the agent image's build, and `buildx version` answers unless
 * `buildx` is false. Records each build's context while it exists, and each build's options.
 */
function agentDocker({
  id = 'sha256:base',
  present = () => false,
  build = () => ({}),
  free = 50e9,
  buildx = true,
}: {
  id?: string;
  present?: () => boolean;
  build?: () => Partial<DockerResult>;
  free?: number;
  buildx?: boolean;
} = {}) {
  const contexts: Record<string, string>[] = [];
  const options: Parameters<DockerRun>[1][] = [];
  const docker = fakeDocker([
    [
      'buildx version',
      buildx
        ? { stdout: 'github.com/docker/buildx v0.12.1\n' }
        : {
            exitCode: 1,
            stderr: "docker: 'buildx' is not a docker command.\n",
          },
    ],
    ['image inspect --format {{.Id}}', { stdout: `${id}\n` }],
    ['run --rm', { stdout: `     Avail\n${free}\n` }],
    [
      'image inspect --format {{.Os}}',
      () =>
        present()
          ? { stdout: 'linux/amd64\n' }
          : { exitCode: 1, stderr: 'No such image' },
    ],
    ['build', build],
  ]);
  const run: DockerRun = async (args, given) => {
    if (args[0] === 'build') {
      contexts.push(readContext(args.at(-1)!));
      options.push(given);
    }
    return docker.run(args);
  };
  return { run, calls: docker.calls, contexts, options };
}

describe('ensureAgentImage', () => {
  /** The tag the agent's image gets, on a docker that already holds it. */
  async function tagFor(
    agent: Parameters<typeof ensureAgentImage>[0]['agent'],
    {
      id = 'sha256:base',
      platform = 'linux/amd64',
    }: { id?: string; platform?: SandboxPlatform } = {},
  ) {
    const docker = fakeDocker([
      ['image inspect --format {{.Id}}', { stdout: `${id}\n` }],
      ['image inspect --format {{.Os}}', { stdout: `${platform}\n` }],
    ]);
    return ensureAgentImage({
      sandbox: SANDBOX,
      agent,
      platform,
      stage: () => {},
      run: docker.run,
    });
  }

  it('keys the image by the sandbox image, the agent, its version and the architecture', async () => {
    const tag = await tagFor(CODEX);
    expect(tag).toMatch(
      /^agentpicks-sandbox:0\.6\.0-codex-0\.173\.0-[0-9a-f]{12}$/,
    );
    expect(await tagFor(CODEX)).toBe(tag);
    const others = [
      await tagFor({ ...CODEX, sandboxVersion: '0.174.0' }),
      await tagFor(CODEX, { id: 'sha256:rebuilt' }),
      await tagFor(CODEX, { platform: 'linux/arm64' }),
      await tagFor({
        kind: 'claude_code',
        name: 'Claude Code',
        sandboxVersion: '0.173.0',
      }),
    ];
    expect(new Set([tag, ...others]).size).toBe(5);
    // A version's build metadata is kept in a character a tag can hold.
    expect(await tagFor({ ...CODEX, sandboxVersion: '1.0.0+build.5' })).toMatch(
      /^agentpicks-sandbox:0\.6\.0-codex-1\.0\.0_build\.5-[0-9a-f]{12}$/,
    );
  });

  it('reuses the image when its tag exists for the platform, building and printing nothing', async () => {
    const docker = agentDocker({ present: () => true });
    const log: string[] = [];
    const tag = await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: (line) => log.push(stageLabel(line)),
      run: docker.run,
    });
    expect(docker.calls).toEqual([
      ['image', 'inspect', '--format', '{{.Id}}', SANDBOX],
      ['image', 'inspect', '--format', '{{.Os}}/{{.Architecture}}', tag],
    ]);
    expect(log).toEqual([]);
  });

  it('builds a missing image from the sandbox image and the install files alone, printing one line', async () => {
    let built = false;
    const docker = agentDocker({
      present: () => built,
      build: () => ((built = true), {}),
    });
    const log: string[] = [];
    const tag = await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: (line) => log.push(stageLabel(line)),
      run: docker.run,
    });
    expect(log).toEqual([
      'Installing Codex 0.173.0 into a cached image (once per version)',
    ]);
    const build = docker.calls.find((call) => call[0] === 'build')!;
    expect(build.slice(0, -1)).toEqual([
      'build',
      '--platform',
      'linux/amd64',
      '--label',
      'dev.devtune.agentpicks=agent',
      '--tag',
      tag,
    ]);
    // Docker's disk is checked before the build, from a container of the sandbox image, and buildx just before it.
    expect(docker.calls.map((call) => call[0])).toEqual([
      'image',
      'image',
      'run',
      'buildx',
      'build',
      'image',
    ]);
    expect(docker.calls[2]).toEqual([
      'run',
      '--rm',
      '--pull',
      'never',
      '--platform',
      'linux/amd64',
      SANDBOX,
      'df',
      '-B1',
      '--output=avail',
      '/',
    ]);
    // Bounded by the setup deadline the install had inside a run.
    expect(docker.options).toEqual([{ timeoutMs: 600_000, signal: undefined }]);
    // Nothing of the build is left behind.
    expect(existsSync(build.at(-1)!)).toBe(false);
    const [context] = docker.contexts;
    // No environment, repository, request or sign-in file, and nothing the sandbox image holds: only what installs
    // the agent.
    expect(Object.keys(context!).sort()).toEqual([
      'Dockerfile',
      'root/opt/agent-picks/install-agent-version.sh',
      'root/opt/agent-picks/install-agent.sh',
    ]);
    // npm's download cache goes in the step that fills it, so the image never holds it. The command is the one
    // earlier versions ran, so cleanup finds their build cache too.
    expect(context!.Dockerfile).toBe(
      `FROM ${SANDBOX}\nCOPY root/ /\nRUN ["bash", "-lc", "bash /opt/agent-picks/install-agent.sh && rm -rf ~/.npm"]\n`,
    );
    expect(context!['root/opt/agent-picks/install-agent-version.sh']).toContain(
      "npm install --no-audit --no-fund '@openai/codex@0.173.0'",
    );
    const install = context!['root/opt/agent-picks/install-agent.sh']!;
    // The sandbox image installed the runtimes and the agent tools.
    expect(install).not.toContain('npm ci');
    expect(install).not.toContain('nodejs.org');
    expect(
      install.trimEnd().endsWith('source $S/install-agent-version.sh'),
    ).toBe(true);
    expect(install).not.toContain('ENVIRONMENT');
    expect(install).not.toContain('mitmdump');
  });

  it('builds on the classic builder when Docker has no buildx, quiet or streamed', async () => {
    /** A docker with no buildx that holds the agent's image once its build has run. */
    const withoutBuildx = () => {
      let built = false;
      const docker = agentDocker({
        buildx: false,
        present: () => built,
        build: () => ((built = true), {}),
      });
      return { ...docker, land: () => (built = true) };
    };
    const quiet = withoutBuildx();
    const quietTag = await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: () => {},
      run: quiet.run,
    });
    expect(quietTag).toMatch(
      /^agentpicks-sandbox:0\.6\.0-codex-0\.173\.0-[0-9a-f]{12}$/,
    );
    expect(quiet.calls.map((call) => call.slice(0, 2).join(' '))).toContain(
      'buildx version',
    );
    expect(quiet.options).toEqual([
      {
        timeoutMs: 600_000,
        signal: undefined,
        env: { DOCKER_BUILDKIT: '0' },
      },
    ]);
    const loud = withoutBuildx();
    const streamed: Parameters<DockerBuild>[1][] = [];
    const streamedTag = await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: () => {},
      run: loud.run,
      build: async (_args, options) => (
        streamed.push(options),
        loud.land(),
        { exitCode: 0, output: '' }
      ),
      verbose: true,
    });
    expect(streamedTag).toBe(quietTag);
    expect(streamed).toEqual([
      expect.objectContaining({
        stream: true,
        env: { DOCKER_BUILDKIT: '0' },
      }),
    ]);
  });

  it("installs the pin of an agent with no npm release, for the host's architecture", async () => {
    let built = false;
    const docker = agentDocker({
      present: () => built,
      build: () => ((built = true), {}),
    });
    await ensureAgentImage({
      sandbox: SANDBOX,
      agent: {
        kind: 'antigravity',
        name: 'Antigravity CLI',
        sandboxVersion: ANTIGRAVITY_LOCK.version,
      },
      platform: 'linux/amd64',
      stage: () => {},
      run: docker.run,
    });
    const [context] = docker.contexts;
    expect(Object.keys(context!)).not.toContain(
      'root/opt/agent-picks/install-agent-version.sh',
    );
    expect(context!['root/opt/agent-picks/install-agent.sh']).toContain(
      '. $S/install-antigravity.sh',
    );
    expect(context!['root/opt/agent-picks/install-antigravity.sh']).toContain(
      ANTIGRAVITY_LOCK.sha256,
    );
  });

  it('reuses the image another agentpicks built when its own build of the same tag fails', async () => {
    let built = false;
    const docker = agentDocker({
      present: () => built,
      // The other run's build landed while this one failed.
      build: () => (
        (built = true),
        { exitCode: 1, stderr: 'image already exists' }
      ),
    });
    const tag = await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: () => {},
      run: docker.run,
    });
    expect(tag).toMatch(/^agentpicks-sandbox:0\.6\.0-codex-0\.173\.0-/);
  });

  it("fails with the end of Docker's output when the build fails and no image landed", async () => {
    const docker = agentDocker({
      build: () => ({
        exitCode: 1,
        stderr:
          '#7 ERROR: process did not complete successfully: exit code: 5\n',
      }),
    });
    await expect(
      ensureAgentImage({
        sandbox: SANDBOX,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: () => {},
        run: docker.run,
      }),
    ).rejects.toThrow(
      /^Installing Codex 0\.173\.0 into the image agentpicks-sandbox:0\.6\.0-codex-0\.173\.0-[0-9a-f]{12} failed \(docker build exit 1\)\. The end of Docker's output:\n#7 ERROR: process did not complete successfully: exit code: 5$/,
    );
  });

  it("streams the build's output with verbose, its stage a line printed before it, and keeps only the end of a long output", async () => {
    const docker = agentDocker();
    const streamed: Parameters<DockerBuild>[1][] = [];
    const stages: [string, boolean | undefined][] = [];
    await expect(
      ensureAgentImage({
        sandbox: SANDBOX,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: (label, options) =>
          stages.push([stageLabel(label), options?.streamed]),
        run: docker.run,
        build: async (_args, options) => (
          streamed.push(options),
          { exitCode: 1, output: '' }
        ),
        verbose: true,
      }),
    ).rejects.toThrow(
      /failed \(docker build exit 1\); Docker's output is above\.$/,
    );
    expect(streamed).toEqual([
      expect.objectContaining({ stream: true, timeoutMs: 600_000 }),
    ]);
    expect(stages).toEqual([
      ['Installing Codex 0.173.0 into a cached image (once per version)', true],
    ]);
    // Quiet, through `run`: the last lines, short enough to fit the run's error.
    const long = Array.from(
      { length: 100 },
      (_, i) => `#${i + 1} ${'x'.repeat(60)}`,
    );
    const quiet = agentDocker({
      build: () => ({ exitCode: 1, stderr: `${long.join('\n')}\n` }),
    });
    const error = await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: () => {},
      run: quiet.run,
    }).catch((e: Error) => e.message);
    const tail = error.split("The end of Docker's output:\n")[1]!;
    expect(tail.length).toBeLessThanOrEqual(1200);
    expect(tail.endsWith(long.at(-1)!)).toBe(true);
    expect(tail.startsWith('#')).toBe(true);
  });

  it('stops a build still going at the setup deadline with the end of its output, and removes its build files', async () => {
    // docker() kills a client at its deadline and reports -1, with what the build printed until then.
    const docker = agentDocker({
      build: () => ({
        exitCode: -1,
        stderr: '#7 [3/4] RUN npm install -g\n#7 12.3 fetching',
      }),
    });
    await expect(
      ensureAgentImage({
        sandbox: SANDBOX,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: () => {},
        run: docker.run,
      }),
    ).rejects.toThrow(
      /^Installing Codex 0\.173\.0 into the image agentpicks-sandbox:0\.6\.0-codex-0\.173\.0-[0-9a-f]{12} took longer than 600 s, so docker build was stopped\. The end of Docker's output:\n#7 \[3\/4\] RUN npm install -g\n#7 12\.3 fetching$/,
    );
    const build = docker.calls.find((call) => call[0] === 'build')!;
    expect(existsSync(build.at(-1)!)).toBe(false);
  });

  it('reports an interrupt during the inspect after the build as the interrupt, not a failed install', async () => {
    const interrupt = new AbortController();
    const docker = agentDocker({ build: () => ({ exitCode: -1 }) });
    let inspects = 0;
    const run: DockerRun = async (args, options) => {
      const reply = await docker.run(args, options);
      // The second platform inspect is the one after the build.
      if (args[1] === 'inspect' && args[3] !== '{{.Id}}' && ++inspects === 2)
        interrupt.abort();
      return reply;
    };
    const failed = ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: () => {},
      run,
      signal: interrupt.signal,
    });
    await expect(failed).rejects.toThrow('This operation was aborted');
    await expect(failed).rejects.not.toBeInstanceOf(SandboxSetupError);
  });

  it("refuses before building when Docker's disk lacks the room a run needs", async () => {
    const docker = agentDocker({ free: 19e9 });
    const log: string[] = [];
    await expect(
      ensureAgentImage({
        sandbox: SANDBOX,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: (line) => log.push(stageLabel(line)),
        run: docker.run,
        env: { npm_command: 'exec' },
      }),
    ).rejects.toThrow(
      "Docker's disk has 19 GB free, and a sandbox needs 20 GB. Run npx @devtune/agentpicks cleanup to remove what agentpicks created, or docker system prune for unused Docker data.",
    );
    expect(docker.calls.some((call) => call[0] === 'build')).toBe(false);
    expect(log).toEqual([]);
  });

  it('refuses a build that leaves no tag in this Docker, as a remote builder does', async () => {
    const docker = agentDocker();
    await expect(
      ensureAgentImage({
        sandbox: SANDBOX,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: () => {},
        run: docker.run,
      }),
    ).rejects.toThrow(
      /^docker build finished, but this machine's Docker has no agentpicks-sandbox:0\.6\.0-codex-/,
    );
  });

  it('fails, naming the sandbox image, when it cannot read its id', async () => {
    const docker = fakeDocker([
      ['image inspect', { exitCode: 1, stderr: 'No such image\n' }],
    ]);
    await expect(
      ensureAgentImage({
        sandbox: SANDBOX,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: () => {},
        run: docker.run,
      }),
    ).rejects.toThrow(
      'inspecting the sandbox image agentpicks-sandbox:0.6.0 failed: No such image',
    );
  });
});

describe('agentImageProvider', () => {
  it("builds the agent's image at most once: a failed build fails every later sandbox with its error, building nothing", async () => {
    const docker = agentDocker({
      build: () => ({ exitCode: 1, stderr: 'npm error 404 Not Found\n' }),
    });
    const provider = agentImageProvider({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      run: docker.run,
      provider: () => {
        throw new Error('no sandbox starts from an unbuilt image');
      },
    })(() => {});
    const failed =
      /failed \(docker build exit 1\)\. The end of Docker's output:\nnpm error 404 Not Found$/;
    await expect(provider.create({ timeoutMin: 1 })).rejects.toThrow(failed);
    const calls = docker.calls.length;
    await expect(provider.create({ timeoutMin: 1 })).rejects.toThrow(failed);
    expect(docker.calls).toHaveLength(calls);
    expect(docker.calls.filter((call) => call[0] === 'build')).toHaveLength(1);
  });

  it("names a failed build's stage as run's progress does, and a disk refusal before it still at create", async () => {
    const failedRun = async (docker: ReturnType<typeof agentDocker>) => {
      const run = await runInSandbox(
        {
          id: 'run-1',
          environment: ENVIRONMENTS[0]!,
          signals: { earlyStop: { installPattern: 'x', codePattern: 'x' } },
          agent: 'codex',
          model: 'default',
          prompt: 'Add error tracking.',
        },
        agentImageProvider({
          sandbox: SANDBOX,
          agent: CODEX,
          platform: 'linux/amd64',
          run: docker.run,
          provider: () => {
            throw new Error('no sandbox starts from an unbuilt image');
          },
        })(() => {}),
        { configure: () => ({}), redact: (text) => text },
      );
      return describeOutcome(
        {
          runId: 'run-1',
          run,
          bundle: null,
          agentError: [],
          redact: (text) => text,
        },
        { agent: 'Codex', version: '0.173.0' },
      )[0];
    };
    const installing =
      '^ {2}Failed at installing Codex 0\\.173\\.0 into a cached image after \\d+ s: ';
    expect(
      await failedRun(
        agentDocker({
          build: () => ({ exitCode: 1, stderr: 'npm error 404 Not Found\n' }),
        }),
      ),
    ).toMatch(
      new RegExp(
        `${installing}Installing Codex 0\\.173\\.0 into the image \\S+ failed \\(docker build exit 1\\)\\. The end of Docker's output:\\nnpm error 404 Not Found$`,
      ),
    );
    expect(
      await failedRun(agentDocker({ build: () => ({ exitCode: -1 }) })),
    ).toMatch(new RegExp(`${installing}.* took longer than 600 s`));
    // A build that left no image here, as a remote builder does.
    expect(await failedRun(agentDocker())).toMatch(
      new RegExp(
        `${installing}docker build finished, but this machine's Docker has no `,
      ),
    );
    expect(await failedRun(agentDocker({ free: 19e9 }))).toMatch(
      /^ {2}Failed at create after \d+ s: Docker's disk has 19 GB free/,
    );
  });

  it('starts no sandbox once the run is interrupted, even after a successful build', async () => {
    const interrupt = new AbortController();
    // The image is already built: no build runs, so only the interrupt can stop the second sandbox.
    const docker = agentDocker({ present: () => true });
    let started = 0;
    const provider = agentImageProvider({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      run: docker.run,
      signal: interrupt.signal,
      provider: () => ({
        name: 'docker',
        create: async () => {
          started++;
          throw new Error('the fake starts nothing');
        },
        get: async () => {
          throw new Error('unused');
        },
      }),
    })(() => {});
    await expect(provider.create({ timeoutMin: 1 })).rejects.toThrow(
      'the fake starts nothing',
    );
    interrupt.abort();
    await expect(provider.create({ timeoutMin: 1 })).rejects.toThrow(
      'This operation was aborted',
    );
    expect(started).toBe(1);
  });

  it('stops a build in progress when the run is interrupted, removing its build files before the interrupt ends', async () => {
    const builds = new AbortController();
    const docker = agentDocker();
    let context = '';
    let stopped = false;
    const run: DockerRun = async (args, options) => {
      if (args[0] !== 'build') return docker.run(args, options);
      context = args.at(-1)!;
      // docker() kills the client when the signal aborts, which stops the build, and reports -1.
      await new Promise((resolve) =>
        options?.signal?.addEventListener('abort', resolve),
      );
      stopped = true;
      return { ...OK, exitCode: -1 };
    };
    const tracked = [
      trackSandboxes(
        agentImageProvider({
          sandbox: SANDBOX,
          agent: CODEX,
          platform: 'linux/amd64',
          run,
          signal: builds.signal,
          provider: () => {
            throw new Error('no sandbox starts from an unbuilt image');
          },
        })(() => {}),
      ),
    ];
    const creating = tracked[0]!.provider.create({ timeoutMin: 1 });
    await vi.waitFor(() => expect(context).not.toBe(''));
    expect(existsSync(context)).toBe(true);
    await cancelSandboxes(tracked, builds, 'session-1', run);
    expect(stopped).toBe(true);
    expect(existsSync(context)).toBe(false);
    await expect(creating).rejects.toThrow('This operation was aborted');
    // The run loop goes on to the next run, which builds nothing.
    const calls = docker.calls.length;
    await expect(
      tracked[0]!.provider.create({ timeoutMin: 1 }),
    ).rejects.toThrow('This operation was aborted');
    expect(docker.calls).toHaveLength(calls);
  });
});

/**
 * A Docker image store: a build lands its tag with its labels and its base image's (moving the tag off any older
 * image), `image inspect` and `image ls` read what landed, and `image rm` removes it.
 */
function imageStore(platform: SandboxPlatform = 'linux/amd64') {
  const images: { id: string; ref: string; labels: Map<string, string> }[] = [];
  const land = (args: string[]) => {
    const ref = args[args.indexOf('--tag') + 1]!;
    // An agent's image inherits the labels of the image its Dockerfile starts from.
    const dockerfile = join(args.at(-1)!, 'Dockerfile');
    const from = existsSync(dockerfile)
      ? /^FROM (\S+)/.exec(readFileSync(dockerfile, 'utf8'))?.[1]
      : undefined;
    const base = images.find((image) => image.ref === from);
    for (const image of images)
      if (image.ref === ref) image.ref = '<none>:<none>';
    const labels = new Map([
      ...(base?.labels ?? []),
      ...args
        .filter((_, i) => args[i - 1] === '--label')
        .map((label) => label.split('=') as [string, string]),
    ]);
    images.push({ id: `sha256:${images.length + 1}`, ref, labels });
  };
  const run: DockerRun = async (args) => {
    const [command, sub] = args;
    if (command === 'build') land(args);
    if (command === 'run') return { ...OK, stdout: '50000000000\n' };
    if (command === 'image' && sub === 'inspect') {
      const image = images.find((each) => each.ref === args.at(-1));
      if (!image) return { ...OK, exitCode: 1, stderr: 'No such image' };
      return {
        ...OK,
        stdout:
          args[3] === '{{.Id}}'
            ? `${image.id}\n`
            : args[3] === '{{.Os}}/{{.Architecture}}'
              ? `${platform}\n`
              : `${platform} 1 [] [] ${JSON.stringify(Object.fromEntries(image.labels))}\n`,
      };
    }
    if (command === 'image' && sub === 'ls') {
      const [key, value] = args[args.indexOf('--filter') + 1]!.slice(
        'label='.length,
      ).split('=');
      return {
        ...OK,
        stdout: images
          .filter(
            (image) =>
              image.labels.has(key!) &&
              (value === undefined || image.labels.get(key!) === value),
          )
          .map((image) => `${image.id} ${image.ref}`)
          .join('\n'),
      };
    }
    if (command === 'image' && sub === 'rm')
      for (const ref of args.slice(3))
        images.splice(
          images.findIndex((image) => image.ref === ref || image.id === ref),
          1,
        );
    return OK;
  };
  return {
    run,
    build: async (args: string[]) => (land(args), BUILT),
    images,
  };
}

describe('removeOlderImages', () => {
  it("keeps an agent's image another agentpicks built on the new sandbox image while this one swept", async () => {
    const store = imageStore();
    const sandboxImage = (version: string) => ({
      version,
      platform: 'linux/amd64' as const,
      dockerfileDir: FAKE_DOCKER_DIR,
      readFile: fakeHost().readFile,
      env: {},
      run: store.run,
      build: store.build,
    });
    const agentImage = (sandbox: string) =>
      ensureAgentImage({
        sandbox,
        agent: CODEX,
        platform: 'linux/amd64',
        stage: () => {},
        run: store.run,
      });
    await ensureSandboxImage(sandboxImage('0.5.0'));
    const older = await agentImage('agentpicks-sandbox:0.5.0');
    // The other agentpicks sees the new tag once it lands, and builds its agent's image on it before this one lists
    // the images to sweep.
    let other = '';
    const result = await ensureSandboxImage({
      ...sandboxImage('0.6.0'),
      run: async (args, options) => {
        if (args[1] === 'ls' && !other)
          other = await agentImage('agentpicks-sandbox:0.6.0');
        return store.run(args, options);
      },
    });
    expect(result.removed.sort()).toEqual(
      ['agentpicks-sandbox:0.5.0', older].sort(),
    );
    expect(store.images.map((image) => image.ref)).toEqual([
      'agentpicks-sandbox:0.6.0',
      other,
    ]);
  });

  it("keeps every agent image of this version while another agentpicks' build of the version takes the tag", async () => {
    const store = imageStore();
    const sandbox = 'agentpicks-sandbox:0.6.0';
    const sandboxBuild = [
      'build',
      '--label',
      'dev.devtune.agentpicks=image',
      '--label',
      'dev.devtune.agentpicks.version=0.6.0',
      '--tag',
      sandbox,
      '/pkg/docker',
    ];
    const agentImage = (
      run: DockerRun,
      agent: Parameters<typeof ensureAgentImage>[0]['agent'] = CODEX,
    ) =>
      ensureAgentImage({
        sandbox,
        agent,
        platform: 'linux/amd64',
        stage: () => {},
        run,
      });
    await store.build(sandboxBuild);
    // The other agentpicks' cold build lands on the tag after this one read the tag's id and before its own build
    // starts from the tag, and that agentpicks sweeps.
    let moved = false;
    const mine = await agentImage(async (args, options) => {
      if (args[0] === 'build' && !moved) {
        moved = true;
        await store.build(sandboxBuild);
        await removeOlderImages('0.6.0', store.run);
      }
      return store.run(args, options);
    });
    const theirs = await agentImage(store.run);
    expect(theirs).not.toBe(mine);
    // A later sweep, with a third agentpicks' agent image landing between its two listings.
    let landed = '';
    expect(
      await removeOlderImages('0.6.0', async (args, options) => {
        const listed = await store.run(args, options);
        if (args[1] === 'ls' && !landed)
          landed = await agentImage(store.run, {
            kind: 'claude_code',
            name: 'Claude Code',
            sandboxVersion: '2.1.335',
          });
        return listed;
      }),
    ).toEqual([]);
    expect(store.images.map((image) => image.ref)).toEqual([
      '<none>:<none>',
      sandbox,
      mine,
      theirs,
      landed,
    ]);
  });

  it("removes the older sandbox image's agent images with it", async () => {
    const docker = fakeDocker([
      [CURRENT, { stdout: 'sha256:new agentpicks-sandbox:0.2.0' }],
      [
        LABELLED,
        {
          stdout: [
            'sha256:new agentpicks-sandbox:0.2.0',
            'sha256:codex agentpicks-sandbox:0.1.0-codex-0.173.0-0123456789ab',
            'sha256:old agentpicks-sandbox:0.1.0',
          ].join('\n'),
        },
      ],
    ]);
    expect(await removeOlderImages('0.2.0', docker.run)).toEqual([
      'agentpicks-sandbox:0.1.0-codex-0.173.0-0123456789ab',
      'agentpicks-sandbox:0.1.0',
    ]);
  });

  it('reports an older image pulled by digest and tagged once, by its tag', async () => {
    const docker = fakeDocker([
      [CURRENT, { stdout: 'sha256:new agentpicks-sandbox:0.2.0' }],
      [
        LABELLED,
        {
          stdout: [
            'sha256:new agentpicks-sandbox:0.2.0',
            'sha256:old ghcr.io/devtunehq/agentpicks-sandbox:<none>',
            'sha256:old agentpicks-sandbox:0.1.0',
          ].join('\n'),
        },
      ],
    ]);
    expect(await removeOlderImages('0.2.0', docker.run)).toEqual([
      'agentpicks-sandbox:0.1.0',
    ]);
  });

  it('keeps every tag of the current image', async () => {
    const tags = {
      stdout:
        'sha256:new agentpicks-sandbox:0.2.0\nsha256:new agentpicks-sandbox:latest\n',
    };
    const docker = fakeDocker([
      [LABELLED, tags],
      [CURRENT, tags],
    ]);
    expect(await removeOlderImages('0.2.0', docker.run)).toEqual([]);
    expect(docker.calls.some((c) => c[1] === 'rm')).toBe(false);
  });
});

describe('cleanupDocker', () => {
  /** A machine with `env` and the files `files` holds, by path. */
  const machine = (
    env: Record<string, string> = {},
    files: Record<string, string> = {},
  ) => ({
    env,
    home: '/home/me',
    readFile: (path: string) => files[path] ?? null,
  });
  /** The filter every prune passes: the install step's whole description, anchored, with no backslash. */
  const FILTER =
    'description~="^mount / from exec bash -lc bash /opt/agent-picks/install-agent[.]sh && rm -rf ~/[.]npm$"';
  /** The second prune's filter: the sandbox image's runtimes step, which a local build of it runs. */
  const SANDBOX_FILTER =
    'description~="^mount / from exec bash -lc bash /opt/agent-picks/install-runtimes[.]sh && rm -rf ~/[.]npm$"';
  /** What buildx prune prints after removing the two records a real cleanup removed. */
  const PRUNED =
    'ID\t\t\t\t\t\tRECLAIMABLE\tSIZE\t\tLAST ACCESSED\nz88w1o3y2anphmpaetejf584x\ttrue\t2.255GB\t5 hours ago\n2ysp4c55ownl2756zox4711e8\ttrue\t2.286GB\t5 hours ago\nTotal:\t4.541GB\n';

  it('removes labelled containers, their networks, expired orphan networks, images and build cache', async () => {
    const docker = fakeDocker([
      ['ps', { stdout: 'c1 net1\nc2\n' }],
      [
        'network ls',
        {
          stdout: `orphan 1\nattached 1\nstarting ${Math.ceil(Date.now() / 1000) + 60}\n`,
        },
      ],
      [
        'network rm attached',
        { exitCode: 1, stderr: 'network attached has active endpoints' },
      ],
      [
        LABELLED,
        {
          stdout: `sha256:codex agentpicks-sandbox:0.2.0-codex-0.173.0-0123456789ab\n${IMAGES}`,
        },
      ],
      ['context show', { stdout: 'default\n' }],
      ['buildx prune', { stdout: PRUNED }],
    ]);
    expect(await cleanupDocker(docker.run, machine())).toEqual({
      containers: ['c1', 'c2'],
      images: [
        'agentpicks-sandbox:0.2.0-codex-0.173.0-0123456789ab',
        'agentpicks-sandbox:0.2.0',
        'agentpicks-sandbox:0.1.0',
        'sha256:dangling',
      ],
      // Both prunes answered with PRUNED's total.
      buildCacheBytes: 9_082_000_000,
    });
    expect(docker.calls.map((c) => c.slice(0, 2).join(' '))).toEqual([
      'ps --all',
      'rm --force',
      'network rm',
      'network ls',
      'network rm',
      'network rm',
      'image ls',
      'image rm',
      'buildx version',
      'context show',
      // After the images: BuildKit keeps a record an image still shares.
      'buildx prune',
      'buildx prune',
    ]);
    expect(docker.calls[0]).toContain('label=dev.devtune.agentpicks');
    expect(
      docker.calls.filter((c) => c[0] === 'network' && c[1] === 'rm'),
    ).toEqual([
      ['network', 'rm', 'net1'],
      ['network', 'rm', 'orphan'],
      ['network', 'rm', 'attached'],
    ]);
  });

  it('reports an image pulled by digest and tagged once, by its tag, and removes it by both', async () => {
    const pulled = `sha256:${'7'.repeat(64)}`;
    const docker = fakeDocker([
      [
        LABELLED,
        {
          stdout: [
            `${pulled} agentpicks-sandbox:0.11.1`,
            `${pulled} ghcr.io/devtunehq/agentpicks-sandbox:<none>`,
            'sha256:codex agentpicks-sandbox:0.11.1-codex-0.174.0-0123456789ab',
            'sha256:dangling <none>:<none>',
          ].join('\n'),
        },
      ],
      ['context show', { stdout: 'default\n' }],
      ['buildx prune', { stdout: 'Total:\t0B\n' }],
    ]);
    expect((await cleanupDocker(docker.run, machine())).images).toEqual([
      'agentpicks-sandbox:0.11.1',
      'agentpicks-sandbox:0.11.1-codex-0.174.0-0123456789ab',
      'sha256:dangling',
    ]);
    expect(docker.calls.find((c) => c[1] === 'rm' && c[0] === 'image')).toEqual(
      [
        'image',
        'rm',
        '--force',
        'agentpicks-sandbox:0.11.1',
        pulled,
        'agentpicks-sandbox:0.11.1-codex-0.174.0-0123456789ab',
        'sha256:dangling',
      ],
    );
  });

  it('removes no image when nothing is labelled', async () => {
    const docker = fakeDocker([
      ['context show', { stdout: 'default\n' }],
      ['buildx prune', { stdout: 'Total:\t0B\n' }],
    ]);
    expect(await cleanupDocker(docker.run, machine())).toEqual({
      containers: [],
      images: [],
      buildCacheBytes: 0,
    });
    expect(docker.calls.map((c) => c.slice(0, 2).join(' '))).toEqual([
      'ps --all',
      'network ls',
      'image ls',
      'buildx version',
      'context show',
      'buildx prune',
      'buildx prune',
    ]);
  });

  it("prunes, on the current context's builder, only records whose whole description is the agent install step or the sandbox image's runtimes step", async () => {
    const docker = fakeDocker([
      ['context show', { stdout: 'desktop-linux\n' }],
      ['buildx prune', { stdout: PRUNED }],
    ]);
    await cleanupDocker(docker.run, machine());
    // `docker build` builds on the current context's builder, even after `docker buildx use` chose another. One prune
    // per filter.
    expect(docker.calls.slice(-2)).toEqual(
      [FILTER, SANDBOX_FILTER].map((filter) => [
        'buildx',
        'prune',
        '--builder',
        'desktop-linux',
        '--force',
        '--filter',
        filter,
      ]),
    );
    const sandboxPattern = new RegExp(
      /^description~="(.*)"$/.exec(SANDBOX_FILTER)![1]!,
    );
    expect(
      sandboxPattern.test(`mount / from exec bash -lc ${SANDBOX_IMAGE_RUN}`),
    ).toBe(true);
    expect(
      sandboxPattern.test(
        'mount / from exec bash -lc bash /opt/agent-picks/install-agent.sh && rm -rf ~/.npm',
      ),
    ).toBe(false);
    const pattern = new RegExp(/^description~="(.*)"$/.exec(FILTER)![1]!);
    expect(
      pattern.test(
        'mount / from exec bash -lc bash /opt/agent-picks/install-agent.sh && rm -rf ~/.npm',
      ),
    ).toBe(true);
    for (const other of [
      'mount / from exec bash -lc bash /opt/agent-picks/install-agent.sh && rm -rf ~/.npm && echo mine',
      'mount / from exec /bin/sh -c echo bash -lc bash /opt/agent-picks/install-agent.sh && rm -rf ~/.npm',
      'mount / from exec bash -lc bash /opt/agent-picks/install-agentXsh && rm -rf ~/Xnpm',
    ])
      expect(pattern.test(other), other).toBe(false);
    // Every agent image's build runs that step.
    let built = false;
    const build = agentDocker({
      present: () => built,
      build: () => ((built = true), {}),
    });
    await ensureAgentImage({
      sandbox: SANDBOX,
      agent: CODEX,
      platform: 'linux/amd64',
      stage: () => {},
      run: build.run,
    });
    expect(build.contexts[0]!.Dockerfile).toContain(
      'RUN ["bash", "-lc", "bash /opt/agent-picks/install-agent.sh && rm -rf ~/.npm"]',
    );
  });

  it("removes no build cache when the builder docker build used can't be known", async () => {
    const chosen = fakeDocker([['context show', { stdout: 'default\n' }]]);
    // Whether docker build honoured BUILDX_BUILDER depends on the docker CLI's version.
    expect(
      (await cleanupDocker(chosen.run, machine({ BUILDX_BUILDER: 'depot' })))
        .buildCacheBytes,
    ).toBeNull();
    expect(
      chosen.calls.some((c) => c[0] === 'context' || c[1] === 'prune'),
    ).toBe(false);
    const unknown = fakeDocker([
      ['context show', { exitCode: 1, stderr: 'context not found\n' }],
    ]);
    expect(
      (await cleanupDocker(unknown.run, machine())).buildCacheBytes,
    ).toBeNull();
    expect(unknown.calls.some((c) => c[1] === 'prune')).toBe(false);
  });

  it('removes no build cache when the Docker CLI config aliases builder to buildx, so docker build uses its chosen builder', async () => {
    const aliased = JSON.stringify({ aliases: { builder: 'buildx' } });
    const capitalised = JSON.stringify({ Aliases: { Builder: 'buildx' } });
    for (const [env, path, config] of [
      [{}, '/home/me/.docker/config.json', aliased],
      [
        { DOCKER_CONFIG: '/etc/docker-cli' },
        '/etc/docker-cli/config.json',
        aliased,
      ],
      [{}, '/home/me/.docker/config.json', capitalised],
    ] as const) {
      const docker = fakeDocker([['context show', { stdout: 'default\n' }]]);
      expect(
        (await cleanupDocker(docker.run, machine(env, { [path]: config })))
          .buildCacheBytes,
        path,
      ).toBeNull();
      expect(docker.calls.some((c) => c[1] === 'prune')).toBe(false);
    }
    // A config Docker can't have read leaves the builder unknown too; one without the alias prunes.
    const broken = fakeDocker([['context show', { stdout: 'default\n' }]]);
    await cleanupDocker(
      broken.run,
      machine({}, { '/home/me/.docker/config.json': '{"aliases": ' }),
    );
    expect(broken.calls.some((c) => c[1] === 'prune')).toBe(false);
    const plain = fakeDocker([
      ['context show', { stdout: 'default\n' }],
      ['buildx prune', { stdout: 'Total:\t0B\n' }],
    ]);
    expect(
      (
        await cleanupDocker(
          plain.run,
          machine({}, { '/home/me/.docker/config.json': '{"auths": {}}' }),
        )
      ).buildCacheBytes,
    ).toBe(0);
  });

  it('removes no build cache and reports none when Docker has no buildx, so its images built on the classic builder', async () => {
    for (const reply of [
      { exitCode: 1, stderr: "docker: 'buildx' is not a docker command.\n" },
      { exitCode: 1, stderr: 'unknown command: docker buildx\n' },
    ]) {
      const docker = fakeDocker([
        ['context show', { stdout: 'default\n' }],
        ['buildx', reply],
      ]);
      // BUILDX_BUILDER names a builder only buildx could use.
      const envs: Record<string, string>[] = [{}, { BUILDX_BUILDER: 'depot' }];
      for (const env of envs) {
        const { buildCacheBytes } = await cleanupDocker(
          docker.run,
          machine(env),
        );
        expect(
          buildCacheLine(buildCacheBytes),
          JSON.stringify({ reply, env }),
        ).toBeNull();
      }
      expect(docker.calls.some((c) => c[1] === 'prune')).toBe(false);
    }
  });

  it('reports the build cache as not removed whenever Docker answers without the total it freed', async () => {
    for (const reply of [
      // A buildx or daemon that refuses the filter.
      { exitCode: 1, stderr: 'ERROR: invalid filter operator\n' },
      { exitCode: 125, stderr: 'invalid filter "description"\n' },
      // A success whose output isn't the one buildx prints.
      { stdout: 'Deleted build cache objects:\nz88w1o3y2anphmpaetejf584x\n' },
      { exitCode: 1, stdout: 'Total:\t4.541GB\n' },
    ]) {
      const docker = fakeDocker([
        ['context show', { stdout: 'default\n' }],
        ['buildx prune', reply],
      ]);
      expect(
        (await cleanupDocker(docker.run, machine())).buildCacheBytes,
        JSON.stringify(reply),
      ).toBeNull();
    }
    // One prune answered and the other didn't: some may be left.
    let prunes = 0;
    const half = fakeDocker([
      ['context show', { stdout: 'default\n' }],
      [
        'buildx prune',
        () =>
          prunes++ === 0
            ? { stdout: PRUNED }
            : { exitCode: 1, stderr: 'ERROR: invalid filter operator\n' },
      ],
    ]);
    expect(
      (await cleanupDocker(half.run, machine())).buildCacheBytes,
    ).toBeNull();
    expect(buildCacheLine(null)).toEqual({
      error: true,
      line: "agentpicks couldn't remove all the build cache its image builds left. Run docker system df to see Docker's build cache.",
    });
    expect(buildCacheLine(4_541_000_000)).toEqual({
      error: false,
      line: "Removed 4.5 GB of build cache the sandbox and agent images' builds left.",
    });
    // What Docker reports when nothing matched, and an older Docker that ignores the filter, alike.
    expect(buildCacheLine(0)).toBeNull();
  });
});

describe('removeSessionContainers', () => {
  it('removes only the containers carrying this session’s label and their networks', async () => {
    const docker = fakeDocker([['ps', { stdout: 'c3 net3\n' }]]);
    expect(await removeSessionContainers('s-1', docker.run)).toEqual(['c3']);
    expect(docker.calls).toEqual([
      [
        'ps',
        '--all',
        '--filter',
        'label=dev.devtune.agentpicks.session=s-1',
        '--format',
        '{{.ID}} {{.Label "dev.devtune.agentpicks.network"}}',
      ],
      ['rm', '--force', 'c3'],
      ['network', 'rm', 'net3'],
    ]);
  });
});

describe('runRequirements', () => {
  it("states a run's needs from the provider's limits", () => {
    expect(runRequirements()).toBe(
      "Each run gets a fresh container with 2 CPUs and 4 GB of memory, needs 20 GB free on Docker's disk and may write up to 15 GB there while it runs.",
    );
  });
});
