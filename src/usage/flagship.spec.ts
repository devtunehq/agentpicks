/**
 * ABOUTME: The flagship warning `agentpicks run` prints before Docker starts: at 3 or more runs with a flagship model
 * the agent's own config chose, and never at fewer runs, with `--model`, or with another model.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { chooseAgent } from '../cli/discover';
import { FAKE_HOME, fakeHost } from '../cli/fake-host';
import { main, type CliContext } from '../cli/main';
import { flagshipWarning, isFlagship } from './flagship';

const SETTINGS = `${FAKE_HOME}/.claude/settings.json`;
const CODEX_CONFIG = `${FAKE_HOME}/.codex/config.toml`;

function host(files: Record<string, string>) {
  return fakeHost({
    commands: { claude: '2.1.335 (Claude Code)', codex: 'codex-cli 0.174.0' },
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-test-secret-value',
      OPENAI_API_KEY: 'test-openai-value',
    },
    files,
  });
}

describe('isFlagship', () => {
  it('knows Opus, Fable, and GPT-6 Astra and Sol across point releases, by id, dated id, provider and Claude Code alias', () => {
    for (const model of [
      'opus',
      'opus[1m]',
      'fable',
      'claude-opus-5-5',
      'claude-opus-5-5[1m]',
      'claude-fable-5-1',
      'anthropic/claude-opus-5-5',
      'gpt-6-astra',
      'gpt-6-astra-2026-11-01',
      'gpt-6.1-astra',
      'gpt-6.2-astra',
      'gpt-6.1-sol',
      'gpt-6.2-sol',
      'gpt-6.2-sol-2026-11-20',
      'openai/gpt-6.1-sol',
    ])
      expect(isFlagship(model), model).toBe(true);
    for (const model of [
      'sonnet',
      'claude-sonnet-5-5',
      'claude-haiku-5-5',
      'gpt-6-luna',
      'gpt-6.2-luna',
      'default',
      'opusplan',
      'gpt-6.1-solar',
    ])
      expect(isFlagship(model), model).toBe(false);
  });
});

describe('flagshipWarning', () => {
  const claude = (model: string, flag?: string) =>
    chooseAgent(host({ [SETTINGS]: JSON.stringify({ model }) }), {
      agent: 'claude-code',
      ...(flag ? { model: flag } : {}),
    });

  it('warns at 3 runs with a flagship model from local config, naming where it came from and another model', () => {
    expect(flagshipWarning(claude('opus[1m]'), 3)).toBe(
      `opus[1m] (from ${SETTINGS}) is a flagship model, and this test makes 3 runs with it. To use another, pass --model, such as --model sonnet.`,
    );
    const codex = chooseAgent(
      host({ [CODEX_CONFIG]: 'model = "gpt-6.1-sol"\n' }),
      { agent: 'codex' },
    );
    expect(flagshipWarning(codex, 10)).toBe(
      `gpt-6.1-sol (from ${CODEX_CONFIG}) is a flagship model, and this test makes 10 runs with it. To use another, pass --model, such as --model gpt-6-luna.`,
    );
  });

  it('names --agent beside --model when the test runs several agents, since --model then needs it', () => {
    expect(flagshipWarning(claude('opus[1m]'), 3, { several: true })).toBe(
      `opus[1m] (from ${SETTINGS}) is a flagship model, and this test makes 3 runs with it. To use another, pass --agent and --model, such as --agent claude-code --model sonnet.`,
    );
  });

  it('stays quiet at 2 runs, with --model, and with a model that is not a flagship', () => {
    expect(flagshipWarning(claude('opus[1m]'), 2)).toBeNull();
    expect(flagshipWarning(claude('sonnet', 'opus'), 10)).toBeNull();
    expect(flagshipWarning(claude('sonnet'), 10)).toBeNull();
    expect(
      flagshipWarning(chooseAgent(host({}), { agent: 'claude-code' }), 10),
    ).toBeNull();
  });
});

describe('agentpicks run', () => {
  let cwd: string;
  beforeEach(() => {
    cwd = mkdtempSync(join(tmpdir(), 'agentpicks-flagship-'));
  });
  afterEach(() => rmSync(cwd, { recursive: true, force: true }));

  /** What `run` prints until Docker is first asked to do anything, which this Docker refuses. */
  async function before(argv: string[]) {
    const events: string[] = [];
    const refuse = async (args: string[]) => {
      events.push(`docker ${args[0]}`);
      throw new Error('stop');
    };
    const ctx: CliContext = {
      io: host({
        [SETTINGS]: JSON.stringify({ model: 'opus[1m]' }),
        [CODEX_CONFIG]: 'model = "gpt-6.2-astra"\n',
      }),
      cwd,
      dockerfileDir: '/pkg/docker',
      stdinIsTerminal: false,
      out: (line) => events.push(line),
      err: (line) => events.push(`error: ${line}`),
      docker: {
        version: async () => '29.9.2',
        platform: async () => 'linux/amd64',
        run: refuse,
        build: refuse,
        provider: () => {
          throw new Error('stop');
        },
      },
    };
    await main(['run', ...argv, '--no-upload'], ctx).catch(() => 1);
    const docker = events.findIndex((event) => event.startsWith('docker '));
    expect(docker, events.join('\n')).toBeGreaterThan(0);
    return events.slice(0, docker);
  }

  const WARNING = `opus[1m] (from ${SETTINGS}) is a flagship model, and this test makes 3 runs with it. To use another, pass --model, such as --model sonnet.`;

  const CLAUDE = [
    '--category',
    'error-tracking',
    '--stack',
    'nextjs',
    '--agent',
    'claude-code',
  ];

  it('prints the warning under the agent before Docker starts, and none at 2 runs or with --model', async () => {
    const printed = await before([...CLAUDE, '--runs', '3']);
    expect(printed).toContain(WARNING);
    expect(printed.indexOf(WARNING)).toBe(
      printed.findIndex((line) => line.startsWith('Agent: ')) + 1,
    );
    expect((await before([...CLAUDE, '--runs', '2'])).join('\n')).not.toContain(
      'flagship',
    );
    expect(
      (await before([...CLAUDE, '--runs', '3', '--model', 'opus'])).join('\n'),
    ).not.toContain('flagship');
  });

  it('names each agent in the example when a setup runs several', async () => {
    mkdirSync(join(cwd, '.git'));
    writeFileSync(join(cwd, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    mkdirSync(join(cwd, 'agentpicks'));
    writeFileSync(
      join(cwd, 'agentpicks', 'both.yaml'),
      'from: error-tracking\nstacks: [nextjs]\nagents: [claude-code, codex]\n',
    );
    const printed = await before(['both', '--runs', '3']);
    expect(printed).toContain(
      `opus[1m] (from ${SETTINGS}) is a flagship model, and this test makes 3 runs with it. To use another, pass --agent and --model, such as --agent claude-code --model sonnet.`,
    );
    expect(printed).toContain(
      `gpt-6.2-astra (from ${CODEX_CONFIG}) is a flagship model, and this test makes 3 runs with it. To use another, pass --agent and --model, such as --agent codex --model gpt-6-luna.`,
    );
  });
});
