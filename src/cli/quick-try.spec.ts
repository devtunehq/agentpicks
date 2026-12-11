/**
 * ABOUTME: `agentpicks run --category <template>` with --stack or --agent left out, driven through the CLI against a
 * fake machine: it runs in the template's default stack and with the first agent ready here, in doctor's order, and
 * says which; with no agent ready it refuses as `run --agent` does for the first one installed; flags given run as
 * they always have.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CATEGORY_REQUESTS } from '../catalogue/categories';
import { fakeRunMachine, normalisedRun } from './fake-run-machine';
import { main } from './main';
import { defaultStack } from './quick-try';

const CLAUDE = { claude: '2.1.335 (Claude Code)' };
const BOTH = { ...CLAUDE, codex: 'codex-cli 0.174.0' };
const OPENAI = { OPENAI_API_KEY: 'sk-openai-test-secret-value' };

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'agentpicks-quick-try-'));
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(cwd, { recursive: true, force: true });
});

/** Runs `agentpicks run <argv>` to its end on a fake machine, and resolves to its exit code and output lines. */
async function run(
  argv: string[],
  options: Parameters<typeof fakeRunMachine>[1] = {},
) {
  const m = fakeRunMachine(cwd, options);
  const code = await main(['run', ...argv], m.ctx);
  return { code, lines: normalisedRun(m.events, cwd).split('\n') };
}

/** The lines a run prints before its first container: the agent, the test, and what it chose. */
const header = (lines: string[]) =>
  lines.filter((line) => /^(Agent: |Test: |Runs with )/.test(line));

describe('run --category without --stack or --agent', () => {
  it('runs in express with the first agent ready, and says so', async () => {
    const { code, lines } = await run(['--category', 'error-tracking'], {
      commands: BOTH,
      env: OPENAI,
    });
    expect(code).toBe(0);
    expect(header(lines)).toEqual([
      "Agent: Claude Code 2.1.335 at /usr/local/bin/claude, model default (from the agent's default)",
      'Test: error-tracking (add request) on express, 1 run',
      expect.stringContaining('--stack express and --agent claude-code'),
    ]);
  });

  it('skips an agent not ready for the next one ready, in the order doctor lists them', async () => {
    const { code, lines } = await run(['--category', 'error-tracking'], {
      commands: BOTH,
      env: { ANTHROPIC_API_KEY: '', ...OPENAI },
    });
    expect(code).toBe(0);
    expect(header(lines)).toEqual([
      "Agent: Codex 0.174.0 at /usr/local/bin/codex, model default (from the agent's default)",
      'Test: error-tracking (add request) on express, 1 run',
      expect.stringContaining('--stack express and --agent codex'),
    ]);
  });

  it('keeps the flag given and fills in only the one left out', async () => {
    // --agent codex given: the run uses Codex, though Claude Code is first and ready, and fills in only the stack.
    const stackOnly = await run(
      ['--category', 'error-tracking', '--agent', 'codex'],
      { commands: BOTH, env: OPENAI },
    );
    expect(stackOnly.code).toBe(0);
    const [agent, test, chose] = header(stackOnly.lines);
    expect(agent).toMatch(/^Agent: Codex /);
    expect(test).toMatch(/ on express, /);
    expect(chose).toContain('--stack express');
    expect(chose).not.toContain('--agent');
    // --stack nextjs given: the run stays in nextjs and fills in only the agent.
    const agentOnly = await run(
      ['--category', 'error-tracking', '--stack', 'nextjs'],
      { commands: BOTH, env: OPENAI },
    );
    expect(agentOnly.code).toBe(0);
    const [agent2, test2, chose2] = header(agentOnly.lines);
    expect(agent2).toMatch(/^Agent: Claude Code /);
    expect(test2).toMatch(/ on nextjs, /);
    expect(chose2).toContain('--agent claude-code');
    expect(chose2).not.toContain('--stack');
  });

  it('refuses with no agent ready as --agent does for the first one installed, naming its fix', async () => {
    const env = { ANTHROPIC_API_KEY: '' };
    const defaulted = await run(['--category', 'error-tracking'], {
      commands: BOTH,
      env,
    });
    const named = await run(
      [
        '--category',
        'error-tracking',
        '--stack',
        'express',
        '--agent',
        'claude-code',
      ],
      { commands: BOTH, env },
    );
    expect(defaulted.code).not.toBe(0);
    expect(defaulted.lines).toEqual([
      expect.stringMatching(/^error: Claude Code .*claude/),
    ]);
    expect(defaulted).toEqual(named);
  });

  it('refuses with no agent installed as before, naming the agents to install', async () => {
    const { code, lines } = await run(['--category', 'error-tracking'], {
      commands: {},
    });
    expect(code).not.toBe(0);
    expect(lines).toEqual([
      expect.stringMatching(/^error: No coding agent agentpicks can run/),
    ]);
  });

  it('refuses an unknown template before it looks for an agent', async () => {
    const { lines } = await run(['--category', 'nope'], { commands: {} });
    expect(lines.join('\n')).toMatch(/^error: There is no category nope\./);
  });

  it('leaves the agent to --model as before: several installed are refused', async () => {
    const { code, lines } = await run(
      ['--category', 'error-tracking', '--model', 'gpt-6-luna'],
      { commands: BOTH, env: OPENAI },
    );
    expect(code).not.toBe(0);
    expect(lines.at(-1)).toMatch(/^error: Several coding agents are installed/);
  });
});

describe('run --category with --stack and --agent', () => {
  it('prints no choice line', async () => {
    const { code, lines } = await run(
      ['--category', 'error-tracking', '--stack', 'nextjs', '--agent', 'codex'],
      { commands: BOTH, env: OPENAI },
    );
    expect(code).toBe(0);
    expect(header(lines)).toEqual([
      "Agent: Codex 0.174.0 at /usr/local/bin/codex, model default (from the agent's default)",
      'Test: error-tracking (add request) on nextjs, 1 run',
    ]);
  });
});

describe('defaultStack', () => {
  it('is express for every template in the catalogue, and nothing for a template it lacks', () => {
    for (const { slug } of CATEGORY_REQUESTS)
      expect(defaultStack(slug)).toBe('express');
    expect(defaultStack('nope')).toBeUndefined();
  });
});
