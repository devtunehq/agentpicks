/**
 * ABOUTME: A self-run's after-check in a verifier sandbox (`runVerifiedCheck`) against a fake provider: the agent's
 * tree reaches the verifier only through the provider's copy, after which the agent's sandbox is removed, and every
 * state of the check ends with both sandboxes removed: a start, copy, import or reinstall that fails reads Unmeasured
 * with why, a step that fails reads failed, a clean tree passes, and an interrupt removes the verifier too.
 */
import { describe, expect, it } from 'vitest';

import { checkDir } from '../assets/success-check';
import {
  CHECK_USER,
  DEPS_USER,
  MANIFESTS_PRESENT_COMMAND,
  PREPARE_VERIFIER_COMMAND,
  STAGED_APP,
  VERIFIED_CHECK_COMMAND,
  VERIFY_ROOT,
} from '../assets/verifier-scripts';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import { trackSandboxes } from '../cli/run-command';
import type {
  Sandbox,
  SandboxExecResult,
  SandboxProvider,
} from '../sandbox/provider';
import { setupCommand, type SandboxRunJob } from './sandbox-run';
import { successCheckDefinition } from './success-check';
import { runVerifiedCheck, VERIFIER_UNMEASURED } from './verified-check';

const job: SandboxRunJob = {
  id: 'run-1',
  environment: findEnvironment('express')!,
  signals: { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! },
  agent: 'claude_code',
  model: 'default',
  prompt: 'Add error tracking to this app with Sentry.',
  selfRun: true,
  agentInstalled: true,
};
const definition = successCheckDefinition('express', null);
if (!definition) throw new Error('express has a default check');

const LOCK = JSON.stringify({
  name: 'app',
  lockfileVersion: 3,
  packages: {
    '': { name: 'app', dependencies: { express: '^4.21.2' } },
    'node_modules/express': {
      version: '4.21.2',
      resolved: 'https://registry.npmjs.org/express/-/express-4.21.2.tgz',
    },
    'node_modules/esbuild': {
      version: '0.25.0',
      resolved: 'https://registry.npmjs.org/esbuild/-/esbuild-0.25.0.tgz',
      hasInstallScript: true,
    },
  },
});
const PASSED = JSON.stringify({
  status: 'passed',
  exitCode: 0,
  durationMs: 800,
  failedStep: null,
  hashes: {},
});

const ok = (stdout = ''): SandboxExecResult => ({
  exitCode: 0,
  stdout,
  stderr: '',
});
const exit = (exitCode: number): SandboxExecResult => ({
  exitCode,
  stdout: '',
  stderr: '',
});

type Answer = SandboxExecResult | Error | Promise<SandboxExecResult>;

/**
 * The agent's sandbox and the provider's verifiers, recording what happens to each in `events`. `verifier` answers a
 * command differently from a clean Express tree whose steps pass; `copy` is how the agent's sandbox copies its tree
 * (`false` fails, an error throws, `null` has no copy at all); `lock` is the tree's package-lock.json.
 */
function world({
  verifier = () => undefined,
  copy = true,
  lock = LOCK,
  createFails = false,
  destroyFails = false,
}: {
  verifier?: (command: string) => Answer | undefined;
  copy?: boolean | Error | null;
  lock?: string;
  createFails?: boolean;
  destroyFails?: boolean;
} = {}) {
  const events: string[] = [];
  const copies: { path: string; target: string; into: string }[] = [];
  const written: { box: string; path: string; content: string }[] = [];
  const live = new Set<string>();
  // The environment the after phase ran with.
  const checkEnv: (Record<string, string> | undefined)[] = [];
  const box = (
    id: string,
    answer: (command: string) => Answer | undefined,
    files: Record<string, string>,
  ): Sandbox => {
    live.add(id);
    return {
      id,
      ...(id === 'agent' && copy !== null
        ? {
            async copyTreeTo(path: string, target: Sandbox, into: string) {
              events.push('agent: copy');
              copies.push({ path, target: target.id, into });
              if (copy instanceof Error) throw copy;
              return copy;
            },
          }
        : {}),
      async exec(command, options) {
        events.push(`${id}: ${label(command)}`);
        if (label(command) === 'check') checkEnv.push(options?.env);
        const answered = answer(command);
        if (answered instanceof Error) throw answered;
        return answered ?? ok();
      },
      spawn: async () => {},
      async writeFile(path, content) {
        written.push({ box: id, path, content });
      },
      readFile: async (path) => files[path] ?? null,
      async destroy() {
        events.push(`${id}: destroy`);
        if (destroyFails && id === 'verifier')
          throw new Error('docker rm failed');
        live.delete(id);
      },
    };
  };
  const agentBox = box('agent', () => undefined, {});
  const provider: SandboxProvider = {
    name: 'fake',
    async create() {
      events.push('create');
      if (createFails) throw new Error('docker run failed');
      return box(
        'verifier',
        (command) =>
          verifier(command) ??
          (command === MANIFESTS_PRESENT_COMMAND
            ? ok('package.json\npackage-lock.json\n')
            : command === VERIFIED_CHECK_COMMAND
              ? ok(PASSED)
              : undefined),
        {
          '/work/app/package.json':
            '{"name":"app","dependencies":{"express":"^4.21.2"}}',
          '/work/app/package-lock.json': lock,
        },
      );
    },
    get: async () => null,
  };
  return { agentBox, provider, events, copies, written, live, checkEnv };
}

/** A command as the events name it. */
function label(command: string): string {
  if (command === setupCommand(job)) return 'setup';
  if (command === PREPARE_VERIFIER_COMMAND) return 'prepare';
  if (command.includes(`cd ${STAGED_APP} `)) return 'import';
  if (command === MANIFESTS_PRESENT_COMMAND) return 'manifests';
  if (command.startsWith(`mkdir -m 700 /home/${DEPS_USER}`)) return 'reinstall';
  if (command === VERIFIED_CHECK_COMMAND) return 'check';
  return 'other';
}

const check = (w: ReturnType<typeof world>) =>
  runVerifiedCheck({
    agentBox: w.agentBox,
    provider: w.provider,
    job,
    definition,
  });

describe('runVerifiedCheck', () => {
  it('copies the tree through the provider into root’s directory of a verifier set up first, then checks it there as the check user', async () => {
    const w = world();
    const verified = await check(w);
    expect(verified.unmeasured).toBeNull();
    expect(verified.read?.result.status).toBe('passed');
    expect(w.events.filter((event) => !event.endsWith(': other'))).toEqual([
      'create',
      'verifier: setup',
      'verifier: prepare',
      'agent: copy',
      'agent: destroy',
      'verifier: import',
      'verifier: manifests',
      'verifier: reinstall',
      'verifier: check',
      'verifier: destroy',
    ]);
    expect(w.live.size).toBe(0);
    // Nothing of the tree passes through this process: the provider copies it between the sandboxes.
    expect(w.copies).toEqual([
      { path: '/work/app', target: 'verifier', into: VERIFY_ROOT },
    ]);
    // The steps run as the check user, which check.json names for the runner.
    const spec = w.written.find(
      (file) => file.path === `${checkDir('after')}/check.json`,
    );
    expect(JSON.parse(spec!.content).user).toBe(CHECK_USER);
  });

  const nonRegistry = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'app' },
      'node_modules/left-pad': {
        version: '1.3.0',
        resolved: 'https://npm.example.com/left-pad/-/left-pad-1.3.0.tgz',
      },
    },
  });

  // Every terminal state of the table in #7648, each ending with both sandboxes removed.
  it.each<{
    state: string;
    given: Parameters<typeof world>[0];
    unmeasured: string | null;
    status: string | null;
  }>([
    {
      state: 'the copy fails',
      given: { copy: false },
      unmeasured: VERIFIER_UNMEASURED.moved,
      status: null,
    },
    {
      state: 'the agent sandbox goes away before the copy',
      given: { copy: new Error('no such container') },
      unmeasured: VERIFIER_UNMEASURED.moved,
      status: null,
    },
    {
      state: "the agent sandbox can't copy its tree out",
      given: { copy: null },
      unmeasured: VERIFIER_UNMEASURED.moved,
      status: null,
    },
    {
      state: 'the verifier fails to start',
      given: { createFails: true },
      unmeasured: VERIFIER_UNMEASURED.started,
      status: null,
    },
    {
      state: "the verifier's setup fails",
      given: { verifier: (c) => (label(c) === 'setup' ? exit(1) : undefined) },
      unmeasured: VERIFIER_UNMEASURED.started,
      status: null,
    },
    {
      state: 'the import fails',
      given: { verifier: (c) => (label(c) === 'import' ? exit(2) : undefined) },
      unmeasured: VERIFIER_UNMEASURED.moved,
      status: null,
    },
    {
      state: 'a lockfile entry is outside the public registry',
      given: { lock: nonRegistry },
      unmeasured:
        "left-pad in package-lock.json doesn't come from the public registry.",
      status: null,
    },
    {
      state: 'the reinstall fails',
      given: {
        verifier: (c) => (label(c) === 'reinstall' ? exit(10) : undefined),
      },
      unmeasured: "reinstalling the agent's dependencies failed (npm ci).",
      status: null,
    },
    {
      state: 'a step fails',
      given: {
        verifier: (c) =>
          label(c) === 'check'
            ? ok(
                JSON.stringify({
                  status: 'failed',
                  exitCode: 1,
                  failedStep: 'other',
                  failedOutputStart: null,
                }),
              )
            : undefined,
      },
      unmeasured: null,
      status: 'failed',
    },
    {
      state: 'the check writes no result',
      given: { verifier: (c) => (label(c) === 'check' ? ok('') : undefined) },
      unmeasured: null,
      status: null,
    },
    {
      state: 'the verifier goes away mid-check',
      given: {
        verifier: (c) =>
          label(c) === 'check' ? new Error('container gone') : undefined,
      },
      unmeasured: null,
      status: null,
    },
  ])('$state', async ({ given, unmeasured, status }) => {
    const w = world(given);
    const verified = await check(w);
    expect(verified.unmeasured).toBe(unmeasured);
    expect(verified.read?.result.status ?? null).toBe(status);
    // Nothing of the agent's reaches a verifier that isn't set up.
    if (unmeasured === VERIFIER_UNMEASURED.started)
      expect(w.events).not.toContain('agent: copy');
    expect(w.events).toContain('agent: destroy');
    expect(w.live.size).toBe(0);
    // Nothing runs from the tree once the check reads Unmeasured.
    if (unmeasured !== null) expect(w.events).not.toContain('verifier: check');
  });

  // A keyed run's relay credits the check with every call made while its phase is the check's.
  it.each([
    { state: 'routes the verifier', routes: true },
    { state: "can't route the verifier", routes: false },
  ])(
    'with test keys, trusts the relay before setup and $state only once the agent’s sandbox is gone',
    async ({ routes }) => {
      const w = world();
      const verified = await runVerifiedCheck({
        agentBox: w.agentBox,
        provider: w.provider,
        job,
        definition,
        relay: {
          keys: { ACME_API_KEY: 'sk_test_placeholder' },
          trust: async () => {
            w.events.push('relay: trust');
          },
          async route() {
            w.events.push('relay: route');
            if (!routes) throw new Error('no route');
          },
        },
      });
      const order = w.events.filter((event) => !event.endsWith(': other'));
      expect(order.slice(0, 3)).toEqual([
        'create',
        'relay: trust',
        'verifier: setup',
      ]);
      expect(order.indexOf('relay: route')).toBeGreaterThan(
        Math.max(
          order.indexOf('agent: destroy'),
          order.indexOf('verifier: reinstall'),
        ),
      );
      if (routes) {
        expect(verified.read?.result.status).toBe('passed');
        expect(order.indexOf('verifier: check')).toBeGreaterThan(
          order.indexOf('relay: route'),
        );
        expect(w.checkEnv).toEqual([
          {
            ACME_API_KEY: 'sk_test_placeholder',
            AGENT_PICKS_CHECK_KEYS: 'ACME_API_KEY',
          },
        ]);
      } else {
        expect(verified).toEqual({
          read: null,
          unmeasured: VERIFIER_UNMEASURED.routed,
        });
        expect(order).not.toContain('verifier: check');
      }
      expect(w.live.size).toBe(0);
    },
  );

  it('fails the run when the verifier can’t be removed', async () => {
    const w = world({ destroyFails: true });
    await expect(check(w)).rejects.toThrow('docker rm failed');
  });

  it('removes the verifier on an interrupt mid-reinstall', async () => {
    let release: (result: SandboxExecResult) => void = () => {};
    const w = world({
      verifier: (c) =>
        label(c) === 'reinstall'
          ? new Promise<SandboxExecResult>((resolve) => {
              release = resolve;
            })
          : undefined,
    });
    const tracked = trackSandboxes(w.provider);
    const running = runVerifiedCheck({
      agentBox: w.agentBox,
      provider: tracked.provider,
      job,
      definition,
    });
    await expect.poll(() => w.events.at(-1)).toBe('verifier: reinstall');
    // As the interrupt does (`cancelSandboxes`), then the removed container's command ends.
    await tracked.destroyAll();
    expect(w.live.size).toBe(0);
    release(exit(137));
    await running;
    expect(w.live.size).toBe(0);
  });
});
