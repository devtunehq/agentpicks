/**
 * ABOUTME: Covers a self-run of the Antigravity CLI: the customer's GEMINI_API_KEY, and their GOOGLE_GEMINI_BASE_URL
 * when set, reach the agent and nothing else does; and run-antigravity.sh, run under bash with a stub `agy`, launches
 * it headless on a Gemini API key with the chosen model, or the CLI's default, and its updater off; and a zero exit
 * fails when the CLI's turn did not succeed.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { planAgent } from '../cli/agent-plan';
import { resolveCredentials } from '../cli/credentials';
import { chooseAgent } from '../cli/discover';
import { AgentEndpointError, MissingCredentialsError } from '../cli/errors';
import { fakeHost } from '../cli/fake-host';
import { RUN_ANTIGRAVITY_SH } from './antigravity';
import { agentInvocation, judgeAgentExit } from './sandbox-run';

const KEY = 'AIza-customer-key-0000';

function plan(env: Record<string, string>, model?: string) {
  const io = fakeHost({ commands: { agy: '1.5.21\n' }, env });
  return { io, plan: planAgent(chooseAgent(io, { model })) };
}

describe('Antigravity CLI self-run credentials', () => {
  it("passes the customer's GEMINI_API_KEY alone, for the run only", () => {
    const { io, plan: p } = plan({ GEMINI_API_KEY: KEY, HOME: '/home/me' });
    expect(resolveCredentials(p, io)).toEqual({
      env: { GEMINI_API_KEY: KEY },
      files: [],
      endpoints: [],
      secrets: [KEY],
      summary: [
        'Passes GEMINI_API_KEY from your environment to Antigravity CLI, for each run only.',
      ],
    });
  });

  it('passes GOOGLE_GEMINI_BASE_URL with it, as an endpoint the sandbox checks', () => {
    const url = 'https://gemini.example.internal';
    const { io, plan: p } = plan({
      GEMINI_API_KEY: KEY,
      GOOGLE_GEMINI_BASE_URL: url,
    });
    const credentials = resolveCredentials(p, io);
    expect(credentials.env).toEqual({
      GEMINI_API_KEY: KEY,
      GOOGLE_GEMINI_BASE_URL: url,
    });
    expect(credentials.endpoints).toEqual([
      { name: 'GOOGLE_GEMINI_BASE_URL', url, source: 'your environment' },
    ]);
    expect(credentials.secrets).toEqual([KEY]);
  });

  it('refuses a run without GEMINI_API_KEY, and a base URL that is the sandbox itself', () => {
    const { io, plan: p } = plan({});
    expect(() => resolveCredentials(p, io)).toThrow(MissingCredentialsError);
    const local = plan({
      GEMINI_API_KEY: KEY,
      GOOGLE_GEMINI_BASE_URL: 'http://localhost:8080',
    });
    expect(() => resolveCredentials(local.plan, local.io)).toThrow(
      AgentEndpointError,
    );
  });

  it('runs the model --model names, or the default, through run-agent.sh as agy', () => {
    expect(plan({}).plan.modelArg).toBe('default');
    const named = plan({}, 'gemini-4-carbon').plan;
    expect(named).toMatchObject({
      model: 'gemini-4-carbon',
      provider: null,
      modelArg: 'gemini-4-carbon',
    });
    const invocation = agentInvocation(
      { agent: 'antigravity', model: named.model },
      { GEMINI_API_KEY: KEY },
      named.modelArg,
    );
    expect(invocation.command).toMatch(
      /run-agent\.sh agy 'gemini-4-carbon' \S+\/prompt\.txt \d+$/,
    );
    expect(invocation.env.GEMINI_API_KEY).toBe(KEY);
  });
});

describe('run-antigravity.sh', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'run-antigravity-'));
    writeFileSync(join(dir, 'run.sh'), RUN_ANTIGRAVITY_SH);
    writeFileSync(join(dir, 'prompt.txt'), 'Add a feature flag.');
    // The stub logs one argument per line, then the environment the CLI would read.
    writeFileSync(
      join(dir, 'agy'),
      `#!/usr/bin/env bash
printf '%s\\n' "$@" > "${dir}/argv"
printf 'GEMINI_API_KEY=%s\\nGOOGLE_GEMINI_BASE_URL=%s\\nAGY_CLI_DISABLE_AUTO_UPDATE=%s\\n' "$GEMINI_API_KEY" "\${GOOGLE_GEMINI_BASE_URL-unset}" "$AGY_CLI_DISABLE_AUTO_UPDATE" > "${dir}/env"
`,
    );
    chmodSync(join(dir, 'agy'), 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (model: string, env: Record<string, string>) =>
    spawnSync(
      'bash',
      ['--norc', join(dir, 'run.sh'), model, join(dir, 'prompt.txt')],
      { env: { PATH: `${dir}:/usr/bin:/bin`, ...env }, encoding: 'utf8' },
    );

  it('launches agy headless on a Gemini API key with the chosen model and its updater off', () => {
    const r = run('gemini-4-neon', { GEMINI_API_KEY: KEY });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, 'argv'), 'utf8').split('\n')).toEqual([
      '-p',
      'Add a feature flag.',
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
      '--settings',
      '{"modelProvider":"gemini"}',
      '--model',
      'gemini-4-neon',
      '',
    ]);
    expect(readFileSync(join(dir, 'env'), 'utf8')).toBe(
      `GEMINI_API_KEY=${KEY}\nGOOGLE_GEMINI_BASE_URL=unset\nAGY_CLI_DISABLE_AUTO_UPDATE=1\n`,
    );
  });

  it("leaves the CLI on its own default model for default, and keeps the customer's base URL", () => {
    const r = run('default', {
      GEMINI_API_KEY: KEY,
      GOOGLE_GEMINI_BASE_URL: 'https://gemini.example.internal',
    });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, 'argv'), 'utf8')).not.toContain('--model');
    expect(readFileSync(join(dir, 'env'), 'utf8')).toContain(
      'GOOGLE_GEMINI_BASE_URL=https://gemini.example.internal\n',
    );
  });

  it('refuses to start without GEMINI_API_KEY, so the CLI never falls back to a Google sign-in', () => {
    const r = run('gemini-4-neon', {});
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('GEMINI_API_KEY');
  });
});

describe('Antigravity CLI self-run judgement', () => {
  const meta = '{"exitCode":0,"wallSec":1}';
  const result = (value: Record<string, unknown>) =>
    `${JSON.stringify({ event: 'init' })}\n${JSON.stringify({ event: 'result', result: value })}\n`;

  it('fails a zero exit whose turn did not succeed or never settled', () => {
    expect(
      judgeAgentExit('antigravity', {
        'meta.json': meta,
        'transcript.jsonl': result({
          status: 'ERROR',
          error: 'API key not valid',
        }),
      }),
    ).toBe('Antigravity CLI stopped: ERROR: API key not valid');
    expect(
      judgeAgentExit('antigravity', {
        'meta.json': meta,
        'transcript.jsonl': `${JSON.stringify({ event: 'init' })}\n{"event":"res`,
      }),
    ).toBe('Antigravity CLI transcript did not settle');
  });

  it('passes a zero exit whose turn succeeded', () => {
    expect(
      judgeAgentExit('antigravity', {
        'meta.json': meta,
        'transcript.jsonl': result({ status: 'SUCCESS' }),
      }),
    ).toBeNull();
  });
});
