/** ABOUTME: Covers agent discovery: versions and configured models per agent, the choice rules and the refusals. */
import { describe, expect, it } from 'vitest';

import { chooseAgent, discoverAgents } from './discover';
import { AgentSelectionError, UnsupportedAgentError } from './errors';
import { FAKE_HOME, fakeHost } from './fake-host';

const ALL = {
  claude: '2.1.322 (Claude Code)\n',
  codex: 'codex-cli 0.167.1\n',
  opencode: 'opencode v2.2.7\n',
  pi: '1.5.2\n',
};

describe('discoverAgents', () => {
  it('finds each supported agent with its version and configured model', () => {
    const io = fakeHost({
      commands: { ...ALL, 'cursor-agent': '2026.11.01\n' },
      files: {
        [`${FAKE_HOME}/.claude/settings.json`]: JSON.stringify({
          model: 'opus[1m]',
        }),
        [`${FAKE_HOME}/.codex/config.toml`]:
          'model = "gpt-6.1-sol"\n[profiles.fast]\nmodel = "other"\n',
        [`${FAKE_HOME}/.config/opencode/opencode.json`]: JSON.stringify({
          model: 'anthropic/claude-sonnet-5',
        }),
        [`${FAKE_HOME}/.pi/agent/settings.json`]: JSON.stringify({
          defaultProvider: 'openai',
          defaultModel: 'gpt-6-luna',
        }),
      },
    });
    const { agents, refused } = discoverAgents(io);
    expect(
      agents.map(({ kind, version, model }) => [kind, version, model]),
    ).toEqual([
      ['claude_code', '2.1.322', 'opus[1m]'],
      ['codex', '0.167.1', 'gpt-6.1-sol'],
      ['opencode', '2.2.7', 'anthropic/claude-sonnet-5'],
      ['pi', '1.5.2', 'openai/gpt-6-luna'],
    ]);
    expect(refused.map((r) => r.name)).toEqual(['Cursor']);
  });

  it("falls back to the agent's default model, and prefers ANTHROPIC_MODEL for Claude Code", () => {
    const io = fakeHost({
      commands: { claude: ALL.claude, codex: ALL.codex },
      env: { ANTHROPIC_MODEL: 'claude-sonnet-5' },
      files: {
        [`${FAKE_HOME}/.claude/settings.json`]: JSON.stringify({
          model: 'opus',
        }),
      },
    });
    expect(
      discoverAgents(io).agents.map((a) => [a.model, a.modelSource]),
    ).toEqual([
      ['claude-sonnet-5', 'ANTHROPIC_MODEL'],
      ['default', "the agent's default"],
    ]);
  });

  it("reads OpenCode's config as JSONC, with comments and trailing commas", () => {
    const config = `{
  // The model every session starts with.
  "model": "anthropic/claude-sonnet-5", /* pinned */
  "autoupdate": false,
}`;
    for (const name of ['opencode.jsonc', 'opencode.json']) {
      const io = fakeHost({
        commands: { opencode: ALL.opencode },
        files: { [`${FAKE_HOME}/.config/opencode/${name}`]: config },
      });
      expect(discoverAgents(io).agents[0]).toMatchObject({
        model: 'anthropic/claude-sonnet-5',
        modelSource: `${FAKE_HOME}/.config/opencode/${name}`,
      });
    }
  });

  it('ignores a malformed config rather than reading part of it', () => {
    const io = fakeHost({
      commands: { opencode: ALL.opencode },
      files: {
        [`${FAKE_HOME}/.config/opencode/opencode.json`]:
          '{ "model": "anthropic/claude-sonnet-5" "share": }',
      },
    });
    expect(discoverAgents(io).agents[0]!.model).toBe('default');
  });
});

describe('chooseAgent', () => {
  it('uses the one supported agent installed, and --model over its config', () => {
    const io = fakeHost({ commands: { claude: ALL.claude } });
    expect(chooseAgent(io, {})).toMatchObject({
      kind: 'claude_code',
      version: '2.1.322',
      model: 'default',
    });
    expect(chooseAgent(io, { model: 'sonnet' })).toMatchObject({
      model: 'sonnet',
      modelSource: '--model',
    });
  });

  it('refuses to pick between several installed agents, naming them', () => {
    const io = fakeHost({ commands: ALL });
    expect(() => chooseAgent(io, {})).toThrow(AgentSelectionError);
    expect(() => chooseAgent(io, {})).toThrow(
      'Several coding agents are installed: Claude Code 2.1.322, Codex 0.167.1, OpenCode 2.2.7, Pi 1.5.2. Choose one with --agent (claude-code, codex, opencode, pi).',
    );
    expect(chooseAgent(io, { agent: 'codex' }).kind).toBe('codex');
    expect(chooseAgent(io, { agent: 'Claude' }).kind).toBe('claude_code');
  });

  it('refuses Cursor by name, and any agent it does not know', () => {
    const io = fakeHost({ commands: { 'cursor-agent': '1.0.0' } });
    expect(() => chooseAgent(io, { agent: 'cursor' })).toThrow(
      new UnsupportedAgentError(
        "Cursor can't be run: agentpicks has no capture for Cursor runs yet. Choose one of: claude-code, codex, opencode, pi, antigravity, muse-code.",
      ),
    );
    expect(() => chooseAgent(io, { agent: 'aider' })).toThrow(
      UnsupportedAgentError,
    );
  });
});
