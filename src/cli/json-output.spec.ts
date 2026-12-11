/**
 * ABOUTME: Every command's `--json` (and `schema`) over a repository, bundles and a DevTune project that each name
 * agents: the output parses as JSON and names each agent by its `--agent` name (`claude-code`), never by the
 * underscored kind a bundle or DevTune records (`claude_code`, `muse_code`); and `results` and `inspect` give each
 * run its `usage`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { AGENT_KINDS, type AgentKind } from '../run/agent-kind';
import { DockerRequiredError } from '../sandbox/docker';
import { writeBundle } from './bundle';
import { doctorCommand } from './doctor';
import {
  keyConnectionReply,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
} from './fake-devtune';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';

/** The agent kinds a bundle or DevTune records that aren't the `--agent` name: `claude_code`, `muse_code`. */
const UNDERSCORED = AGENT_KINDS.filter((kind) => kind.includes('_'));

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-json-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
  writeFileSync(
    join(repo, 'agentpicks', 'agents.yaml'),
    'from: error-tracking\nstacks: [nextjs]\nagents: [claude-code, muse-code]\n',
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

function context(env: Record<string, string> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.322 (Claude Code)' },
      env: { ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000', ...env },
    }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
  };
  return { ctx, lines, errors };
}

async function bundle(
  runId: string,
  kind: AgentKind,
  prompt = 'Add error tracking',
) {
  await writeBundle({
    outDir: join(repo, 'agentpicks-runs'),
    manifest: {
      runId,
      runner: { name: '@devtune/agentpicks', version: '0.8.0' },
      agent: { kind, version: '1.0.0', model: 'default' },
      host: { os: 'linux', arch: 'x64' },
      sandbox: {
        provider: 'docker',
        imageDigest: `sha256:${'c'.repeat(64)}`,
        egressIp: null,
      },
      stack: { slug: 'nextjs', starter: 'nextjs', lockDigest: 'a'.repeat(64) },
      request: {
        category: 'error-tracking',
        intent: 'add',
        prompt,
      },
      startedAt: '2026-12-01T12:00:00Z',
      finishedAt: '2026-12-01T12:01:00Z',
    },
    earlyStop: CATEGORY_EARLY_STOP['error-tracking']!,
    artifacts: {
      'meta.json': '{"exitCode":0}',
      'transcript.jsonl': '{"type":"result"}\n',
    },
    counts: new Map(),
  });
}

/** A DevTune project holding one setup that tests Claude Code and Muse Code, as DevTune names them; it answers two reads. */
function devtune() {
  const setup = {
    id: '1a000000-0000-4000-8000-0000000000c1',
    category_slug: 'ci-copy',
    name: 'CI/CD',
    kind: 'copy',
    source_category_slug: 'ci',
    snapshot_digest: 'b'.repeat(64),
    requests: Object.fromEntries(
      findCategoryRequests('ci')!.prompts.map((p) => [p.intent, p.text]),
    ),
    tools: [],
    own_tool_key: null,
    competitor_tool_keys: [],
    environments: [
      { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' },
    ],
    agent_models: [
      { agent: 'claude_code', model: 'claude-sonnet-5-5' },
      { agent: 'muse_code', model: 'default' },
    ],
    building_blocks: null,
  };
  stubFetch({ [`GET ${SETUPS}`]: [setupList([setup]), setupList([setup])] });
}

/** Each command's output, which must parse, and name no agent by an underscored kind. */
function expectSlugs(lines: string[]) {
  const text = lines.join('\n');
  expect(() => JSON.parse(text) as unknown).not.toThrow();
  for (const kind of UNDERSCORED) expect(text).not.toContain(kind);
}

const RUN = '10000000-0000-4000-8000-000000000000';

describe('--json signed out', () => {
  it('prints no sign-in hint on standard error from list, whoami, validate, results or inspect', async () => {
    await bundle(RUN, 'claude_code');
    for (const argv of [
      ['list', '--json'],
      ['whoami', '--json'],
      ['validate', '--json'],
      ['results', '--json'],
      ['inspect', '1000', '--json'],
    ]) {
      const { ctx, lines, errors } = context();
      await main(argv, ctx);
      expect(() => JSON.parse(lines.join('\n')) as unknown).not.toThrow();
      expect(errors, argv[0]).toEqual([]);
    }
    // Without --json, list still says how to see DevTune's setups.
    const list = context();
    expect(await main(['list'], list.ctx)).toBe(0);
    expect(list.errors).toEqual([
      'To list your DevTune setups here too, run agentpicks login, or set DEVTUNE_API_KEY to a project API key.',
    ]);
  });
});

describe('--json agent names', () => {
  it('names agents by their --agent names in results, inspect, list, validate, whoami, catalogue and schema', async () => {
    await bundle(RUN, 'claude_code');
    await bundle('20000000-0000-4000-8000-000000000000', 'muse_code');
    devtune();
    const signedIn = {
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
      DEVTUNE_PROJECT_ID: TARGET.projectId,
    };
    const commands: [string[], Record<string, string>][] = [
      [['results', '--json'], {}],
      [['inspect', '1000', '--json'], {}],
      [['list', '--json'], signedIn],
      [['validate', '--json'], {}],
      [['whoami', '--json'], signedIn],
      [['catalogue', '--json'], {}],
      [['catalogue', 'error-tracking', '--json'], {}],
      [['schema'], {}],
    ];
    for (const [argv, env] of commands) {
      const { ctx, lines } = context(env);
      await main(argv, ctx);
      expectSlugs(lines);
    }
    const results = context();
    await main(['results', '--json'], results.ctx);
    expect(
      (JSON.parse(results.lines.join('\n')) as { agent: string }[]).map(
        (row) => row.agent,
      ),
    ).toEqual(['claude-code', 'muse-code']);
    const list = context(signedIn);
    await main(['list', '--json'], list.ctx);
    expect(
      (
        JSON.parse(list.lines.join('\n')) as {
          setups: { agents: string[] | null }[];
        }
      ).setups.map((setup) => setup.agents),
    ).toEqual([
      ['claude-code', 'muse-code'],
      ['claude-code', 'muse-code'],
    ]);
  });

  it('gives each results and inspect run its usage, Unmeasured with why where the bundle has no whole-run usage', async () => {
    await bundle(RUN, 'claude_code');
    await bundle('20000000-0000-4000-8000-000000000000', 'muse_code');
    const unmeasured = (reason: string) => ({
      freshInput: null,
      cacheRead: null,
      cacheWrite: null,
      output: null,
      totalInput: null,
      source: null,
      unmeasured: reason,
      beforeEarlyStop: null,
    });
    const results = context();
    await main(['results', '--json'], results.ctx);
    expect(
      (JSON.parse(results.lines.join('\n')) as { usage: unknown }[]).map(
        (row) => row.usage,
      ),
    ).toEqual([
      unmeasured("Claude Code's result event holds no usage per model"),
      unmeasured('the bundle has no llm-usage.jsonl'),
    ]);
    const inspect = context();
    await main(['inspect', '1000', '--json'], inspect.ctx);
    expect(
      (JSON.parse(inspect.lines.join('\n')) as { usage: unknown }).usage,
    ).toEqual({
      ...unmeasured("Claude Code's result event holds no usage per model"),
      models: [],
      cost: null,
      costUnmeasured:
        "agentpicks counts tokens; your provider's billing shows the cost.",
    });
  });

  it('names agents by their --agent names in doctor, signed out with nothing on standard error', async () => {
    const { ctx, lines, errors } = context();
    await doctorCommand(['--json'], ctx, {
      nodeVersion: '24.11.0',
      hostname: 'devbox',
      freeBytes: () => 120e9,
      docker: async () => {
        throw new DockerRequiredError('no docker command on PATH');
      },
      dockerDeadlineMs: 5000,
      agentVersion: async () => '2.1.322 (Claude Code)',
    });
    expectSlugs(lines);
    expect(lines.join('\n')).toContain('"agent": "claude-code"');
    expect(errors).toEqual([]);
  });
});

/**
 * A zero-width joiner inside an emoji, a right-to-left override and a C1 next-line, which `printable` removes, and a
 * `::` after a line separator, which `inertWorkflowCommands` would split.
 */
const FORMATTED = '👩‍💻 Acme \u202e\u0085\u2028::B';

describe('--json values', () => {
  const signedIn = {
    DEVTUNE_API_KEY: TARGET.apiKey,
    DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    DEVTUNE_PROJECT_ID: TARGET.projectId,
  };

  it.each<Record<string, string>>([{}, { GITHUB_ACTIONS: 'true' }])(
    'keeps format and control characters in whoami, list, validate and inspect (%j)',
    async (env) => {
      expect(FORMATTED).toContain('\u200d');
      stubFetch({
        [`GET ${TARGET.baseUrl}/connection`]: [
          keyConnectionReply(TARGET.projectId, FORMATTED),
        ],
      });
      const whoami = context({ ...signedIn, ...env });
      expect(await main(['whoami', '--json'], whoami.ctx)).toBe(0);
      expect(
        (JSON.parse(whoami.lines.join('\n')) as { project: { name: string } })
          .project.name,
      ).toBe(FORMATTED);

      // YAML's double-quoted escapes, which read back as FORMATTED.
      writeFileSync(
        join(repo, 'agentpicks', 'formatted.yaml'),
        'from: error-tracking\njob: "👩\\u200d💻 Acme \\u202e\\u0085\\u2028::B"\nstacks: [nextjs]\n',
      );
      const list = context(env);
      expect(await main(['list', '--json'], list.ctx)).toBe(0);
      expect(
        (
          JSON.parse(list.lines.join('\n')) as {
            setups: { name: string; job: string | null }[];
          }
        ).setups.find((setup) => setup.name === 'formatted')?.job,
      ).toBe(FORMATTED);

      const validate = context(env);
      expect(await main(['validate', FORMATTED, '--json'], validate.ctx)).toBe(
        1,
      );
      expect(
        (JSON.parse(validate.lines.join('\n')) as { files: { path: string }[] })
          .files[0]!.path,
      ).toBe(FORMATTED);

      await bundle(RUN, 'claude_code', FORMATTED);
      const inspect = context(env);
      expect(await main(['inspect', '1000', '--json'], inspect.ctx)).toBe(0);
      expect(
        (JSON.parse(inspect.lines.join('\n')) as { prompt: string }).prompt,
      ).toBe(FORMATTED);
    },
  );
});
