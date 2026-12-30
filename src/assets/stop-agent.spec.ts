/**
 * ABOUTME: Runs the real agent-session.sh and stop-agent.sh against a live local process
 * session: the session is found by its recorded id (not by command line), every process in
 * it and every one the agent moved out of it is stopped, and `killed` is true only when a
 * live session was found and is gone.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { AGENT_SESSION_SH, STOP_AGENT_SH } from './agent-session';

const hasTools = (() => {
  try {
    for (const tool of ['setsid', 'pgrep', 'pkill', 'ps'])
      execFileSync('sh', ['-c', `command -v ${tool}`]);
    return process.platform === 'linux';
  } catch {
    return false;
  }
})();

const dir = mkdtempSync(join(tmpdir(), 'agent-picks-stop-'));
const sessionScript = join(dir, 'agent-session.sh');
const stopScript = join(dir, 'stop-agent.sh');
writeFileSync(sessionScript, AGENT_SESSION_SH);
writeFileSync(stopScript, STOP_AGENT_SH);

const started: number[] = [];
afterEach(() => {
  for (const pid of started.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
  }
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(check: () => boolean) {
  for (let i = 0; i < 50 && !check(); i++) await sleep(100);
  return check();
}

const alive = (pid: number) => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return stat.split(') ')[1]?.[0] !== 'Z';
  } catch {
    return false;
  }
};

const stop = (sidFile: string) =>
  JSON.parse(
    `{${execFileSync('bash', [stopScript, sidFile], { encoding: 'utf8' }).trim()}}`,
  ) as { agentFound: boolean; killed: boolean };

/** Runs `command` as run-agent.sh runs the agent, and gives the file its session id is in once `ready` exist. */
async function runAgent(command: string, ready: string[]) {
  const sidFile = join(mkdtempSync(join(dir, 'run-')), 'agent.sid');
  const agent = spawn(
    'setsid',
    ['-w', 'bash', sessionScript, sidFile, 'bash', '-c', command],
    { stdio: 'ignore' },
  );
  const exited = new Promise((resolve) => agent.once('exit', resolve));
  await waitFor(() => [sidFile, ...ready].every(readsPid));
  started.push(pidIn(sidFile));
  return { sidFile, exited };
}

const pidIn = (file: string) => Number(readFileSync(file, 'utf8'));
const readsPid = (file: string) => existsSync(file) && pidIn(file) > 0;

/** A process in a session of its own, as Claude Code runs each command, that ignores SIGTERM and records its pid. */
const leftover = (pidFile: string) =>
  `setsid bash -c 'trap "" TERM; echo $$ > ${pidFile}; while true; do sleep 0.2; done' &`;

const NOTHING_FOUND = { agentFound: false, killed: false };

describe.skipIf(!hasTools)('stop-agent.sh', () => {
  it('stops the recorded session and everything in it, wherever the command line came from', async () => {
    // Launched through a command line no pattern would match, with a child that ignores SIGTERM
    // (as an installer might).
    const childPid = join(dir, 'child.pid');
    const { sidFile } = await runAgent(
      `( trap '' TERM; echo $BASHPID > ${childPid}; while true; do sleep 0.2; done ) & while true; do sleep 0.2; done`,
      [childPid],
    );
    const [sid, child] = [pidIn(sidFile), pidIn(childPid)];
    expect([sid, child].map(alive)).toEqual([true, true]);

    expect(stop(sidFile)).toEqual({ agentFound: true, killed: true });

    expect([sid, child].map(alive)).toEqual([false, false]);
    expect(stop(sidFile)).toEqual(NOTHING_FOUND);
  });

  it('stops a live agent and the child it moved to a session of its own', async () => {
    const childPid = join(dir, 'moved.pid');
    const { sidFile } = await runAgent(
      `${leftover(childPid)} while true; do sleep 0.2; done`,
      [childPid],
    );
    const [sid, child] = [pidIn(sidFile), pidIn(childPid)];
    started.push(child);
    expect([sid, child].map(alive)).toEqual([true, true]);

    expect(stop(sidFile)).toEqual({ agentFound: true, killed: true });

    expect([sid, child].map(alive)).toEqual([false, false]);
    expect(stop(sidFile)).toEqual(NOTHING_FOUND);
  });

  it('stops what a finished agent left in another session, still reporting no live agent, and nothing it did not start', async () => {
    const childPid = join(dir, 'left.pid');
    const ours = spawn('setsid', ['sleep', '60'], { stdio: 'ignore' });
    started.push(ours.pid!);
    const { sidFile, exited } = await runAgent(
      `${leftover(childPid)} until [ -s ${childPid} ]; do sleep 0.1; done`,
      [childPid],
    );
    await exited;
    const child = pidIn(childPid);
    started.push(child);
    expect(alive(child)).toBe(true);

    expect(stop(sidFile)).toEqual(NOTHING_FOUND);

    expect(alive(child)).toBe(false);
    expect(alive(ours.pid!)).toBe(true);
    expect(stop(sidFile)).toEqual(NOTHING_FOUND);
  });

  it('touches nothing when no agent started', () => {
    const ours = spawn('setsid', ['sleep', '60'], {
      stdio: 'ignore',
      env: { ...process.env, AGENTPICKS_AGENT_SID: '' },
    });
    started.push(ours.pid!);

    expect(stop(join(dir, 'missing.sid'))).toEqual(NOTHING_FOUND);

    expect(alive(ours.pid!)).toBe(true);
  });
});
