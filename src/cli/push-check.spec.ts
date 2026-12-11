/**
 * ABOUTME: Drives `agentpicks push` for a setup file with a success check against a fake DevTune: a DevTune that
 * refuses the check as a bad request is saved again without it and the file keeps the check, while any other refusal
 * stands; and a lost save answer links the file only when DevTune holds its check, `default: false` included.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { findCategoryRequests } from '../catalogue/categories';
import {
  refused,
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
} from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import { main, type CliContext } from './main';

const COPY_ID = '1a000000-0000-4000-8000-000000000002';
const NEXTJS = { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' };
const ERRORS = findCategoryRequests('error-tracking')!;
const USE = 'Add error tracking to this app with Sentry.';

/** A setup file from error-tracking with a use request and `check`. */
const file = (check: string) =>
  `from: error-tracking\ntools:\n  own: sentry\nrequests:\n  use: ${USE}\n${check}stacks: [nextjs]\nagents: [claude-code]\n`;

/** The project's copy of error-tracking holding the file's use request, and `check` when DevTune sends one. */
function copySetup(check?: unknown) {
  return {
    id: COPY_ID,
    slug: 'error-tracking-copy',
    name: 'Error tracking',
    kind: 'copy' as const,
    common_job: 'error-tracking',
    snapshot_digest: 'b'.repeat(64),
    requests: {
      ...Object.fromEntries(
        ['add', 'recommend', 'hosted', 'improve'].map((intent) => [
          intent,
          ERRORS.prompts.find((p) => p.intent === intent)?.text ?? null,
        ]),
      ),
      use: USE,
    },
    tools: [
      {
        tool_key: 'sentry',
        display_name: 'Sentry',
        brand_domain: 'sentry.io',
        signals: null,
      },
    ],
    own_tool_key: 'sentry',
    competitor_tool_keys: [],
    environments: [NEXTJS],
    agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
    building_blocks: null,
    ...(check === undefined ? {} : { check }),
  };
}

/** The deployed save's answer to a body with a key it doesn't take: a bad request with no reason. */
const BAD_REQUEST = {
  status: 400,
  body: {
    error: 'bad_request',
    message:
      'Pass category_id, tool_key, competitor_tool_keys (not including tool_key), environment_ids and agent_models.',
    status: 400,
  },
};

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-push-check-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

const PATH = () => join(repo, 'agentpicks', 'errors.yaml');
const readYaml = () => parse(readFileSync(PATH(), 'utf8'));

function context() {
  const lines: string[] = [];
  const errors: string[] = [];
  const dockerCalls: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.322 (Claude Code)' },
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-test-secret-value',
        DEVTUNE_API_KEY: TARGET.apiKey,
        DEVTUNE_PROJECT_ID: TARGET.projectId,
        DEVTUNE_API_BASE_URL: TARGET.baseUrl,
      },
    }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: true,
    // Docker answers nothing, so a run that gets past its setup's checks stops at the first Docker call.
    docker: {
      version: async () => {
        dockerCalls.push('version');
        throw new Error('Docker is not running.');
      },
      platform: async () => {
        throw new Error('Docker is not running.');
      },
      ...fakeImageDocker('linux/amd64'),
      provider: () => {
        throw new Error('Docker is not running.');
      },
    },
  };
  return { ctx, lines, errors, dockerCalls };
}

describe('pushing a job file with a success check', () => {
  it('saves again without the check when DevTune refuses it, and the file keeps the check without it reading as stored', async () => {
    writeFileSync(PATH(), file('check:\n  command: npm test\n'));
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        BAD_REQUEST,
        savedSetup(COPY_ID, 'error-tracking-copy', 'b'.repeat(64)),
      ],
    });
    const push = context();
    expect(await main(['push'], push.ctx), push.errors.join('\n')).toBe(0);
    const [first, second] = calls
      .filter((call) => call.method === 'PUT')
      .map((call) => JSON.parse(call.body!));
    expect(first.check).toEqual({
      default: true,
      command: 'npm test',
      timeout: null,
    });
    expect(second).not.toHaveProperty('check');
    expect(push.lines).toEqual([
      "DevTune didn't store agentpicks/errors.yaml's check, so the file keeps it, and its runs use it.",
      'Pushed agentpicks/errors.yaml to DevTune and linked it.',
      'Wrote job, requests.add, requests.recommend, requests.hosted, tools.others from error-tracking into agentpicks/errors.yaml, which left them to its common job.',
    ]);
    expect(readYaml()).toMatchObject({
      id: COPY_ID,
      check: { command: 'npm test' },
    });
  });

  it('reports a refusal with a reason as it stands, sending the check once', async () => {
    writeFileSync(PATH(), file('check:\n  command: npm test\n'));
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        refused(
          400,
          'use_request_tool',
          "A Use your tool request must name your tool and no other tool you're testing.",
        ),
      ],
    });
    const push = context();
    expect(await main(['push'], push.ctx)).toBe(1);
    expect(calls.filter((call) => call.method === 'PUT')).toHaveLength(1);
    expect(push.errors).toEqual([
      "A Use your tool request must name your tool and no other tool you're testing.",
    ]);
  });

  it.each([
    [
      "DevTune's check is the default",
      { default: true, command: null, timeout: null },
      null,
    ],
    [
      'DevTune holds the default turned off',
      { default: false, command: null, timeout: null },
      'in sync',
    ],
    // The file keeps the check DevTune doesn't hold, unsynced.
    ['DevTune sends no check', undefined, 'local changed'],
  ])(
    'links a check with the default off after a lost save answer only when it matches: %s',
    async (_why, held, state) => {
      writeFileSync(PATH(), file('check:\n  default: false\n'));
      const saved = copySetup(held);
      stubFetch({
        [`GET ${SETUPS}`]: [setupList([saved]), setupList([saved])],
        [`PUT ${SETUPS}`]: [
          refused(409, 'job_changed', 'The job changed after it was read.'),
        ],
      });
      const retry = context();
      expect(await main(['push'], retry.ctx), retry.errors.join('\n')).toBe(
        state ? 0 : 1,
      );
      expect(readYaml().id).toBe(state ? COPY_ID : undefined);
      if (!state) return;
      stubFetch({ [`GET ${SETUPS}`]: [setupList([saved])] });
      const list = context();
      expect(await main(['list'], list.ctx)).toBe(0);
      expect(list.lines.join('\n')).toContain(state);
    },
  );
});

describe('a file DevTune saved without its check', () => {
  const SAVED = 'c'.repeat(64);
  /** The copy DevTune holds after that save: no check, as a DevTune from before setups held checks sends none. */
  const held = { ...copySetup(), snapshot_digest: SAVED };
  const pushedWithoutCheck = async () => {
    writeFileSync(PATH(), file('check:\n  command: npm test\n'));
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        BAD_REQUEST,
        savedSetup(COPY_ID, 'error-tracking-copy', SAVED),
      ],
    });
    const push = context();
    expect(await main(['push'], push.ctx), push.errors.join('\n')).toBe(0);
  };

  it('reads local changed, so the next push sends the check again and pull keeps it as a change of the file', async () => {
    await pushedWithoutCheck();
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([held]), setupList([held])],
      [`PUT ${SETUPS}`]: [
        BAD_REQUEST,
        savedSetup(COPY_ID, 'error-tracking-copy', SAVED),
      ],
    });
    const list = context();
    expect(await main(['list'], list.ctx)).toBe(0);
    expect(list.lines.join('\n')).toContain('local changed');
    const again = context();
    expect(await main(['push'], again.ctx), again.errors.join('\n')).toBe(0);
    expect(
      JSON.parse(calls.find((call) => call.method === 'PUT')!.body!).check,
    ).toEqual({ default: true, command: 'npm test', timeout: null });

    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const pull = context();
    expect(await main(['pull'], pull.ctx)).toBe(1);
    expect(pull.errors).toEqual([
      "agentpicks/errors.yaml has unpushed changes. Run agentpicks push errors to push them, or pass --force to replace the job file with DevTune's job.",
    ]);
    expect(readYaml().check).toEqual({ command: 'npm test' });
    // Pulled over, the file keeps the check DevTune doesn't send, unsynced.
    stubFetch({ [`GET ${SETUPS}`]: [setupList([held]), setupList([held])] });
    expect(await main(['pull', '--force'], context().ctx)).toBe(0);
    expect(readYaml().check).toEqual({ command: 'npm test' });
    const after = context();
    expect(await main(['list'], after.ctx)).toBe(0);
    expect(after.lines.join('\n')).toContain('local changed');
  });

  it("runs an add run, which doesn't run the check, under the job, and refuses a use run until DevTune holds it", async () => {
    await pushedWithoutCheck();
    stubFetch({ [`GET ${SETUPS}`]: [setupList([held]), setupList([held])] });
    const add = context();
    expect(await main(['run', 'errors'], add.ctx)).toBe(1);
    expect(add.errors.join('\n')).not.toContain('unpushed changes');
    expect(add.dockerCalls).toEqual(['version']);
    const use = context();
    expect(await main(['run', 'errors', '--only', 'use'], use.ctx)).toBe(1);
    expect(use.errors).toEqual([
      "agentpicks/errors.yaml has unpushed changes to its DevTune job, so its runs would ask what DevTune doesn't hold. Run agentpicks push errors, then run it again, or pass --no-upload to keep bundles on this machine.",
    ]);
    expect(use.dockerCalls).toEqual([]);
  });
});

describe("a check's test keys and working call", () => {
  it("pulls a stored key's new host and working call onto the file's own entry for it, keeping the entry as it is", async () => {
    const own = { name: 'ACME_API_KEY', hosts: ['api.acme.com'] };
    const ownLine = { label: 'Sent', host: 'api.acme.com' };
    writeFileSync(
      PATH(),
      file(
        `check: ${JSON.stringify({ keys: [own], working_call: ownLine })}\n`,
      ),
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        savedSetup(COPY_ID, 'error-tracking-copy', 'b'.repeat(64)),
      ],
    });
    expect(await main(['push'], context().ctx)).toBe(0);
    // In DevTune the stored key now names api.new.com, and so does the working call.
    const line = {
      ...{ label: 'Sent', host: 'api.new.com', method: null },
      ...{ path_prefix: null, status: '2xx', counts: 'run' },
    };
    const check = {
      default: true,
      command: null,
      timeout: null,
      keys: [own.name],
      working_call: line,
    };
    stubFetch({
      [`GET ${SETUPS}`]: [
        setupList([{ ...copySetup(check), snapshot_digest: 'c'.repeat(64) }]),
      ],
    });
    const pull = context();
    expect(
      await main(['pull', 'errors'], pull.ctx),
      pull.errors.join('\n'),
    ).toBe(0);
    expect(readYaml().check).toEqual({
      keys: [own],
      working_call: { label: 'Sent', host: 'api.new.com' },
    });
  });

  it("pushes a file agentpicks 0.15.0 pulled, writing its check's finish_line back as working_call", async () => {
    const own = { name: 'ACME_API_KEY', hosts: ['api.acme.com'] };
    const line = { label: 'Sent', host: 'api.acme.com' };
    writeFileSync(
      PATH(),
      file(`check: ${JSON.stringify({ keys: [own], finish_line: line })}\n`),
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        savedSetup(COPY_ID, 'error-tracking-copy', 'b'.repeat(64)),
      ],
    });
    expect(await main(['push'], context().ctx)).toBe(0);
    expect(readYaml().check).toEqual({ keys: [own], working_call: line });
  });

  it('keeps a key attached in DevTune, and its working call, through a pull and the next push, until DevTune detaches it', async () => {
    const own =
      'check:\n  keys: [{name: ACME_API_KEY, hosts: [api.acme.com]}]\n';
    writeFileSync(PATH(), file(own));
    let calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        savedSetup(COPY_ID, 'error-tracking-copy', 'b'.repeat(64)),
      ],
    });
    expect(await main(['push'], context().ctx)).toBe(0);
    const saved = () =>
      JSON.parse(calls.filter((call) => call.method === 'PUT').at(-1)!.body!)
        .check;
    expect(saved().keys).toEqual(['ACME_API_KEY']);

    // Another key and a working call on its host, attached in Settings.
    const line = {
      ...{ label: 'Sent', host: 'api.other.com', method: null },
      ...{ path_prefix: null, status: '2xx', counts: 'run' },
    };
    const base = { default: true, command: null, timeout: null };
    const held = (digest: string, check: object) => ({
      ...copySetup({ ...base, ...check }),
      snapshot_digest: digest.repeat(64),
    });
    const attached = held('c', {
      keys: ['ACME_API_KEY', 'OTHER_KEY'],
      working_call: line,
    });
    stubFetch({ [`GET ${SETUPS}`]: [setupList([attached])] });
    expect(await main(['pull', 'errors'], context().ctx)).toBe(0);
    expect(readYaml().check).toEqual({
      keys: [{ name: 'ACME_API_KEY', hosts: ['api.acme.com'] }, 'OTHER_KEY'],
      working_call: { label: 'Sent', host: 'api.other.com' },
    });

    // An edit elsewhere pushes every name, the stored key's included, and the working call.
    writeFileSync(
      PATH(),
      readFileSync(PATH(), 'utf8').replace(USE, `${USE} Log every error.`),
    );
    calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([attached])],
      [`PUT ${SETUPS}`]: [
        savedSetup(COPY_ID, 'error-tracking-copy', 'd'.repeat(64)),
      ],
    });
    const push = context();
    expect(
      await main(['push', 'errors'], push.ctx),
      push.errors.join('\n'),
    ).toBe(0);
    expect(saved()).toMatchObject({
      keys: ['ACME_API_KEY', 'OTHER_KEY'],
      working_call: line,
    });

    // Detached and cleared in DevTune, they leave the file.
    stubFetch({
      [`GET ${SETUPS}`]: [
        setupList([held('e', { keys: [], working_call: null })]),
      ],
    });
    expect(await main(['pull', 'errors'], context().ctx)).toBe(0);
    expect(readYaml().check).toBeUndefined();
  });
});
