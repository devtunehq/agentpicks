/**
 * ABOUTME: Covers `agentpicks doctor` on a fake machine and a fake Docker: each check's ok, warn
 * and fail, the exit code, the --json shape, and that no credential value reaches its output.
 */
import { describe, expect, it } from 'vitest';

import { sandboxImageContext } from '../sandbox-image/context';
import { DockerRequiredError } from '../sandbox/docker';
import { planAgent } from './agent-plan';
import { chooseAgent } from './discover';
import { doctorCommand, type DoctorHost } from './doctor';
import { TARGET } from './fake-devtune';
import { FAKE_HOME, FAKE_NOW, fakeHost, SHIPPED_DOCKERFILE } from './fake-host';
import { savedSession } from './fake-oauth';
import { RUNNER } from './help';
import { IMAGE_BUILD_CACHE_STEPS } from './image';
import { main, type CliContext } from './main';
import { firstReadyAgent } from './quick-try';
import { SANDBOX_IMAGE_FORMAT } from './sandbox-image';

const TAG = `agentpicks-sandbox:${RUNNER.version}`;
const SAVED_LOGIN = `${FAKE_HOME}/.config/agentpicks/credentials.json`;
const HOUR = 3_600_000;
/** The start of the line doctor ends with when no check fails, before the agent's name. */
const NEXT =
  'Next: agentpicks run --category error-tracking --stack express --agent ';
/** Doctor's check lines, without the blank line and `Next:` line it ends with when it prints one. */
function checkLines(lines: string[]): string[] {
  return lines.at(-1)?.startsWith('Next:') ? lines.slice(0, -2) : lines;
}
/** The sandbox image's layers, which an agent image built on it starts with. */
const SANDBOX_LAYERS = ['sha256:almalinux', 'sha256:runtimes'];
/** The recipe this version builds on an x86_64 Docker, which a local build labels its image with. */
const RECIPE = sandboxImageContext(SHIPPED_DOCKERFILE, 'x86_64').recipe;
/** A sandbox image as `doctor` inspects it: platform, size, layers, registry digests and labels. */
function sandboxInspect({
  platform = 'linux/amd64',
  digests = [],
  labels = { 'dev.devtune.agentpicks.recipe': RECIPE },
}: {
  platform?: string;
  digests?: string[];
  labels?: Record<string, string>;
} = {}) {
  return `${platform} 549000000 ${JSON.stringify(SANDBOX_LAYERS)} ${JSON.stringify(digests)} ${JSON.stringify(labels)}`;
}

type Reply = { exitCode: number; stdout: string; stderr: string };

/** A build cache record as `docker buildx du --format json` prints one. */
type CacheRecord = { Description: string; Shared: boolean; Size: string };
/** An unshared record of `cleanup`'s build cache: the agent images' install step, or the sandbox image's runtimes step. */
function cacheRecord(step: 0 | 1, Size: string, Shared = false): CacheRecord {
  return { Description: IMAGE_BUILD_CACHE_STEPS[step]!, Shared, Size };
}

/** A Docker that answers each command by its first two words; `throws` has no docker on PATH. */
function fakeDocker({
  version = '29.9.2',
  versionReply,
  info = 'x86_64\t/var/lib/docker\tArch Linux\tdevbox',
  image = sandboxInspect(),
  imageReply,
  endpoint = 'unix:///var/run/docker.sock',
  agentImages = [],
  agentImagesReply,
  buildCache = [],
  buildCacheReply,
  throws = false,
}: {
  version?: string;
  versionReply?: Reply;
  info?: string;
  image?: string | null;
  imageReply?: Reply;
  /** The context's endpoint; null when `docker context inspect` fails. */
  endpoint?: string | null;
  /** This version's cached agent images, by tag with their sizes and layers. */
  agentImages?: [string, number, string[]][];
  /** Answers `image ls`, in place of listing `agentImages`. */
  agentImagesReply?: Reply;
  /** The builder's build cache, which `buildx du` filters by description as BuildKit does. */
  buildCache?: CacheRecord[];
  /** Answers `buildx du`, in place of filtering `buildCache`. */
  buildCacheReply?: Reply;
  throws?: boolean;
} = {}) {
  const calls: string[][] = [];
  const run = async (args: string[]): Promise<Reply> => {
    calls.push(args);
    if (throws) throw new DockerRequiredError('no docker command on PATH');
    const ok = (stdout: string) => ({ exitCode: 0, stdout, stderr: '' });
    if (args[0] === 'version') return versionReply ?? ok(`${version}\n`);
    if (args[0] === 'info') return ok(`${info}\n`);
    if (args[0] === 'context' && args[1] === 'show') return ok('default\n');
    if (args[0] === 'buildx' && args[1] === 'du') {
      if (buildCacheReply) return buildCacheReply;
      // The filter's pattern, `description~="^...$"`, reads the same as a JavaScript regular expression.
      const filter = args[args.indexOf('--filter') + 1]!;
      const pattern = new RegExp(/^description~="(.*)"$/.exec(filter)![1]!);
      return ok(
        buildCache
          .filter((record) => pattern.test(record.Description))
          .map((record) => `${JSON.stringify(record)}\n`)
          .join(''),
      );
    }
    if (args[0] === 'context')
      return endpoint === null
        ? { exitCode: 1, stdout: '', stderr: 'context not found' }
        : ok(`${endpoint}\n`);
    if (args[0] === 'image' && args[1] === 'ls')
      return (
        agentImagesReply ?? ok(agentImages.map(([tag]) => `${tag}\n`).join(''))
      );
    if (args[0] === 'image' && args[3]?.startsWith('{{.Size}}'))
      return ok(
        args
          .slice(4)
          .map((tag) => {
            const [, size, layers] = agentImages.find(([t]) => t === tag)!;
            return `${size} ${JSON.stringify(layers)}\n`;
          })
          .join(''),
      );
    if (args[0] === 'image' && imageReply) return imageReply;
    if (args[0] === 'image')
      return image === null
        ? { exitCode: 1, stdout: '', stderr: `No such image: ${TAG}` }
        : ok(`${image}\n`);
    throw new Error(`unexpected docker ${args.join(' ')}`);
  };
  return { run, calls };
}

function doctorHost(
  docker = fakeDocker(),
  {
    node = '24.11.0',
    free = 120e9,
    deadline = 5000,
  }: { node?: string; free?: number; deadline?: number } = {},
): HostWithoutProbe & { measured: string[] } {
  const measured: string[] = [];
  return {
    nodeVersion: node,
    hostname: 'devbox',
    freeBytes: (path) => (measured.push(path), free),
    docker: docker.run,
    dockerDeadlineMs: deadline,
    measured,
  };
}

function context(host: Parameters<typeof fakeHost>[0] = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost(host),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: '/work',
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
  };
  return { ctx, lines, errors };
}

/** Claude Code installed and signed in with a key, and an API key for DevTune. */
const READY = {
  commands: { claude: '2.1.322 (Claude Code)' },
  env: {
    ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
    DEVTUNE_API_KEY: TARGET.apiKey,
    DEVTUNE_PROJECT_ID: TARGET.projectId,
  },
};

/** A doctor host whose agent `--version` probe, when not given, reads the fake machine's commands. */
type HostWithoutProbe = Omit<DoctorHost, 'agentVersion'> &
  Partial<Pick<DoctorHost, 'agentVersion'>>;

async function doctor(
  machine: Parameters<typeof fakeHost>[0],
  host: HostWithoutProbe = doctorHost(),
  argv: string[] = [],
) {
  const { ctx, lines, errors } = context(machine);
  const code = await doctorCommand(argv, ctx, {
    agentVersion: async (path) => ctx.io.version(path),
    ...host,
  });
  return { code, lines, errors };
}

describe('agentpicks doctor', () => {
  it('prints one ok line per check and exits 0 on a ready machine', async () => {
    expect(await doctor(READY)).toEqual({
      code: 0,
      lines: [
        'ok    Node.js 24.11.0',
        'ok    Docker 29.9.2',
        "ok    Docker's disk: 120 GB free at /var/lib/docker",
        `ok    Sandbox image ${TAG}, 0.5 GB, built here`,
        'ok    Claude Code 2.1.322 at /usr/local/bin/claude: ready to run',
        `ok    DevTune: API key from DEVTUNE_API_KEY, project ${TARGET.projectId} from DEVTUNE_PROJECT_ID; run agentpicks whoami to verify`,
        '',
        `${NEXT}claude-code --no-upload`,
      ],
      errors: [],
    });
  });

  describe("ends with a local run command for the first agent ready to run, only when no check fails and Docker's disk has room", () => {
    const CODEX = {
      commands: { ...READY.commands, codex: 'codex-cli 0.173.0' },
      env: { ...READY.env, OPENAI_API_KEY: 'sk-openai-env-secret-0007' },
    };
    const nextLines = (lines: string[]) =>
      lines.filter((line) => line.startsWith('Next:'));

    it("names the first of two agents ready, in doctor's order", async () => {
      const { code, lines } = await doctor(CODEX);
      expect(code).toBe(0);
      expect(lines.filter((l) => l.endsWith(': ready to run'))).toHaveLength(2);
      expect(nextLines(lines)).toEqual([`${NEXT}claude-code --no-upload`]);
    });

    it('names a ready agent after one that is not ready', async () => {
      const { ANTHROPIC_API_KEY: _, ...env } = CODEX.env;
      const { code, lines } = await doctor({ ...CODEX, env });
      expect(code).toBe(0);
      expect(lines).toContain(
        'warn  Claude Code 2.1.322 at /usr/local/bin/claude: not ready to run',
      );
      expect(nextLines(lines)).toEqual([`${NEXT}codex --no-upload`]);
    });

    it('names the agent run --category chooses without --agent', async () => {
      const { ANTHROPIC_API_KEY: _, ...env } = CODEX.env;
      for (const machine of [CODEX, { ...CODEX, env }]) {
        const { lines } = await doctor(machine);
        const chosen = firstReadyAgent(context(machine).ctx.io);
        expect(nextLines(lines)).toEqual([`${NEXT}${chosen} --no-upload`]);
      }
    });

    it('prints none with no agent ready', async () => {
      const { ANTHROPIC_API_KEY: _, ...env } = READY.env;
      const { code, lines } = await doctor({ ...READY, env });
      expect(code).toBe(1);
      expect(nextLines(lines)).toEqual([]);
      expect(lines.at(-1)).not.toBe('');
    });

    it.each([
      ['no docker on PATH', fakeDocker({ throws: true }), 120e9],
      [
        "a daemon that isn't reachable",
        fakeDocker({
          versionReply: { exitCode: 1, stdout: '', stderr: 'down' },
        }),
        120e9,
      ],
      ["too little free on Docker's disk", fakeDocker(), 12e9],
    ])('prints none with %s', async (_, docker, free) => {
      const { code, lines } = await doctor(READY, doctorHost(docker, { free }));
      expect(code).toBe(1);
      expect(nextLines(lines)).toEqual([]);
    });

    it('prints none when another check fails', async () => {
      const { code, lines } = await doctor({
        ...READY,
        env: { ...READY.env, DEVTUNE_API_KEY: 'not-a-key-secret-0002' },
      });
      expect(code).toBe(1);
      expect(nextLines(lines)).toEqual([]);
    });

    it("prints none when Docker's disk isn't measured, which run measures and can refuse", async () => {
      const host = doctorHost();
      host.freeBytes = () => null;
      const { code, lines } = await doctor(READY, host);
      expect(code).toBe(0);
      expect(lines[2]).toBe("warn  Docker's disk: not measured here");
      expect(nextLines(lines)).toEqual([]);
    });
  });

  it('fails a Node.js older than the package engines', async () => {
    const { code, lines } = await doctor(
      READY,
      doctorHost(fakeDocker(), { node: '18.19.0' }),
    );
    expect(code).toBe(1);
    expect(lines.slice(0, 2)).toEqual([
      'fail  Node.js 18.19.0, and agentpicks needs 20 or later',
      '      Install Node.js 20 or later, then run agentpicks doctor again.',
    ]);
  });

  it('fails with no docker on PATH, and checks neither disk nor image', async () => {
    const docker = fakeDocker({ throws: true });
    const { code, lines } = await doctor(READY, doctorHost(docker));
    expect(code).toBe(1);
    expect(lines.slice(1, 4)).toEqual([
      'fail  Docker: no docker command on PATH',
      '      Install Docker (https://docs.docker.com/get-docker/), start it, then run agentpicks doctor again.',
      'ok    Claude Code 2.1.322 at /usr/local/bin/claude: ready to run',
    ]);
  });

  it('fails a daemon that is down or does not answer in time', async () => {
    const down = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          versionReply: {
            exitCode: 1,
            stdout: '',
            stderr:
              'Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?\n',
          },
        }),
      ),
    );
    expect(down.code).toBe(1);
    expect(down.lines.slice(1, 3)).toEqual([
      "fail  Docker isn't reachable",
      '      Run docker version to see why, check docker context ls and DOCKER_HOST, and start Docker if stopped. Then run agentpicks doctor again.',
    ]);
    const denied = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          versionReply: {
            exitCode: 1,
            stdout: '',
            stderr:
              'permission denied while trying to connect to the docker API at unix:///var/run/docker.sock\n',
          },
        }),
      ),
    );
    expect(denied.lines[1]).toBe("fail  Docker refused this user's connection");
    const hung = await doctor(
      READY,
      doctorHost(
        fakeDocker({ versionReply: { exitCode: -1, stdout: '', stderr: '' } }),
      ),
    );
    expect(hung.lines[1]).toBe("fail  Docker didn't answer within 5 s");
  });

  it('gives every docker command one shared deadline, and reads one still running then as unanswered', async () => {
    const slow = fakeDocker();
    const started: string[] = [];
    const host = doctorHost(
      {
        ...slow,
        run: (args) => {
          started.push(args[0]!);
          return args[0] === 'version' || args[0] === 'info'
            ? slow.run(args)
            : new Promise(() => {});
        },
      },
      { deadline: 20 },
    );
    const { code, lines } = await doctor(READY, host);
    expect(started).toEqual([
      'version',
      'info',
      'context',
      'image',
      'image',
      'context',
    ]);
    expect(code).toBe(0);
    expect(lines.slice(1, 6)).toEqual([
      'ok    Docker 29.9.2',
      "warn  Docker's disk: not measured here",
      expect.stringMatching(/^ {6}Ensure Docker's disk has 20 GB free\./),
      `warn  Sandbox image ${TAG}: couldn't check`,
      '      Run agentpicks doctor again; if it still fails, run docker version or restart Docker.',
    ]);
    const hung = doctorHost(
      { ...slow, run: () => new Promise(() => {}) },
      {
        deadline: 20,
      },
    );
    expect((await doctor(READY, hung)).lines[1]).toBe(
      "fail  Docker didn't answer within 0.02 s",
    );
  });

  it("fails the Docker check when docker info fails, as run would, without Docker's text", async () => {
    const docker = fakeDocker();
    const host = doctorHost({
      ...docker,
      run: async (args) =>
        args[0] === 'info'
          ? {
              exitCode: 1,
              stdout: '',
              stderr: 'permission denied on /info at tcp://dev:pw-0009@host\n',
            }
          : docker.run(args),
    });
    const { code, lines } = await doctor(READY, host);
    expect(code).toBe(1);
    expect(lines.slice(1, 6)).toEqual([
      'fail  Docker 29.9.2: docker info failed',
      '      agentpicks run reads the architecture from docker info. Run docker info to see why, and check your Docker context (docker context ls) and DOCKER_HOST.',
      "warn  Docker's disk: not measured here",
      expect.stringMatching(/^ {6}Ensure/),
      `ok    Sandbox image ${TAG}, 0.5 GB, built here`,
    ]);
    expect(lines.join('\n')).not.toContain('pw-0009');
  });

  it('fails an architecture run refuses, whatever the image inspection says', async () => {
    const { code, lines } = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          info: 's390x\t/var/lib/docker\tArch Linux\tdevbox',
          imageReply: { exitCode: 1, stdout: '', stderr: 'i/o timeout' },
        }),
      ),
    );
    expect(code).toBe(1);
    expect(lines.slice(1, 3)).toEqual([
      'fail  Docker 29.9.2: agentpicks runs on x86_64 or arm64 machines, and Docker reports s390x.',
      '      Run agentpicks on an x86_64 or arm64 machine.',
    ]);
    expect(lines[4]).toBe(`warn  Sandbox image ${TAG}: couldn't check`);
  });

  it("fails when Docker's disk has less free than a run needs", async () => {
    const { code, lines } = await doctor(
      { ...READY, env: { ...READY.env, npm_command: 'exec' } },
      doctorHost(fakeDocker(), { free: 12.34e9 }),
    );
    expect(code).toBe(1);
    expect(lines.slice(2, 4)).toEqual([
      "fail  Docker's disk: 12.3 GB free at /var/lib/docker, and a run needs 20 GB",
      '      Run npx @devtune/agentpicks cleanup to remove what agentpicks created, or docker system prune for unused Docker data.',
    ]);
  });

  it.each([
    [
      'Docker Desktop',
      { info: 'x86_64\t/var/lib/docker\tDocker Desktop\tdocker-desktop' },
    ],
    ['a VM daemon', { info: 'x86_64\t/var/lib/docker\tUbuntu 24.04\tcolima' }],
    [
      'a remote daemon named like this machine',
      { endpoint: 'tcp://203.0.113.9:2376' },
    ],
    ['an ssh endpoint', { endpoint: 'ssh://dev@devbox' }],
    ['a context that cannot be read', { endpoint: null }],
  ])(
    "warns, unmeasured, when Docker's disk isn't on this machine (%s)",
    async (_, options) => {
      const host = doctorHost(fakeDocker(options));
      const { code, lines } = await doctor(READY, host);
      expect(code).toBe(0);
      expect(host.measured).toEqual([]);
      expect(lines[2]).toBe("warn  Docker's disk: not measured here");
      expect(lines[3]).toMatch(
        /^ {6}Ensure Docker's disk has 20 GB free\. Each run gets a fresh container with 2 CPUs/,
      );
    },
  );

  it('warns, unmeasured, when the root directory cannot be read', async () => {
    const host = doctorHost();
    host.freeBytes = () => null;
    const { lines } = await doctor(READY, host);
    expect(lines[2]).toMatch(/^warn {2}Docker's disk: not measured here/);
  });

  it('says where the sandbox image came from, or what the first run does, reading no network', async () => {
    const digest = `sha256:3f2a91c0${'0'.repeat(56)}`;
    const ref = `ghcr.io/devtunehq/agentpicks-sandbox@${digest}`;
    const pinned = {
      '/pkg/docker/images.json': JSON.stringify({ sandbox: ref }),
    };
    const line = async (
      image: string | null,
      {
        files = {},
        env = {},
      }: { files?: Record<string, string>; env?: Record<string, string> } = {},
    ) => {
      const docker = fakeDocker({ image });
      const { code, lines } = await doctor(
        { ...READY, files, env: { ...READY.env, ...env } },
        doctorHost(docker),
      );
      expect(code).toBe(0);
      expect(docker.calls.every((call) => call[0] !== 'pull')).toBe(true);
      return lines[3];
    };
    // Not on this machine: what the first run does.
    expect(await line(null, { files: pinned })).toBe(
      `ok    Sandbox image ${TAG}: not on this machine yet (first run pulls it from ghcr.io)`,
    );
    expect(await line(null)).toBe(
      `ok    Sandbox image ${TAG}: not on this machine yet (first run builds it)`,
    );
    expect(
      await line(null, { files: pinned, env: { AGENTPICKS_NO_PULL: '1' } }),
    ).toBe(
      `ok    Sandbox image ${TAG}: not on this machine yet (first run builds it; AGENTPICKS_NO_PULL is set)`,
    );
    // Pulled, by its digest in ghcr.io; built here, by this version's recipe.
    const pulled = sandboxInspect({
      digests: [ref, `agentpicks-sandbox@${digest}`],
      labels: { 'dev.devtune.agentpicks.recipe': RECIPE },
    });
    expect(await line(pulled, { files: pinned })).toBe(
      `ok    Sandbox image ${TAG}, 0.5 GB, pulled from ghcr.io (sha256:3f2a91c0)`,
    );
    expect(await line(sandboxInspect(), { files: pinned })).toBe(
      `ok    Sandbox image ${TAG}, 0.5 GB, built here`,
    );
    // A tag the first run replaces.
    expect(
      await line(sandboxInspect({ platform: 'linux/arm64' }), {
        files: pinned,
      }),
    ).toBe(
      `ok    Sandbox image ${TAG}: not on this machine for linux/amd64 yet (first run pulls it from ghcr.io)`,
    );
    for (const other of [
      sandboxInspect({ labels: {} }),
      sandboxInspect({
        labels: { 'dev.devtune.agentpicks.recipe': 'sha256:older' },
      }),
    ])
      expect(await line(other)).toBe(
        `ok    Sandbox image ${TAG}: the image with this tag isn't this version's (first run builds it)`,
      );
  });

  it('fails when no supported agent is installed', async () => {
    const { code, lines } = await doctor({ env: READY.env });
    expect(code).toBe(1);
    expect(lines.slice(4, 6)).toEqual([
      'fail  Coding agents: none agentpicks can run is installed',
      '      Install one of: Claude Code, Codex, OpenCode, Pi, Antigravity CLI, Muse Code.',
    ]);
  });

  it("warns on an agent run can't use while another is ready, with run's own refusal as the fix", async () => {
    const { code, lines } = await doctor({
      ...READY,
      commands: { ...READY.commands, opencode: '2.4.4' },
    });
    expect(code).toBe(0);
    expect(lines.slice(5, 7)).toEqual([
      'warn  OpenCode 2.4.4 at /usr/local/bin/opencode: not ready to run',
      `      OpenCode needs a provider and model, and none is set. Set "model": "anthropic/claude-sonnet-5-5" in ${FAKE_HOME}/.config/opencode/opencode.json, or pass --model anthropic/claude-sonnet-5-5 for one run.`,
    ]);
  });

  it('fails when no installed agent is ready', async () => {
    const { code, lines } = await doctor({
      commands: READY.commands,
      env: {
        DEVTUNE_API_KEY: TARGET.apiKey,
        DEVTUNE_PROJECT_ID: TARGET.projectId,
      },
    });
    expect(code).toBe(1);
    expect(lines.slice(4, 6)).toEqual([
      'fail  Claude Code 2.1.322 at /usr/local/bin/claude: not ready to run',
      '      Claude Code has no sign-in on this machine. Run claude and sign in, or set ANTHROPIC_API_KEY or CLAUDE_CODE_OAUTH_TOKEN (from claude setup-token).',
    ]);
  });

  it('warns when not signed in to DevTune, since runs need no account', async () => {
    const { code, lines } = await doctor({
      commands: READY.commands,
      env: { ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001' },
    });
    expect(code).toBe(0);
    expect(checkLines(lines).slice(-2)).toEqual([
      'warn  DevTune: not signed in',
      '      Bundles stay on this machine. Run agentpicks login to upload them.',
    ]);
    const projectOnly = await doctor({
      commands: READY.commands,
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
        DEVTUNE_PROJECT_ID: TARGET.projectId,
      },
    });
    expect(checkLines(projectOnly.lines).at(-2)).toBe(
      'warn  DevTune: not signed in',
    );
  });

  it('names a saved sign-in and a saved API key by their project', async () => {
    const session = await doctor({
      commands: READY.commands,
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
        DEVTUNE_API_BASE_URL: TARGET.baseUrl,
      },
      files: { [SAVED_LOGIN]: JSON.stringify(savedSession(FAKE_NOW + HOUR)) },
    });
    expect(checkLines(session.lines).at(-1)).toBe(
      `ok    DevTune: signed in, project ${TARGET.projectId}`,
    );
    const key = await doctor({
      commands: READY.commands,
      env: { ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001' },
      files: {
        [SAVED_LOGIN]: JSON.stringify({
          projectId: TARGET.projectId,
          apiKey: TARGET.apiKey,
        }),
      },
    });
    expect(checkLines(key.lines).at(-1)).toBe(
      `ok    DevTune: API key from ${SAVED_LOGIN}, project ${TARGET.projectId} from the saved sign-in; run agentpicks whoami to verify`,
    );
  });

  it("fails a DevTune key set up but unusable, with run's refusal and never the key", async () => {
    const malformed = await doctor({
      ...READY,
      env: { ...READY.env, DEVTUNE_API_KEY: 'not-a-key-secret-0002' },
    });
    expect(malformed.code).toBe(1);
    expect(malformed.lines.slice(-2)).toEqual([
      "fail  DevTune: the sign-in can't be used",
      "      DEVTUNE_API_KEY isn't a DevTune project API key: it starts with dtk_live_ followed by letters and digits. Copy it again from API Keys in DevTune.",
    ]);
  });

  it('passes DEVTUNE_API_KEY without DEVTUNE_PROJECT_ID, whose project DevTune names on upload', async () => {
    const { code, lines } = await doctor({
      ...READY,
      env: { ...READY.env, DEVTUNE_PROJECT_ID: '' },
    });
    expect(code).toBe(0);
    expect(checkLines(lines).at(-1)).toBe(
      'ok    DevTune: API key from DEVTUNE_API_KEY, project read from DevTune on upload; run agentpicks whoami to check',
    );
  });

  it('prints one JSON object with --json', async () => {
    const { code, lines } = await doctor(
      { ...READY, commands: { ...READY.commands, opencode: '2.4.4' } },
      doctorHost(fakeDocker({ image: null })),
      ['--json'],
    );
    expect(code).toBe(0);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({
      ok: true,
      checks: [
        {
          check: 'node',
          status: 'ok',
          summary: 'Node.js 24.11.0',
          fix: null,
          version: '24.11.0',
          required: '>=20',
        },
        {
          check: 'docker',
          status: 'ok',
          summary: 'Docker 29.9.2',
          fix: null,
          version: '29.9.2',
        },
        {
          check: 'docker-disk',
          status: 'ok',
          summary: "Docker's disk: 120 GB free at /var/lib/docker",
          fix: null,
          freeBytes: 120e9,
          requiredBytes: 20e9,
        },
        {
          check: 'sandbox-image',
          status: 'ok',
          summary: `Sandbox image ${TAG}: not on this machine yet (first run builds it)`,
          fix: null,
          tag: TAG,
          built: false,
          sizeBytes: null,
          source: null,
        },
        {
          check: 'agent',
          status: 'ok',
          summary: 'Claude Code 2.1.322 at /usr/local/bin/claude: ready to run',
          fix: null,
          agent: 'claude-code',
          version: '2.1.322',
          path: '/usr/local/bin/claude',
          ready: true,
        },
        {
          check: 'agent',
          status: 'warn',
          summary:
            'OpenCode 2.4.4 at /usr/local/bin/opencode: not ready to run',
          fix: `OpenCode needs a provider and model, and none is set. Set "model": "anthropic/claude-sonnet-5-5" in ${FAKE_HOME}/.config/opencode/opencode.json, or pass --model anthropic/claude-sonnet-5-5 for one run.`,
          agent: 'opencode',
          version: '2.4.4',
          path: '/usr/local/bin/opencode',
          ready: false,
          configFiles: [
            `${FAKE_HOME}/.config/opencode/opencode.json`,
            `${FAKE_HOME}/.config/opencode/opencode.jsonc`,
          ],
          providerKeys: [
            { name: 'ANTHROPIC_API_KEY', set: true, needed: false },
            { name: 'OPENAI_API_KEY', set: false, needed: false },
          ],
        },
        {
          check: 'devtune',
          status: 'ok',
          summary: `DevTune: API key from DEVTUNE_API_KEY, project ${TARGET.projectId} from DEVTUNE_PROJECT_ID; run agentpicks whoami to verify`,
          fix: null,
          signIn: 'api-key',
          projectId: TARGET.projectId,
        },
      ],
    });
  });

  it('prints no credential value, ready or refused, as text or JSON', async () => {
    const secrets = [
      'sk-ant-env-secret-0001',
      'sk-ant-oat01-file-secret-0003',
      'sk-ant-ort01-refresh-secret-0004',
      'codex-refresh-secret-0005',
      'codex-id-secret-0006',
      'access-one',
      'refresh-one',
      TARGET.apiKey,
      'not-a-key-secret-0002',
      'sk-openai-secret-0014',
    ];
    const signIns = {
      [`${FAKE_HOME}/.claude/.credentials.json`]: JSON.stringify({
        claudeAiOauth: {
          accessToken: 'sk-ant-oat01-file-secret-0003',
          refreshToken: 'sk-ant-ort01-refresh-secret-0004',
          expiresAt: FAKE_NOW + 8 * HOUR,
        },
      }),
      [`${FAKE_HOME}/.codex/auth.json`]: JSON.stringify({
        auth_mode: 'chatgpt',
        tokens: {
          id_token: 'codex-id-secret-0006',
          access_token: 'codex-access-expired',
          refresh_token: 'codex-refresh-secret-0005',
        },
      }),
    };
    const machines: Parameters<typeof fakeHost>[0][] = [
      {
        commands: { ...READY.commands, codex: 'codex-cli 0.173.0' },
        env: { ...READY.env, DEVTUNE_API_BASE_URL: TARGET.baseUrl },
        files: {
          ...signIns,
          [SAVED_LOGIN]: JSON.stringify(savedSession(FAKE_NOW + HOUR)),
        },
      },
      {
        commands: { ...READY.commands, codex: 'codex-cli 0.173.0' },
        env: { DEVTUNE_API_BASE_URL: TARGET.baseUrl },
        files: {
          ...signIns,
          [SAVED_LOGIN]: JSON.stringify(savedSession(FAKE_NOW + HOUR)),
        },
      },
      {
        commands: { ...READY.commands, codex: 'codex-cli 0.173.0' },
        env: { DEVTUNE_API_KEY: 'not-a-key-secret-0002' },
        files: signIns,
      },
      {
        commands: { opencode: '1.0.0', pi: '0.5.0' },
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
          OPENAI_API_KEY: 'sk-openai-secret-0014',
          PI_CODING_AGENT_DIR: '/pi',
        },
        files: {
          '/pi/settings.json':
            '{"defaultProvider": "openai", "defaultModel": "gpt-6-luna"}',
        },
      },
    ];
    for (const machine of machines)
      for (const argv of [[], ['--json']]) {
        const { lines, errors } = await doctor(machine, doctorHost(), argv);
        const output = [...lines, ...errors].join('\n');
        for (const secret of secrets) expect(output).not.toContain(secret);
      }
  });

  it('suggests cleanup at 5 GB of Agent Picks images, using the launch command', async () => {
    const machine = { ...READY, env: { ...READY.env, npm_command: 'exec' } };
    const hint =
      '      Run npx @devtune/agentpicks cleanup to remove Agent Picks images and their build cache.';
    for (const size of [4.9e9, 5e9]) {
      const docker = fakeDocker({
        agentImages: [[`${TAG}-agent`, size, SANDBOX_LAYERS]],
      });
      const { lines } = await doctor(machine, doctorHost(docker));
      expect(lines.includes(hint)).toBe(size >= 5e9);
      expect(lines.at(-1)).toBe(
        'Next: npx @devtune/agentpicks run --category error-tracking --stack express --agent claude-code --no-upload',
      );
    }
    const unavailable = fakeDocker({ throws: true });
    const { lines } = await doctor(machine, doctorHost(unavailable));
    expect(lines).not.toContain(hint);
  });

  // fakeDocker refuses every command it doesn't answer, a prune or rmi included, which would leave no figure here.
  it('counts the build cache cleanup removes toward its figure and the cleanup threshold, reading it without changing it', async () => {
    const hint =
      '      Run agentpicks cleanup to remove Agent Picks images and their build cache.';
    const agentImages: [string, number, string[]][] = [
      [`${TAG}-claude_code-2.1.336-0123456789ab`, 3e9, SANDBOX_LAYERS],
    ];
    const cache = [cacheRecord(0, '1.6GB'), cacheRecord(1, '625.9MB')];
    const docker = fakeDocker({ agentImages, buildCache: cache });
    const { lines } = await doctor(READY, doctorHost(docker));
    expect(lines.slice(4, 6)).toEqual([
      'ok    Agent images, 2.5 GB beyond the sandbox image: Claude Code 2.1.336 2.5 GB; build cache 2.2 GB',
      hint,
    ]);
    const json = await doctor(READY, doctorHost(docker), ['--json']);
    expect(JSON.parse(json.lines[0]!).checks[4]).toMatchObject({
      totalBytes: 2_451_000_000,
      buildCacheBytes: 2_225_900_000,
    });
    // The same images without the cache stay under the threshold.
    const alone = await doctor(READY, doctorHost(fakeDocker({ agentImages })));
    expect(alone.lines[4]).toBe(
      'ok    Agent images, 2.5 GB beyond the sandbox image: Claude Code 2.1.336 2.5 GB',
    );
    expect(alone.lines).not.toContain(hint);
    // A cache with no agent image of this version is still shown, and counted.
    const cacheOnly = await doctor(
      READY,
      doctorHost(fakeDocker({ buildCache: [cacheRecord(0, '4.7GB')] })),
    );
    expect(cacheOnly.lines.slice(4, 6)).toEqual([
      'ok    Agent Picks build cache, 4.7 GB',
      hint,
    ]);
    // A bare byte count, as Docker's docs show `Size`, counts the same.
    const rawBytes = await doctor(
      READY,
      doctorHost(fakeDocker({ buildCache: [cacheRecord(0, '4700000000')] })),
    );
    expect(rawBytes.lines[4]).toBe('ok    Agent Picks build cache, 4.7 GB');
  });

  it.each<[string, Parameters<typeof fakeDocker>[0], Record<string, string>]>([
    [
      'du fails',
      {
        buildCacheReply: {
          exitCode: 1,
          stdout: '',
          stderr: 'unknown flag: --format',
        },
      },
      {},
    ],
    [
      'du prints a line that is not a record',
      {
        buildCacheReply: {
          exitCode: 0,
          stdout: 'ID RECLAIMABLE SIZE\n',
          stderr: '',
        },
      },
      {},
    ],
    [
      'BUILDX_BUILDER picks a builder doctor does not read',
      { buildCache: [cacheRecord(0, '4.7GB')] },
      { BUILDX_BUILDER: 'depot' },
    ],
  ])(
    'leaves the build cache out of the figure and the threshold when %s',
    async (_, docker, env) => {
      const machine = { ...READY, env: { ...READY.env, ...env } };
      const agentImages: [string, number, string[]][] = [
        [`${TAG}-claude_code-2.1.336-0123456789ab`, 3e9, SANDBOX_LAYERS],
      ];
      const fake = fakeDocker({ ...docker, agentImages });
      const { code, lines } = await doctor(machine, doctorHost(fake));
      expect(code).toBe(0);
      expect(lines[4]).toBe(
        'ok    Agent images, 2.5 GB beyond the sandbox image: Claude Code 2.1.336 2.5 GB',
      );
      expect(lines.join('\n')).not.toContain('cleanup');
      const json = await doctor(machine, doctorHost(fake), ['--json']);
      expect(JSON.parse(json.lines[0]!).checks[4].buildCacheBytes).toBeNull();
    },
  );

  it("counts only unshared records with a step's whole description, as a buildx that ignores the filter returns others", async () => {
    const other = {
      Description: 'mount / from exec /bin/sh -c make',
      Shared: false,
      Size: '9GB',
    };
    const { lines } = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          buildCacheReply: {
            exitCode: 0,
            stdout: [other, cacheRecord(0, '1GB'), cacheRecord(0, '3GB', true)]
              .map((record) => JSON.stringify(record))
              .join('\n'),
            stderr: '',
          },
        }),
      ),
    );
    // Both reads answer with every record; each counts only its own step's unshared one.
    expect(lines[4]).toBe('ok    Agent Picks build cache, 1 GB');
    // Below 0.05 GB the cache would read as 0 GB, so no line.
    const tiny = await doctor(
      READY,
      doctorHost(fakeDocker({ buildCache: [cacheRecord(1, '40MB')] })),
    );
    expect(tiny.lines.join('\n')).not.toContain('build cache');
  });

  it("shows each provider key's state under the OpenCode and Pi checks, warning only on one the model's provider needs", async () => {
    const { lines } = await doctor(
      {
        commands: { opencode: '1.0.0', pi: '0.5.0' },
        env: {
          OPENAI_API_KEY: 'only-a-test-key',
          XDG_CONFIG_HOME: '/cfg',
          PI_CODING_AGENT_DIR: '/pi',
        },
        files: {
          '/cfg/opencode/opencode.jsonc': '{"model": "openai/gpt-6-luna"}',
          '/pi/settings.json':
            '{"defaultProvider": "anthropic", "defaultModel": "claude-sonnet-5-5"}',
        },
      },
      doctorHost(),
    );
    expect(lines.slice(4, 13)).toEqual([
      'ok    OpenCode 1.0.0 at /usr/local/bin/opencode: ready to run',
      '      Model config checked: /cfg/opencode/opencode.json, /cfg/opencode/opencode.jsonc',
      '      ok    ANTHROPIC_API_KEY unset; OpenCode needs it only for anthropic models',
      '      ok    OPENAI_API_KEY set',
      'warn  Pi 0.5.0 at /usr/local/bin/pi: not ready to run',
      "      Pi runs here use ANTHROPIC_API_KEY from your environment, which isn't set. Set ANTHROPIC_API_KEY and try again.",
      '      Model config checked: /pi/settings.json',
      "      warn  ANTHROPIC_API_KEY unset, and Pi's anthropic model needs it",
      '      ok    OPENAI_API_KEY set',
    ]);
    expect(lines.join('\n')).not.toContain('provider keys:');
    expect(lines.join('\n')).not.toContain('only-a-test-key');
  });

  it.each([
    ['OpenCode', 'opencode', '/cfg/opencode/opencode.json'],
    ['Pi', 'pi', '/pi/settings.json'],
  ])(
    "names the setting and file that make %s's model check pass, and passes once that file sets it",
    async (name, command, file) => {
      const machine = {
        commands: { [command]: '1.0.0' },
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
          XDG_CONFIG_HOME: '/cfg',
          PI_CODING_AGENT_DIR: '/pi',
        },
      };
      const unset = await doctor(machine);
      expect(unset.code).toBe(1);
      const fix = unset.lines[5]!;
      expect(fix).toBe(
        `      ${name} needs a provider and model, and none is set. Set ${
          command === 'pi'
            ? '"defaultProvider": "anthropic", "defaultModel": "claude-sonnet-5-5"'
            : '"model": "anthropic/claude-sonnet-5-5"'
        } in ${file}, or pass --model anthropic/claude-sonnet-5-5 for one run.`,
      );
      // The setting exactly as printed, pasted into the file it names.
      const setting = /Set (.*) in \//.exec(fix)![1]!;
      const set = await doctor({
        ...machine,
        files: { [file]: `{${setting}}` },
      });
      expect(set.code).toBe(0);
      expect(set.lines[4]).toBe(
        `ok    ${name} 1.0.0 at /usr/local/bin/${command}: ready to run`,
      );
    },
  );

  it('tells run to correct --model, not the config file, when the flag gave the model', () => {
    const io = fakeHost({
      commands: { opencode: '1.0.0' },
      env: { XDG_CONFIG_HOME: '/cfg' },
      files: {
        '/cfg/opencode/opencode.json':
          '{"model": "anthropic/claude-sonnet-5-5"}',
      },
    });
    const agent = chooseAgent(io, {
      agent: 'opencode',
      model: 'claude-sonnet-5-5',
    });
    let refusal = '';
    try {
      planAgent(agent);
    } catch (error) {
      refusal = (error as Error).message;
    }
    expect(refusal).toContain('Choose one with --model');
    expect(refusal).not.toContain('/cfg/opencode/opencode.json');
  });

  it('ends with --no-upload only when signed in, since a signed-out run keeps its bundle here', async () => {
    const signedIn = await doctor(READY);
    expect(signedIn.lines.at(-1)).toBe(`${NEXT}claude-code --no-upload`);
    const signedOut = await doctor({
      commands: READY.commands,
      env: { ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001' },
    });
    expect(signedOut.lines.at(-4)).toBe('warn  DevTune: not signed in');
    expect(signedOut.lines.at(-1)).toBe(`${NEXT}claude-code`);
    // AGENTPICKS_REQUIRE_UPLOAD makes a signed-out run refuse to stay local unless --no-upload says so.
    const required = await doctor({
      commands: READY.commands,
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
        AGENTPICKS_REQUIRE_UPLOAD: '1',
      },
    });
    expect(required.lines.at(-1)).toBe(`${NEXT}claude-code --no-upload`);
  });

  it("names each of this version's cached agent images with the disk it takes beyond the sandbox image, and their total", async () => {
    const docker = fakeDocker({
      agentImages: [
        [
          `${TAG}-claude_code-2.1.336-0123456789ab`,
          2_849_000_000,
          [...SANDBOX_LAYERS, 'sha256:claude'],
        ],
        [
          `${TAG}-codex-0.174.0-ba9876543210`,
          2_749_000_000,
          [...SANDBOX_LAYERS, 'sha256:codex'],
        ],
      ],
    });
    const { code, lines } = await doctor(READY, doctorHost(docker));
    expect(code).toBe(0);
    expect(lines.slice(3, 5)).toEqual([
      `ok    Sandbox image ${TAG}, 0.5 GB, built here`,
      'ok    Agent images, 4.5 GB beyond the sandbox image: Claude Code 2.1.336 2.3 GB, Codex 0.174.0 2.2 GB',
    ]);
    // Only this version's agent images, found by their labels, sized in one inspect.
    expect(docker.calls.filter((call) => call[0] === 'image')).toEqual([
      ['image', 'inspect', '--format', SANDBOX_IMAGE_FORMAT, TAG],
      [
        'image',
        'ls',
        '--filter',
        'label=dev.devtune.agentpicks=agent',
        '--filter',
        `label=dev.devtune.agentpicks.version=${RUNNER.version}`,
        '--format',
        '{{.Repository}}:{{.Tag}}',
      ],
      [
        'image',
        'inspect',
        '--format',
        '{{.Size}} {{json .RootFS.Layers}}',
        `${TAG}-claude_code-2.1.336-0123456789ab`,
        `${TAG}-codex-0.174.0-ba9876543210`,
      ],
    ]);
    const json = await doctor(READY, doctorHost(docker), ['--json']);
    expect(JSON.parse(json.lines[0]!).checks[4]).toEqual({
      check: 'agent-images',
      status: 'ok',
      summary:
        'Agent images, 4.5 GB beyond the sandbox image: Claude Code 2.1.336 2.3 GB, Codex 0.174.0 2.2 GB',
      fix: null,
      count: 2,
      totalBytes: 4_500_000_000,
      images: [
        {
          tag: `${TAG}-claude_code-2.1.336-0123456789ab`,
          sizeBytes: 2_300_000_000,
          beyondSandboxImage: true,
        },
        {
          tag: `${TAG}-codex-0.174.0-ba9876543210`,
          sizeBytes: 2_200_000_000,
          beyondSandboxImage: true,
        },
      ],
      buildCacheBytes: 0,
    });
  });

  it('counts whole an agent image built on an older build of the sandbox image, which it no longer shares layers with', async () => {
    const docker = fakeDocker({
      agentImages: [
        [
          `${TAG}-claude_code-2.1.336-0123456789ab`,
          2_849_000_000,
          [...SANDBOX_LAYERS, 'sha256:claude'],
        ],
        [
          `${TAG}-codex-0.174.0-ba9876543210`,
          2_749_000_000,
          ['sha256:almalinux', 'sha256:runtimes-before', 'sha256:codex'],
        ],
      ],
    });
    const { lines } = await doctor(READY, doctorHost(docker));
    expect(lines[4]).toBe(
      'ok    Agent images, 5 GB: Claude Code 2.1.336 2.3 GB beyond the sandbox image, Codex 0.174.0 2.7 GB',
    );
    const json = await doctor(READY, doctorHost(docker), ['--json']);
    expect(JSON.parse(json.lines[0]!).checks[4].images).toEqual([
      {
        tag: `${TAG}-claude_code-2.1.336-0123456789ab`,
        sizeBytes: 2_300_000_000,
        beyondSandboxImage: true,
      },
      {
        tag: `${TAG}-codex-0.174.0-ba9876543210`,
        sizeBytes: 2_749_000_000,
        beyondSandboxImage: false,
      },
    ]);
  });

  it("counts agent images whole without the sandbox image's size, prints no line with none, and warns without Docker's text when it can't list them", async () => {
    const whole = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          image: null,
          agentImages: [
            [
              `${TAG}-pi-1.8.0-0123456789ab`,
              2_849_000_000,
              [...SANDBOX_LAYERS, 'sha256:pi'],
            ],
          ],
        }),
      ),
    );
    expect(whole.lines[4]).toBe('ok    Agent images, 2.8 GB: Pi 1.8.0 2.8 GB');
    const none = await doctor(READY, doctorHost(fakeDocker()));
    expect(none.lines.join('\n')).not.toContain('Agent images');
    const failed = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          agentImagesReply: {
            exitCode: 1,
            stdout: '',
            stderr: 'error during connect: tcp://dev:pw-0009@host\n',
          },
        }),
      ),
    );
    expect(failed.code).toBe(0);
    expect(failed.lines.slice(4, 6)).toEqual([
      "warn  Agent images: couldn't check",
      '      Run agentpicks doctor again; if it still fails, run docker version or restart Docker.',
    ]);
    expect(failed.lines.join('\n')).not.toContain('pw-0009');
  });

  it("warns when the image can't be checked, rather than calling it missing", async () => {
    const failed = await doctor(
      READY,
      doctorHost(
        fakeDocker({
          imageReply: {
            exitCode: 1,
            stdout: '',
            stderr: 'Error response from daemon: i/o timeout\n',
          },
        }),
      ),
    );
    expect(failed.code).toBe(0);
    expect(failed.lines.slice(3, 5)).toEqual([
      `warn  Sandbox image ${TAG}: couldn't check`,
      '      Run agentpicks doctor again; if it still fails, run docker version or restart Docker.',
    ]);
    const hung = await doctor(
      READY,
      doctorHost(
        fakeDocker({ imageReply: { exitCode: -1, stdout: '', stderr: '' } }),
      ),
    );
    expect(hung.lines[3]).toBe(`warn  Sandbox image ${TAG}: couldn't check`);
  });

  it('probes every agent version at once, and warns on one whose version cannot be read', async () => {
    const started: string[] = [];
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const host = doctorHost();
    host.agentVersion = async (path) => {
      started.push(path);
      if (started.length === 2) release();
      await gate;
      return path.endsWith('/claude') ? '2.1.322 (Claude Code)' : null;
    };
    const { code, lines } = await doctor(
      { ...READY, commands: { ...READY.commands, codex: '' } },
      host,
    );
    expect(started).toEqual(['/usr/local/bin/claude', '/usr/local/bin/codex']);
    expect(code).toBe(0);
    expect(lines.slice(4, 7)).toEqual([
      'ok    Claude Code 2.1.322 at /usr/local/bin/claude: ready to run',
      "warn  Codex at /usr/local/bin/codex: version couldn't be read",
      "      /usr/local/bin/codex --version printed no version within doctor's 3 s limit. Run it yourself to see why: agentpicks run can't use an agent whose version it can't read.",
    ]);
  });

  it('fails when the only agent on PATH has no readable version', async () => {
    const host = doctorHost();
    host.agentVersion = async () => null;
    const { code, lines } = await doctor(READY, host);
    expect(code).toBe(1);
    expect(lines[4]).toBe(
      "fail  Claude Code at /usr/local/bin/claude: version couldn't be read",
    );
  });

  it("names the provider/model form when an agent's model has no provider, without the model's value", async () => {
    const { lines } = await doctor({
      ...READY,
      commands: { ...READY.commands, opencode: '2.4.4' },
      files: {
        [`${FAKE_HOME}/.config/opencode/opencode.json`]:
          '{"model":"anthropic/"}',
      },
    });
    expect(lines.slice(5, 7)).toEqual([
      'warn  OpenCode 2.4.4 at /usr/local/bin/opencode: not ready to run',
      `      OpenCode's model, from ${FAKE_HOME}/.config/opencode/opencode.json, isn't one agentpicks can run: it takes <provider>/<model>, with provider anthropic or openai. Set "model": "anthropic/claude-sonnet-5-5" in ${FAKE_HOME}/.config/opencode/opencode.json, or pass --model anthropic/claude-sonnet-5-5 for one run.`,
    ]);
    // run itself still names the value it refuses.
    expect(() =>
      planAgent({
        kind: 'opencode',
        name: 'OpenCode',
        path: '/usr/local/bin/opencode',
        version: '2.4.4',
        sandboxVersion: '2.4.4',
        model: 'anthropic/',
        modelSource: '--model',
      }),
    ).toThrow(
      "OpenCode takes its model as <provider>/<model>, and anthropic/ (from --model) isn't in that form. Choose one with --model, such as --model anthropic/claude-sonnet-5-5.",
    );
  });

  it.each([
    [
      'a password with spaces',
      'ftp://alice-user:pass word with spaces@gateway.internal:8317',
    ],
    ['a user and password', 'https://alice-user:s3cret-pass@localhost:8443'],
  ])(
    "prints no part of a refused model endpoint's address (%s), as text or JSON",
    async (_, url) => {
      for (const argv of [[], ['--json']]) {
        const { lines } = await doctor(
          {
            ...READY,
            commands: { ...READY.commands, codex: 'codex-cli 0.173.0' },
            env: {
              ...READY.env,
              ANTHROPIC_BASE_URL: url,
              OPENAI_API_KEY: 'sk-openai-secret-0013',
            },
          },
          doctorHost(),
          argv,
        );
        const output = lines.join('\n');
        for (const fragment of [
          'alice',
          'pass word',
          'spaces',
          's3cret',
          'gateway.internal',
          'localhost',
          'sk-openai-secret-0013',
        ])
          expect(output).not.toContain(fragment);
        const fix =
          "ANTHROPIC_BASE_URL is set to an address agentpicks can't use. Unset it, or point it at a plain https URL the sandbox can reach.";
        if (argv.length)
          expect(JSON.parse(output).checks[4]).toMatchObject({
            status: 'warn',
            fix,
          });
        else expect(lines[5]).toBe(`      ${fix}`);
      }
    },
  );

  it('warns on a saved sign-in without agent_picks.run, which run refuses to upload with', async () => {
    const { code, lines } = await doctor({
      commands: READY.commands,
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
        DEVTUNE_API_BASE_URL: TARGET.baseUrl,
      },
      files: {
        [SAVED_LOGIN]: JSON.stringify({
          ...savedSession(FAKE_NOW + HOUR),
          scopes: ['visibility.read'],
        }),
      },
    });
    expect(code).toBe(0);
    expect(checkLines(lines).slice(-2)).toEqual([
      `warn  DevTune: signed in, project ${TARGET.projectId}, without the agent_picks.run scope uploads need`,
      '      Run agentpicks login again once your role on the project allows Agent Picks runs, or run with --no-upload.',
    ]);
  });

  it('never prints the values of DevTune settings it refuses, or an address Docker names', async () => {
    const password = 'hunter2-secret-0007';
    const machines: Parameters<typeof fakeHost>[0][] = [
      {
        ...READY,
        env: {
          ...READY.env,
          DEVTUNE_API_BASE_URL: `https://dev:${password}@devtune.test/api/v2`,
        },
      },
      // The key and project id swapped, as a copy-paste slip would.
      {
        ...READY,
        env: {
          ...READY.env,
          DEVTUNE_API_KEY: TARGET.projectId,
          DEVTUNE_PROJECT_ID: `dtk_live_${password.replace(/-/g, '')}`,
        },
      },
    ];
    // A space in the password, which Docker quotes back whole in its own errors.
    const dockerPassword = 'pass word-secret-0008';
    const down = fakeDocker({
      versionReply: {
        exitCode: 1,
        stdout: '',
        stderr: `unable to parse docker host \`tcp://dev:${dockerPassword}@203.0.113.9:2376\`\n`,
      },
    });
    const half = fakeDocker({
      imageReply: {
        exitCode: 1,
        stdout: '',
        stderr: `error during connect: tcp://dev:${dockerPassword}@203.0.113.9:2376: i/o timeout\n`,
      },
    });
    for (const machine of machines)
      for (const argv of [[], ['--json']]) {
        const { code, lines, errors } = await doctor(
          machine,
          doctorHost(down),
          argv,
        );
        expect(code).toBe(1);
        const output = [...lines, ...errors].join('\n');
        expect(output).not.toContain(password);
        expect(output).not.toContain(password.replace(/-/g, ''));
        expect(output).not.toContain('pass word');
        const imageOutput = await doctor(machine, doctorHost(half), argv);
        expect(
          [...imageOutput.lines, ...imageOutput.errors].join('\n'),
        ).not.toContain('pass word');
        expect(output).toContain(
          argv.length
            ? '"check": "devtune"'
            : "fail  DevTune: the sign-in can't be used",
        );
      }
    const text = await doctor(machines[0], doctorHost(down));
    expect(text.lines.slice(1, 2)).toEqual(["fail  Docker isn't reachable"]);
    expect(text.lines.slice(-1)).toEqual([
      '      DEVTUNE_API_BASE_URL must be an HTTPS address ending in /api/v2, with no user or password in it (HTTP only on this machine). Correct it, or unset it to use devtune.ai.',
    ]);
  });

  const { baseUrl: _, ...withoutBaseUrl } = savedSession(FAKE_NOW + HOUR);
  it.each([
    ['without its address', withoutBaseUrl],
    [
      'with a malformed token endpoint',
      { ...savedSession(FAKE_NOW + HOUR), tokenEndpoint: 'not a url' },
    ],
  ])(
    'calls a saved sign-in %s unreadable, not an address mismatch',
    async (_name, saved) => {
      const { code, lines } = await doctor({
        commands: READY.commands,
        env: {
          ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
          DEVTUNE_API_BASE_URL: TARGET.baseUrl,
        },
        files: { [SAVED_LOGIN]: JSON.stringify(saved) },
      });
      expect(code).toBe(1);
      expect(lines.slice(-2)).toEqual([
        "fail  DevTune: the sign-in can't be used",
        `      The saved sign-in in ${SAVED_LOGIN} can't be read. Run agentpicks login.`,
      ]);
    },
  );

  it('prints no DevTune setting or saved-login value on any sign-in refusal, as text or JSON', async () => {
    const values = {
      DEVTUNE_API_KEY: 'dtk_live_SyntheticKey0010',
      DEVTUNE_PROJECT_ID: '99999999-8888-4777-8666-555555555555',
      DEVTUNE_API_BASE_URL: 'https://synthetic-base.test/api/v2',
    };
    const session = JSON.stringify(savedSession(FAKE_NOW + HOUR));
    const cases: [Parameters<typeof fakeHost>[0], string][] = [
      [
        {
          env: { DEVTUNE_API_BASE_URL: values.DEVTUNE_API_BASE_URL },
          files: { [SAVED_LOGIN]: session },
        },
        'The saved sign-in is for a different DevTune address than DEVTUNE_API_BASE_URL. Run agentpicks login again, or unset DEVTUNE_API_BASE_URL.',
      ],
      [
        {
          env: {
            DEVTUNE_API_BASE_URL: TARGET.baseUrl,
            DEVTUNE_PROJECT_ID: values.DEVTUNE_PROJECT_ID,
          },
          files: { [SAVED_LOGIN]: session },
        },
        'DEVTUNE_PROJECT_ID names a different project than the saved sign-in. Run agentpicks login and choose that project, or unset DEVTUNE_PROJECT_ID.',
      ],
      [
        {
          env: {
            DEVTUNE_API_KEY: 'not a key SyntheticKey0011',
            DEVTUNE_PROJECT_ID: values.DEVTUNE_PROJECT_ID,
          },
        },
        "DEVTUNE_API_KEY isn't a DevTune project API key: it starts with dtk_live_ followed by letters and digits. Copy it again from API Keys in DevTune.",
      ],
      [
        {
          env: { DEVTUNE_API_BASE_URL: values.DEVTUNE_API_BASE_URL },
          files: { [SAVED_LOGIN]: '{not json SyntheticFile0012' },
        },
        `The saved sign-in in ${SAVED_LOGIN} can't be read. Run agentpicks login.`,
      ],
    ];
    for (const [machine, fix] of cases)
      for (const argv of [[], ['--json']]) {
        const { code, lines } = await doctor(
          {
            ...machine,
            commands: READY.commands,
            env: {
              ...machine!.env,
              ANTHROPIC_API_KEY: 'sk-ant-env-secret-0001',
            },
          },
          doctorHost(),
          argv,
        );
        expect(code).toBe(1);
        const output = lines.join('\n');
        for (const value of [
          ...Object.values(values),
          'synthetic-base',
          'SyntheticKey',
          'SyntheticFile',
          'devtune.test',
          TARGET.projectId,
          'sk-ant-env-secret-0001',
        ])
          expect(output).not.toContain(value);
        if (argv.length) expect(JSON.parse(output).checks.at(-1).fix).toBe(fix);
        else expect(lines.at(-1)).toBe(`      ${fix}`);
      }
  });

  it('is routed by main, and refuses an argument it does not take', async () => {
    const { ctx, errors } = context(READY);
    expect(await main(['doctor', '--verbose'], ctx)).toBe(1);
    expect(errors).toEqual([
      'agentpicks doctor has no --verbose option: it takes --json only.',
    ]);
  });
});
