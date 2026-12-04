/**
 * ABOUTME: Covers a self-run of Muse Code: discovery plans the model as given, a self-run uploads the direct launch
 * while a hosted run keeps the proxy launch byte for byte, an aarch64 sandbox installs Meta's aarch64 build, and
 * run-muse.sh, run under bash with a stub `muse`, launches it headless on Meta's own address with the chosen model, or
 * the CLI's default, from a config home of its own; a zero exit fails when the turn did not complete; and the hosted
 * pin keeps the shape hosted tests fingerprint.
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

import { buildSandboxAssets } from '../assets/sandbox-assets';
import { findEnvironment } from '../catalogue/environments';
import { planAgent } from '../cli/agent-plan';
import { resolveCredentials } from '../cli/credentials';
import { chooseAgent } from '../cli/discover';
import { FAKE_HOME, fakeHost } from '../cli/fake-host';
import { redactArtifacts } from './artifact-redaction';
import {
  INSTALL_MUSE_CODE_SH,
  MUSE_CODE_SELF_RUN_AUTH_PATH,
  RUN_MUSE_SELF_RUN_SH,
  RUN_MUSE_SH,
} from './muse-code';
import { MUSE_CODE_AARCH64_LOCK, MUSE_CODE_LOCK } from './muse-code-lock';
import { agentInvocation, judgeAgentExit } from './sandbox-run';

const SIGNALS = { earlyStop: { installPattern: 'x', codePattern: 'x' } };
const nextjs = findEnvironment('nextjs')!;
const asset = (
  name: string,
  options: Parameters<typeof buildSandboxAssets>[3] = {},
) =>
  buildSandboxAssets(nextjs, SIGNALS, 'muse_code', options).find(
    (a) => a.path === `/opt/agent-picks/${name}`,
  )!.content;

describe('Muse Code self-run plan', () => {
  it('runs the model --model names, or the default, through run-agent.sh as muse', () => {
    const io = fakeHost({ commands: { muse: 'Muse Code 1.4.25\n' } });
    expect(planAgent(chooseAgent(io, {})).modelArg).toBe('default');
    const named = planAgent(chooseAgent(io, { model: 'muse-spark-1.3' }));
    expect(named).toMatchObject({
      model: 'muse-spark-1.3',
      provider: null,
      modelArg: 'muse-spark-1.3',
    });
    expect(
      agentInvocation(
        { agent: 'muse_code', model: named.model },
        {},
        named.modelArg,
      ).command,
    ).toMatch(/run-agent\.sh muse 'muse-spark-1\.3' \S+\/prompt\.txt \d+$/);
  });
});

describe('Muse Code self-run redaction', () => {
  it('masks every value of the sign-in in every artifact, the ones not copied included', () => {
    const io = fakeHost({
      commands: { muse: 'Muse Code 1.4.25\n' },
      files: {
        [`${FAKE_HOME}/.config/muse/auth.json`]: JSON.stringify({
          schema_version: 1,
          providers: {
            meta: {
              access_token: 'muse-access-token-0000000000',
              api_key: 'muse-api-key-0000000000',
              mechanism: 'login',
              obtained_via: 'device_code',
            },
          },
        }),
      },
    });
    const { secrets } = resolveCredentials(planAgent(chooseAgent(io, {})), io);
    const { artifacts } = redactArtifacts(
      {
        'transcript.jsonl': '{"text":"token muse-access-token-0000000000"}\n',
        'agent.err': 'key muse-api-key-0000000000\n',
      },
      secrets,
    );
    const text = Object.values(artifacts).join('\n');
    expect(text).not.toContain('muse-access-token-0000000000');
    expect(text).not.toContain('muse-api-key-0000000000');
  });
});

describe('Muse Code self-run judgement', () => {
  const meta = '{"exitCode":0,"wallSec":1}';
  const record = (payloadType: string, payload: Record<string, unknown>) =>
    JSON.stringify({ payload_type: payloadType, payload });
  const started = record('run.lifecycle.started', {});

  it('fails a zero exit whose turn ended without completing, naming how', () => {
    expect(
      judgeAgentExit('muse_code', {
        'meta.json': meta,
        'transcript.jsonl': `${started}\n${record('run.terminal.failed', { terminal: 'failed', reason: 'model_error' })}\n`,
      }),
    ).toBe('Muse Code stopped: failed: model_error');
  });

  it('fails a zero exit whose transcript never settled, or is missing', () => {
    expect(
      judgeAgentExit('muse_code', {
        'meta.json': meta,
        'transcript.jsonl': `${started}\n{"payload_type":"run.term`,
      }),
    ).toBe('Muse Code transcript did not settle');
    expect(judgeAgentExit('muse_code', { 'meta.json': meta })).toBe(
      'Muse Code transcript did not settle',
    );
  });

  it('passes a zero exit whose turn completed, and judges a nonzero exit by its code', () => {
    const completed = `${started}\n${record('run.terminal.completed', { terminal: 'completed' })}\n`;
    expect(
      judgeAgentExit('muse_code', {
        'meta.json': meta,
        'transcript.jsonl': completed,
      }),
    ).toBeNull();
    expect(
      judgeAgentExit('muse_code', {
        'meta.json': '{"exitCode":1,"wallSec":1}',
        'transcript.jsonl': completed,
      }),
    ).toBe('agent exit 1');
  });
});

describe('Muse Code pins', () => {
  it('keep the hosted pin as hosted tests fingerprint it, with the aarch64 build apart', () => {
    expect(JSON.stringify(MUSE_CODE_LOCK)).toBe(
      '{"version":"1.4.14-R7309.1","url":"https://lookaside.facebook.com/lookaside/muse/download/?channel=muse&version=1.4.14-R7309.1&file=muse-x86-linux","size":414927192,"sha256":"0809aac7cb58d18f5022b6d05e02aa1974683c0ec430e5f04d25b60ed17de2da"}',
    );
    expect(MUSE_CODE_AARCH64_LOCK.url).toContain(
      `version=${MUSE_CODE_LOCK.version}&file=muse-aarch64-linux`,
    );
  });
});

describe('Muse Code sandbox assets', () => {
  it('launch a self-run with no base URL, and leave a hosted run on the proxy launch', () => {
    expect(asset('run-muse.sh', { selfRun: true })).toBe(RUN_MUSE_SELF_RUN_SH);
    expect(RUN_MUSE_SELF_RUN_SH).not.toContain('--base-url');
    expect(RUN_MUSE_SELF_RUN_SH).not.toContain('AGENT_PICKS_MUSE_BASE_URL');
    expect(asset('run-muse.sh')).toBe(RUN_MUSE_SH);
    for (const name of ['setup.sh', 'run-agent.sh', 'install-muse-code.sh'])
      expect(asset(name, { selfRun: true })).toBe(asset(name));
  });

  it("install Meta's aarch64 build of the pinned release, by its size and checksum, on aarch64", () => {
    const install = asset('install-muse-code.sh', { architecture: 'aarch64' });
    expect(install).toContain(`'${MUSE_CODE_AARCH64_LOCK.url}'`);
    expect(install).toContain(`= ${MUSE_CODE_AARCH64_LOCK.size}\n`);
    expect(install).toContain(`echo '${MUSE_CODE_AARCH64_LOCK.sha256}  '`);
    expect(install).not.toContain(MUSE_CODE_LOCK.url);
    expect(asset('install-muse-code.sh')).toBe(INSTALL_MUSE_CODE_SH);
  });
});

describe('run-muse.sh for a self-run', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'run-muse-'));
    writeFileSync(join(dir, 'run.sh'), RUN_MUSE_SELF_RUN_SH);
    writeFileSync(join(dir, 'prompt.txt'), 'Add a feature flag.');
    // The stub logs one argument per line, then the environment the CLI would read.
    writeFileSync(
      join(dir, 'muse'),
      `#!/usr/bin/env bash
printf '%s\\n' "$@" > "${dir}/argv"
printf 'XDG_CONFIG_HOME=%s\\nXDG_DATA_HOME=%s\\nXDG_CACHE_HOME=%s\\nXDG_STATE_HOME=%s\\nMETA_API_KEY=%s\\n' "$XDG_CONFIG_HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "\${META_API_KEY-unset}" > "${dir}/env"
`,
    );
    chmodSync(join(dir, 'muse'), 0o755);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const run = (model: string, env: Record<string, string> = {}) =>
    spawnSync(
      'bash',
      ['--norc', join(dir, 'run.sh'), model, join(dir, 'prompt.txt')],
      { env: { PATH: `${dir}:/usr/bin:/bin`, ...env }, encoding: 'utf8' },
    );

  it("launches muse headless on Meta's own address with the chosen model, from the config home the sign-in is written to", () => {
    const r = run('muse-spark-1.3');
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, 'argv'), 'utf8').split('\n')).toEqual([
      'exec',
      '--json',
      '--yolo',
      '--no-session-log',
      '--model',
      'muse-spark-1.3',
      '--prompt-file',
      join(dir, 'prompt.txt'),
      '',
    ]);
    expect(readFileSync(join(dir, 'env'), 'utf8')).toBe(
      [
        'XDG_CONFIG_HOME=/opt/agent-picks/muse-home/config',
        'XDG_DATA_HOME=/opt/agent-picks/muse-home/data',
        'XDG_CACHE_HOME=/opt/agent-picks/muse-home/cache',
        'XDG_STATE_HOME=/opt/agent-picks/muse-home/state',
        'META_API_KEY=unset',
        '',
      ].join('\n'),
    );
    expect(MUSE_CODE_SELF_RUN_AUTH_PATH).toBe(
      '/opt/agent-picks/muse-home/config/muse/auth.json',
    );
  });

  it("leaves the CLI on its own default model for default, and passes the customer's META_API_KEY", () => {
    const r = run('default', { META_API_KEY: 'meta-key-0000000000' });
    expect(r.status, r.stderr).toBe(0);
    expect(readFileSync(join(dir, 'argv'), 'utf8')).not.toContain('--model');
    expect(readFileSync(join(dir, 'env'), 'utf8')).toContain(
      'META_API_KEY=meta-key-0000000000\n',
    );
  });
});
