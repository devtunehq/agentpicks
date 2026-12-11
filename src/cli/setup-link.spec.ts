/**
 * ABOUTME: Drives `agentpicks list`, `pull`, `push` and `run <name>` against a fake DevTune: the sync
 * states of a linked file, pull and push in each, push's digest and setup_changed refusal, a new
 * file's push and its retry after a lost answer, push --link onto a setup the file isn't linked to and every refusal on
 * the way naming it (its test keys and finish line in push-link-test-keys.spec.ts), an orphaned link, a job whose competitor is known
 * only by name listing as valid and round-tripping in sync, a job measuring a catalogue tool by key and its runs reading Unmeasured without the tool's signals, and a linked or DevTune-only
 * setup's runs uploading under its DevTune setup while an unlinked category setup's runs upload
 * as its category, and a kept add run of one under the setup a push links its file to since; and `run --category` trying the public template on this machine, signed in or out: it reads,
 * saves and uploads nothing, and refuses an upload asked for by AGENTPICKS_REQUIRE_UPLOAD, naming init --from and push.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';

import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import type { Sandbox, SandboxProvider } from '../sandbox/provider';
import { devtuneSetupFile, fileDigest } from '../setup/link';
import { setupFileSchema } from '../setup/schema';
import { templateContent } from '../setup/template';
import {
  completed,
  created,
  refused,
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
  templateToolRows,
} from './fake-devtune';
import { fakeHost, fakeImageDocker } from './fake-host';
import { main, type CliContext } from './main';
import {
  expectNamesRun,
  suggestedCommand,
  suggestedCommands,
} from './suggested-command';

const D = (c: string) => c.repeat(64);
const JOB_ID = '1a000000-0000-4000-8000-000000000001';
const COPY_ID = '1a000000-0000-4000-8000-000000000002';
const NEXTJS = { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' };
const ERRORS = findCategoryRequests('error-tracking')!;

const FLAGS_SIGNALS = {
  packages: { npm: ['@acme/flags'] },
  configNames: ['ACME_FLAGS_KEY'],
  importPatterns: [],
  brandDomains: [],
};

/** The project's custom job, as GET agent-picks/setup returns it. */
function jobSetup(
  digest = D('a'),
  add = 'Add feature flags to this app, and put a new checkout page behind one.',
) {
  return {
    id: JOB_ID,
    category_slug: 'job-add-feature-flags',
    name: 'Add feature flags',
    kind: 'job',
    source_category_slug: null,
    snapshot_digest: digest,
    requests: {
      add,
      recommend: 'Recommend a feature flag service for this app.',
      hosted: null,
      improve: null,
    },
    tools: [
      {
        tool_key: 'acme-flags',
        display_name: 'Acme Flags',
        brand_domain: 'acme.dev',
        signals: FLAGS_SIGNALS,
      },
      {
        tool_key: 'launchdarkly',
        display_name: 'LaunchDarkly',
        brand_domain: null,
        signals: {
          packages: { npm: ['launchdarkly-node-server-sdk'] },
          configNames: [],
          importPatterns: [],
          brandDomains: [],
          dismissedYieldsTo: ['acme-flags'],
        },
      },
    ],
    own_tool_key: 'acme-flags',
    competitor_tool_keys: ['launchdarkly'],
    environments: [NEXTJS],
    agent_models: [{ agent: 'claude_code', model: 'claude-opus-5-5' }],
    building_blocks: { packages: { npm: ['unleash'] }, codePatterns: [] },
  };
}

/** The project's unedited copy of error-tracking. */
function copySetup(digest = D('b')) {
  return {
    id: COPY_ID,
    category_slug: 'error-tracking-copy',
    name: 'Error tracking',
    kind: 'copy' as const,
    source_category_slug: 'error-tracking',
    snapshot_digest: digest,
    requests: Object.fromEntries(
      ['add', 'recommend', 'hosted', 'improve'].map((intent) => [
        intent,
        ERRORS.prompts.find((p) => p.intent === intent)?.text ?? null,
      ]),
    ),
    tools: [
      {
        tool_key: 'sentry',
        display_name: 'Sentry',
        brand_domain: 'sentry.io',
        signals: {
          packages: {},
          configNames: [],
          importPatterns: [],
          brandDomains: [],
        },
      },
      ...templateToolRows('error-tracking', ['sentry']),
    ],
    own_tool_key: 'sentry',
    competitor_tool_keys: [],
    environments: [NEXTJS],
    agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
    building_blocks: null,
  };
}

const SSO_SIGNALS = {
  packages: { npm: ['@acme/errors'] },
  configNames: ['ACME_ERRORS_KEY'],
  importPatterns: [],
  brandDomains: [],
};

/**
 * A copy of error-tracking holding the customer's own tool beside the catalogue's, which DevTune
 * lists by key alone, and leaving out the hosted request.
 */
function ownToolCopy(digest = D('b')) {
  const copy = copySetup(digest);
  return {
    ...copy,
    requests: { ...copy.requests, hosted: null },
    tools: [
      { ...copy.tools[0]!, signals: null },
      {
        tool_key: 'rollbar',
        display_name: 'Rollbar',
        brand_domain: 'rollbar.com',
        signals: null,
      },
      {
        tool_key: 'acme-errors',
        display_name: 'Acme Errors',
        brand_domain: 'acme.dev',
        signals: SSO_SIGNALS,
      },
    ],
    own_tool_key: 'acme-errors',
    competitor_tool_keys: ['sentry', 'rollbar'],
  };
}

const SIGNED_IN = {
  DEVTUNE_API_KEY: TARGET.apiKey,
  DEVTUNE_PROJECT_ID: TARGET.projectId,
  DEVTUNE_API_BASE_URL: TARGET.baseUrl,
};

/** A sandbox that completes every run. */
/** A completed `muse exec --json` turn, as a Muse Code run's transcript. */
const MUSE_TRANSCRIPT = `${JSON.stringify({ payload_type: 'run.terminal.completed', payload: { terminal: 'completed', text: 'Done.' } })}\n`;

function fakeProvider(transcript = '{"type":"result"}\n'): SandboxProvider {
  const box: Sandbox & { imageDigest(): Promise<string> } = {
    id: 'fake-container',
    async exec(command) {
      if (command.includes('/api/public/egress-ip'))
        return { exitCode: 0, stdout: '203.0.113.7\n', stderr: '' };
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async spawn() {},
    async writeFile() {},
    async readFile(path) {
      return (
        (
          {
            'meta.json': '{"exitCode":0,"wallSec":12.5}',
            'transcript.jsonl': transcript,
            'diff.patch': '+flags.init()\n',
          } as Record<string, string>
        )[path.split('/').at(-1)!] ?? null
      );
    },
    async destroy() {},
    imageDigest: async () => `sha256:${D('c')}`,
  };
  return { name: 'fake', create: async () => box, get: async () => box };
}

/** A signed-in machine with Muse Code installed and META_API_KEY set, whose sandbox runs a completed Muse turn. */
function museContext() {
  const run = context();
  run.ctx.io = fakeHost({
    commands: {
      claude: '2.1.322 (Claude Code)',
      muse: 'Muse Code 1.4.25 (1.4.25-R9361.1)',
    },
    env: {
      ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000',
      META_API_KEY: 'meta-key-0000000000',
      ...SIGNED_IN,
    },
  });
  run.ctx.docker!.provider = () => fakeProvider(MUSE_TRANSCRIPT);
  return run;
}

function context(env: Record<string, string> = SIGNED_IN) {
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
    stdinIsTerminal: true,
    docker: {
      version: async () => '29.9.2',
      platform: async () => 'linux/amd64',
      ...fakeImageDocker('linux/amd64'),
      provider: () => fakeProvider(),
    },
  };
  return { ctx, lines, errors };
}

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-link-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

const setupPath = (name: string) => join(repo, 'agentpicks', `${name}.yaml`);
const readYaml = (name: string) =>
  setupFileSchema.parse(parse(readFileSync(setupPath(name), 'utf8')));

/** Pulls every DevTune setup given into the repository. */
async function pulled(setups: unknown[]) {
  stubFetch({ [`GET ${SETUPS}`]: [setupList(setups)] });
  const { ctx } = context();
  expect(await main(['pull'], ctx)).toBe(0);
}

describe('signed-out setup commands', () => {
  it.each(['push', 'pull'])(
    '%s asks for sign-in without an upload-only flag',
    async (command) => {
      writeFileSync(
        setupPath('errors'),
        'from: error-tracking\nstacks: [nextjs]\n',
      );
      const calls = stubFetch({});
      const run = context({});
      expect(await main([command], run.ctx)).toBe(1);
      expect(run.errors).toEqual([
        "Pushing or pulling setups needs a DevTune sign-in or project API key: DEVTUNE_API_KEY isn't set, and no sign-in is saved here. Run agentpicks login, or set DEVTUNE_API_KEY to a project API key.",
      ]);
      expect(calls).toEqual([]);
    },
  );
});

describe('agentpicks pull', () => {
  it('never writes through a symbolic link at the setup path or the agentpicks directory', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'agentpicks-outside-'));
    const planted = join(outside, 'planted.yaml');
    const pull = async (args: string[]) => {
      stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
      const run = context();
      expect(await main(args, run.ctx)).not.toBe(0);
      return run.errors.join('\n');
    };
    try {
      // A dangling link where the setup's file would go.
      symlinkSync(planted, setupPath('add-feature-flags'));
      expect(await pull(['pull'])).toContain(
        'agentpicks/add-feature-flags.yaml is a symbolic link',
      );
      expect(existsSync(planted)).toBe(false);

      // --force with a link to a file that exists leaves the file as it was.
      writeFileSync(planted, 'keep\n');
      expect(await pull(['pull', '--force'])).toContain(
        'agentpicks/add-feature-flags.yaml is a symbolic link',
      );
      expect(readFileSync(planted, 'utf8')).toBe('keep\n');

      // The directory itself.
      rmSync(planted);
      rmSync(join(repo, 'agentpicks'), { recursive: true, force: true });
      symlinkSync(outside, join(repo, 'agentpicks'));
      expect(await pull(['pull'])).toContain('agentpicks is a symbolic link');
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it('writes each DevTune setup as a file that validate passes, linked by id and the digest it saw', async () => {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup(), copySetup()])] });
    const { ctx, lines, errors } = context();
    expect(await main(['pull'], ctx)).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toEqual([
      'Pulled DevTune setup add-feature-flags to agentpicks/add-feature-flags.yaml.',
      'Pulled DevTune setup error-tracking to agentpicks/error-tracking.yaml.',
    ]);
    const job = readYaml('add-feature-flags');
    expect(job).toEqual({
      id: JOB_ID,
      synced: { setup: D('a'), file: expect.stringMatching(/^[a-f0-9]{64}$/) },
      job: 'Add feature flags',
      requests: {
        add: 'Add feature flags to this app, and put a new checkout page behind one.',
        recommend: 'Recommend a feature flag service for this app.',
      },
      tools: {
        own: {
          key: 'acme-flags',
          name: 'Acme Flags',
          domain: 'acme.dev',
          signals: {
            packages: { npm: ['@acme/flags'] },
            configNames: ['ACME_FLAGS_KEY'],
          },
        },
        competitors: [
          {
            key: 'launchdarkly',
            name: 'LaunchDarkly',
            signals: { packages: { npm: ['launchdarkly-node-server-sdk'] } },
          },
        ],
      },
      stacks: ['nextjs'],
      agents: ['claude-code'],
    });
    expect(job.synced!.file).toBe(fileDigest(job));
    // An unedited copy is its template's job line, requests and every tool it measures by key.
    expect(readYaml('error-tracking')).toEqual({
      id: COPY_ID,
      synced: { setup: D('b'), file: expect.any(String) },
      from: 'error-tracking',
      ...templateContent('error-tracking'),
      tools: {
        own: 'sentry',
        others: CATEGORY_TOOLS['error-tracking']!.filter(
          (key) => key !== 'sentry',
        ),
      },
      stacks: ['nextjs'],
      agents: ['claude-code'],
    });

    const validate = context();
    expect(await main(['validate'], validate.ctx)).toBe(0);
    expect(validate.lines.at(-1)).toBe('2 of 2 setup files valid.');
  });

  it('leaves a file in sync alone, writes DevTune’s change, and replaces local changes only with --force', async () => {
    await pulled([jobSetup()]);
    const path = setupPath('add-feature-flags');

    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const same = context();
    expect(await main(['pull', 'add-feature-flags'], same.ctx)).toBe(0);
    expect(same.lines).toEqual([
      'agentpicks/add-feature-flags.yaml is in sync with DevTune.',
    ]);

    const changed = jobSetup(
      D('d'),
      'Add feature flags to this app, behind a settings page.',
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([changed])] });
    const devtune = context();
    expect(await main(['pull'], devtune.ctx)).toBe(0);
    expect(readYaml('add-feature-flags').requests?.add).toBe(
      'Add feature flags to this app, behind a settings page.',
    );
    expect(readYaml('add-feature-flags').synced?.setup).toBe(D('d'));

    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        'behind a settings page',
        'for beta users',
      ),
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([changed]), setupList([changed])],
    });
    const local = context();
    expect(await main(['pull', 'add-feature-flags'], local.ctx)).toBe(1);
    expect(local.errors).toEqual([
      "agentpicks/add-feature-flags.yaml has unpushed changes. Run agentpicks push add-feature-flags to push them, or pass --force to replace the setup file with DevTune's setup.",
    ]);
    expect(readFileSync(path, 'utf8')).toContain('for beta users');
    const forced = context();
    expect(
      await main(['pull', 'add-feature-flags', '--force'], forced.ctx),
    ).toBe(0);
    expect(readFileSync(path, 'utf8')).not.toContain('for beta users');
  });

  it('refuses an unlinked file in the way, and a file linked to a setup DevTune no longer has', async () => {
    writeFileSync(
      setupPath('add-feature-flags'),
      'from: error-tracking\nstacks: [nextjs]\n',
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const blocked = context();
    expect(await main(['pull'], blocked.ctx)).toBe(1);
    expect(blocked.errors).toEqual([
      "agentpicks/add-feature-flags.yaml isn't linked to DevTune setup add-feature-flags. Rename the setup file and run agentpicks pull again, or pass --force to replace it.",
    ]);

    // Linked to a copy of error-tracking that is gone, beside another copy the project still has.
    writeFileSync(
      setupPath('gone'),
      `id: 9f000000-0000-4000-8000-000000000000\nfrom: error-tracking\ntools: {own: sentry}\nstacks: [nextjs]\nagents: [claude-code]\n`,
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const orphan = context();
    expect(await main(['pull', 'gone'], orphan.ctx)).toBe(1);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const push = context();
    expect(await main(['push', 'gone'], push.ctx)).toBe(1);
    expect(push.errors).toEqual(orphan.errors);

    // The way out the refusal names saves the file as a new setup, not onto the copy the project still has.
    const NEW_ID = '1a000000-0000-4000-8000-000000000009';
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(NEW_ID, 'error-tracking-copy-2', D('c'))],
    });
    const added = context();
    expect(
      await main(suggestedCommand(orphan.errors.join('\n')), added.ctx),
      added.errors.join('\n'),
    ).toBe(0);
    const [saved] = calls.filter((call) => call.method === 'PUT');
    expect(JSON.parse(saved!.body!)).toMatchObject({ new_setup: true });
    expect(JSON.parse(saved!.body!)).not.toHaveProperty('setup');
    expect(readYaml('gone')).toMatchObject({
      id: NEW_ID,
      synced: { setup: D('c') },
    });
  });
});

describe('agentpicks push', () => {
  it('sends nothing for a file in sync, and saves a local change with the digest it saw, then records the new one', async () => {
    await pulled([jobSetup()]);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const same = context();
    expect(await main(['push', 'add-feature-flags'], same.ctx)).toBe(0);
    expect(same.lines).toEqual([
      'agentpicks/add-feature-flags.yaml is in sync with DevTune; nothing to push.',
    ]);

    const path = setupPath('add-feature-flags');
    writeFileSync(
      path,
      `# Our flags job\n${readFileSync(path, 'utf8').replace('checkout page', 'cart page')}`,
    );
    const after = jobSetup(
      D('e'),
      'Add feature flags to this app, and put a new cart page behind one.',
    );
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(JOB_ID, 'job-add-feature-flags', D('e'))],
    });
    const push = context();
    expect(await main(['push', 'add-feature-flags'], push.ctx)).toBe(0);
    expect(push.errors).toEqual([]);
    expect(push.lines).toEqual([
      'Pushed agentpicks/add-feature-flags.yaml to DevTune setup add-feature-flags.',
    ]);
    const body = JSON.parse(calls.find((c) => c.method === 'PUT')!.body!);
    expect(body).toEqual({
      job: 'Add feature flags',
      source_category_id: null,
      requests: {
        add: 'Add feature flags to this app, and put a new cart page behind one.',
        recommend: 'Recommend a feature flag service for this app.',
        hosted: null,
      },
      // What a file can't say is sent as DevTune holds it.
      building_blocks: { packages: { npm: ['unleash'] }, codePatterns: [] },
      tools: [
        {
          tool_key: 'acme-flags',
          display_name: 'Acme Flags',
          brand_domain: 'acme.dev',
          signals: FLAGS_SIGNALS,
        },
        {
          tool_key: 'launchdarkly',
          display_name: 'LaunchDarkly',
          brand_domain: null,
          signals: {
            packages: { npm: ['launchdarkly-node-server-sdk'] },
            configNames: [],
            importPatterns: [],
            brandDomains: [],
            dismissedYieldsTo: ['acme-flags'],
          },
        },
      ],
      own_tool_key: 'acme-flags',
      competitor_tool_keys: ['launchdarkly'],
      environment_ids: [NEXTJS.id],
      agent_models: [{ agent: 'claude_code', model: 'claude-opus-5-5' }],
      snapshot_digest: D('a'),
      setup: JOB_ID,
    });
    const text = readFileSync(path, 'utf8');
    expect(text).toMatch(/^# Our flags job\n/);
    expect(readYaml('add-feature-flags').synced?.setup).toBe(D('e'));

    stubFetch({ [`GET ${SETUPS}`]: [setupList([after])] });
    const list = context();
    await main(['list'], list.ctx);
    expect(list.lines[1]).toContain('both   in sync');
  });

  it('refuses a setup changed in DevTune since the file saw it, before sending and when DevTune refuses the digest', async () => {
    await pulled([jobSetup()]);
    const path = setupPath('add-feature-flags');
    writeFileSync(path, readFileSync(path, 'utf8').replace('checkout', 'cart'));
    const message =
      "The DevTune setup changed since agentpicks/add-feature-flags.yaml last saw it (setup_changed), so push didn't overwrite it. Run agentpicks pull add-feature-flags to take DevTune's version, then push again.";

    // Another save landed between this push's read and its write: DevTune refuses the stale digest.
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      [`PUT ${SETUPS}`]: [
        refused(
          409,
          'setup_changed',
          'The setup changed after it was read, so this save was not checked against it. Read the setup again and save.',
        ),
      ],
    });
    const raced = context();
    expect(await main(['push', 'add-feature-flags'], raced.ctx)).toBe(1);
    expect(raced.errors).toEqual([message]);
    expect(JSON.parse(calls.at(-1)!.body!).snapshot_digest).toBe(D('a'));
    expect(readYaml('add-feature-flags').synced?.setup).toBe(D('a'));

    // Read as changed, nothing is sent.
    const seen = stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup(D('d'))])],
    });
    const changed = context();
    expect(await main(['push'], changed.ctx)).toBe(1);
    expect(changed.errors).toEqual([
      'agentpicks/add-feature-flags.yaml and its DevTune setup both changed since the file last saw it (setup_changed). Copy your changes somewhere, run agentpicks pull add-feature-flags --force, apply them again, then push.',
    ]);
    expect(seen.map((c) => c.method)).toEqual(['GET']);
  });

  it('saves a new file as a new setup with a null digest and links it; a retry after a lost answer links the setup it made', async () => {
    const FLAGS = `job: Add feature flags
requests:
  add: Add feature flags to this app, and put a new checkout page behind one.
  recommend: Recommend a feature flag service for this app.
tools:
  own:
    key: acme-flags
    name: Acme Flags
    domain: acme.dev
    signals:
      packages:
        npm: ['@acme/flags']
      configNames: [ACME_FLAGS_KEY]
stacks: [nextjs]
agents: [claude-code]
`;
    writeFileSync(setupPath('flags'), FLAGS);
    const made = {
      ...jobSetup(),
      competitor_tool_keys: [],
      tools: [jobSetup().tools[0]],
      agent_models: [{ agent: 'claude_code', model: 'claude-sonnet-5-5' }],
    };
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(JOB_ID, 'job-add-feature-flags', D('a'))],
    });
    const first = context();
    expect(await main(['push', 'flags'], first.ctx)).toBe(0);
    expect(first.lines).toEqual([
      'Pushed agentpicks/flags.yaml to DevTune and linked it.',
    ]);
    const body = JSON.parse(calls.find((c) => c.method === 'PUT')!.body!);
    expect(body.snapshot_digest).toBeNull();
    expect(body).not.toHaveProperty('setup');
    expect(body.agent_models).toEqual([
      { agent: 'claude_code', model: 'claude-sonnet-5-5' },
    ]);
    expect(readYaml('flags')).toMatchObject({
      id: JOB_ID,
      synced: { setup: D('a') },
    });

    // The same push again, after its answer was lost: DevTune holds the job, so the null digest is refused.
    writeFileSync(setupPath('flags'), FLAGS);
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([made]), setupList([made])],
      [`PUT ${SETUPS}`]: [
        refused(409, 'setup_changed', 'The setup changed after it was read.'),
      ],
    });
    const retry = context();
    expect(await main(['push', 'flags'], retry.ctx)).toBe(0);
    expect(retry.lines).toEqual([
      'Linked agentpicks/flags.yaml to setup add-feature-flags, which DevTune already holds.',
    ]);
    expect(readYaml('flags').id).toBe(JOB_ID);

    // A retry whose file writes what the save fills in or normalises (empty signal lists, a domain's case,
    // a flag left false) still saves what DevTune holds, so it links too.
    const spelled = FLAGS.replace(
      'domain: acme.dev',
      'domain: Acme.DEV',
    ).replace(
      '      configNames: [ACME_FLAGS_KEY]\n',
      '      configNames: [ACME_FLAGS_KEY]\n      importPatterns: []\n      brandDomains: []\n      aliases: []\n',
    );
    expect(spelled).toContain('aliases: []');
    const defaulted = {
      ...made,
      tools: [
        {
          ...made.tools[0]!,
          signals: { ...FLAGS_SIGNALS, frameworkBuiltIn: false },
        },
      ],
    };
    writeFileSync(setupPath('flags'), spelled);
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([defaulted]), setupList([defaulted])],
      [`PUT ${SETUPS}`]: [
        refused(409, 'setup_changed', 'The setup changed after it was read.'),
      ],
    });
    const normalised = context();
    expect(await main(['push', 'flags'], normalised.ctx)).toBe(0);
    expect(normalised.errors).toEqual([]);
    expect(readYaml('flags').id).toBe(JOB_ID);

    // A retry whose stacks are listed in another order than DevTune holds them still links.
    const both = {
      ...made,
      environments: [
        NEXTJS,
        { id: 'e0000000-0000-4000-8000-000000000002', slug: 'express' },
      ],
    };
    writeFileSync(
      setupPath('flags'),
      FLAGS.replace('stacks: [nextjs]', 'stacks: [express, nextjs]'),
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([both]), setupList([both])],
      [`PUT ${SETUPS}`]: [
        refused(409, 'setup_changed', 'The setup changed after it was read.'),
      ],
    });
    const reordered = context();
    expect(
      await main(['push', 'flags'], reordered.ctx),
      reordered.errors.join('\n'),
    ).toBe(0);
    expect(readYaml('flags').id).toBe(JOB_ID);

    // A different file with that job line isn't linked to it: push says to push it with --link.
    writeFileSync(
      setupPath('flags'),
      FLAGS.replace('checkout page', 'cart page'),
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([made]), setupList([made])],
      [`PUT ${SETUPS}`]: [
        refused(409, 'setup_changed', 'The setup changed after it was read.'),
      ],
    });
    const other = context();
    expect(await main(['push', 'flags'], other.ctx)).toBe(1);
    expect(other.errors).toEqual([
      `DevTune already has a setup for this job: add-feature-flags, which this setup file isn't linked to. Run agentpicks push flags --link --setup ${JOB_ID} to replace that setup with this setup file and link them.`,
    ]);
  });

  it('push --link names only the fields its save changes, not a check’s files or agents the save keeps', async () => {
    const held = {
      ...copySetup(),
      agent_models: [
        { agent: 'claude_code', model: 'claude-sonnet-5-5' },
        { agent: 'codex', model: 'gpt-6.1-sol' },
      ],
      check: {
        default: true,
        command: 'npm run check',
        timeout: null,
        files: ['package.json'],
      },
    };
    writeFileSync(
      setupPath('errors'),
      'from: error-tracking\ntools: {own: sentry}\nstacks: [nextjs]\nagents: [codex, claude-code]\ncheck:\n  command: npm test\n',
    );
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([held])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const linked = context();
    expect(
      await main(['push', 'errors', '--link'], linked.ctx),
      linked.errors.join('\n'),
    ).toBe(0);
    expect(linked.lines.slice(0, 2)).toEqual([
      'Saving agentpicks/errors.yaml onto DevTune setup error-tracking changes check.command.',
      'Pushed agentpicks/errors.yaml to DevTune setup error-tracking and linked it.',
    ]);
    const [saved] = calls
      .filter((call) => call.method === 'PUT')
      .map((call) => JSON.parse(call.body!));
    expect(saved.check).toEqual({
      default: true,
      command: 'npm test',
      timeout: null,
    });
  });

  it('refuses a file without agents or a detectable stack with the --link hint, and push --link keeps what DevTune holds for them', async () => {
    const held = {
      ...copySetup(),
      agent_models: [{ agent: 'codex', model: 'gpt-6.1-sol' }],
    };
    writeFileSync(
      setupPath('errors'),
      'from: error-tracking\nrequests:\n  use: Add Sentry to this app.\ntools: {own: sentry}\nrepo: .\n',
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const push = context();
    expect(await main(['push', 'errors'], push.ctx)).toBe(1);
    expect(push.errors).toHaveLength(1);
    expect(push.errors[0]).toContain('error-tracking');
    expect(suggestedCommands(push.errors[0]!)).toEqual([
      ['push', 'errors', '--link', '--setup', COPY_ID],
      ['push', 'errors', '--new'],
    ]);

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([held])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const linked = context();
    expect(
      await main(['push', 'errors', '--link'], linked.ctx),
      linked.errors.join('\n'),
    ).toBe(0);
    expect(linked.lines[0]).toBe(
      'Saving agentpicks/errors.yaml onto DevTune setup error-tracking changes requests.use.',
    );
    expect(
      JSON.parse(calls.find((c) => c.method === 'PUT')!.body!),
    ).toMatchObject({
      setup: COPY_ID,
      agent_models: [{ agent: 'codex', model: 'gpt-6.1-sol' }],
      environment_ids: [NEXTJS.id],
    });
  });

  it('push --link names every field a save in the job shape changes, beside the tool it adds', async () => {
    writeFileSync(
      setupPath('errors'),
      `from: error-tracking
requests:
  use: Add Acme Errors to this app.
tools:
  own:
    key: acme-errors
    name: Acme Errors
    signals:
      packages:
        npm: ['@acme/errors']
stacks: [nextjs]
agents: [claude-code]
`,
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const linked = context();
    expect(
      await main(['push', 'errors', '--link'], linked.ctx),
      linked.errors.join('\n'),
    ).toBe(0);
    expect(linked.lines[0]).toBe(
      'Saving agentpicks/errors.yaml onto DevTune setup error-tracking changes tools.own, tools, requests.use.',
    );
  });

  it.each([
    [
      'clears the files of a check it leaves out',
      '',
      { command: 'npm run check', files: ['package.json'] },
      'check.command, check.files',
    ],
    [
      'links without saving for files: [] against none',
      'check:\n  command: npm test\n  files: []\n',
      { command: 'npm test', files: [] },
      null,
    ],
  ])('push --link %s', async (_case, check, heldCheck, changed) => {
    const held = {
      ...copySetup(),
      requests: { ...copySetup().requests, use: 'Add Sentry to this app.' },
      check: { default: true, timeout: null, ...heldCheck },
    };
    writeFileSync(
      setupPath('errors'),
      `from: error-tracking\nrequests:\n  use: Add Sentry to this app.\ntools: {own: sentry}\nstacks: [nextjs]\nagents: [claude-code]\n${check}`,
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([held])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const linked = context();
    expect(
      await main(['push', 'errors', '--link'], linked.ctx),
      linked.errors.join('\n'),
    ).toBe(0);
    expect(linked.lines[0]).toBe(
      changed
        ? `Saving agentpicks/errors.yaml onto DevTune setup error-tracking changes ${changed}.`
        : 'Linked agentpicks/errors.yaml to setup error-tracking, which DevTune already holds.',
    );
  });

  it('saves a new template setup by template in the job shape, and names what DevTune refuses', async () => {
    writeFileSync(
      setupPath('errors'),
      'from: error-tracking\ntools: {own: sentry}\nstacks: [nextjs]\nagents: [codex]\n',
    );
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('b'))],
    });
    const { ctx } = context();
    expect(await main(['push', 'errors'], ctx)).toBe(0);
    // A new copy sends its job line, every request and every tool the file holds, the template's filled in included.
    expect(JSON.parse(calls.find((c) => c.method === 'PUT')!.body!)).toEqual({
      job: ERRORS.name,
      template: 'error-tracking',
      requests: Object.fromEntries(
        ERRORS.prompts.map((prompt) => [prompt.intent, prompt.text]),
      ),
      tools: CATEGORY_TOOLS['error-tracking']!.map((tool_key) => ({
        tool_key,
      })),
      own_tool_key: 'sentry',
      competitor_tool_keys: [],
      environment_ids: [NEXTJS.id],
      agent_models: [{ agent: 'codex', model: 'gpt-6.2-sol' }],
      snapshot_digest: null,
    });

    writeFileSync(
      setupPath('errors'),
      'from: error-tracking\nrequests:\n  add: Add error tracking to this app and its workers.\nstacks: [nextjs]\nagents: [codex]\n',
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [
        refused(
          400,
          'names_tool',
          "Requests can't name a tool you're testing. Describe the job instead.",
        ),
      ],
    });
    const refusedPush = context();
    await expect(main(['push', 'errors'], refusedPush.ctx)).resolves.toBe(1);
    expect(refusedPush.errors).toEqual([
      "Requests can't name a tool you're testing. Describe the job instead.",
    ]);
  });

  it("pushes a category file's own tool, links it in sync and leaves it alone on pull", async () => {
    writeFileSync(
      setupPath('errors'),
      `from: error-tracking
tools:
  own:
    key: acme-errors
    name: Acme Errors
    signals:
      packages:
        npm: ['@acme/errors']
stacks: [nextjs]
agents: [codex]
`,
    );
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('b'))],
    });
    const push = context();
    expect(
      await main(['push', 'errors'], push.ctx),
      push.errors.join('\n'),
    ).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${SETUPS}`,
      `PUT ${SETUPS}`,
    ]);
    expect(JSON.parse(calls.at(-1)!.body!)).toMatchObject({
      job: ERRORS.name,
      template: 'error-tracking',
      own_tool_key: 'acme-errors',
      snapshot_digest: null,
      tools: expect.arrayContaining([
        { tool_key: 'sentry' },
        {
          tool_key: 'acme-errors',
          display_name: 'Acme Errors',
          brand_domain: null,
          signals: {
            packages: { npm: ['@acme/errors'] },
            configNames: [],
            importPatterns: [],
            brandDomains: [],
          },
        },
      ]),
    });
    expect(readYaml('errors')).toMatchObject({
      id: COPY_ID,
      synced: { setup: D('b'), file: expect.stringMatching(/^[0-9a-f]{64}$/) },
    });
    // The copy holds what the save sent: the file's own tool and every other tool of the template.
    const sent = JSON.parse(calls.at(-1)!.body!) as {
      tools: { tool_key: string }[];
    };
    const saved = {
      ...copySetup(),
      own_tool_key: 'acme-errors',
      tools: [
        ...sent.tools
          .filter((tool) => tool.tool_key !== 'acme-errors')
          .map((tool) => ({
            tool_key: tool.tool_key,
            display_name: tool.tool_key,
            brand_domain: null,
            signals: null,
          })),
        {
          tool_key: 'acme-errors',
          display_name: 'Acme Errors',
          brand_domain: null,
          signals: {
            packages: { npm: ['@acme/errors'] },
            configNames: [],
            importPatterns: [],
            brandDomains: [],
          },
        },
      ],
      agent_models: [{ agent: 'codex', model: 'gpt-6.1-sol' }],
    };
    // Push wrote the job line and requests the file left to its template; pull writes a copy without them.
    const mapped = devtuneSetupFile(saved);
    const { job: _job, requests: _requests, ...pushed } = readYaml('errors');
    expect('file' in mapped && fileDigest(mapped.file)).toBe(
      fileDigest(pushed),
    );
    const linked = readFileSync(setupPath('errors'), 'utf8');
    const reads = stubFetch({
      [`GET ${SETUPS}`]: [setupList([saved]), setupList([saved])],
    });
    const list = context();
    expect(await main(['list'], list.ctx)).toBe(0);
    expect(list.lines.join('\n')).toContain('in sync');
    expect(await main(['pull', 'errors'], context().ctx)).toBe(0);
    expect(readFileSync(setupPath('errors'), 'utf8')).toBe(linked);
    expect(reads.every((c) => c.method === 'GET')).toBe(true);
  });

  it("saves edits to a copy's full tool entry and adds another catalogue tool in the job shape", async () => {
    await pulled([ownToolCopy()]);
    const path = setupPath('error-tracking-setup');
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        'ACME_ERRORS_KEY',
        'ACME_ERRORS_TOKEN',
      ),
    );
    const linked = stubFetch({
      [`GET ${SETUPS}`]: [setupList([ownToolCopy()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('e'))],
    });
    const edited = context();
    expect(
      await main(['push', 'error-tracking-setup'], edited.ctx),
      edited.errors.join('\n'),
    ).toBe(0);
    expect(JSON.parse(linked.at(-1)!.body!)).toMatchObject({
      setup: COPY_ID,
      snapshot_digest: D('b'),
      requests: { hosted: null },
      tools: expect.arrayContaining([
        expect.objectContaining({
          tool_key: 'acme-errors',
          signals: expect.objectContaining({
            configNames: ['ACME_ERRORS_TOKEN'],
          }),
        }),
      ]),
    });

    await pulled([ownToolCopy()]);
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('- rollbar', '- clerk'),
    );
    const byKey = stubFetch({
      [`GET ${SETUPS}`]: [setupList([ownToolCopy()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('e'))],
    });
    const keyed = context();
    expect(
      await main(['push', 'error-tracking-setup'], keyed.ctx),
      keyed.errors.join('\n'),
    ).toBe(0);
    expect(JSON.parse(byKey.at(-1)!.body!)).toMatchObject({
      source_category_id: 'c0000000-0000-4000-8000-000000000001',
      competitor_tool_keys: ['sentry', 'clerk'],
      tools: expect.arrayContaining([{ tool_key: 'clerk' }]),
      snapshot_digest: D('b'),
    });
  });

  it("keeps a copy's left-out request through pull and push, and deleting an override or null goes back to the category's", async () => {
    await pulled([ownToolCopy()]);
    expect(readYaml('error-tracking-setup')).toMatchObject({
      job: ERRORS.name,
      requests: {
        add: ERRORS.prompts[0].text,
        recommend: ERRORS.prompts[1].text,
        hosted: null,
      },
    });
    const path = setupPath('error-tracking-setup');

    // A change elsewhere saves the copy with the left-out request left out, not the template's.
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('- claude-code', '- codex'),
    );
    const kept = stubFetch({
      [`GET ${SETUPS}`]: [setupList([ownToolCopy()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('e'))],
    });
    const keptPush = context();
    expect(await main(['push', 'error-tracking-setup'], keptPush.ctx)).toBe(0);
    expect(JSON.parse(kept.at(-1)!.body!).requests).toEqual({
      add: ERRORS.prompts[0].text,
      recommend: ERRORS.prompts[1].text,
      hosted: null,
    });
    // pull wrote the job line and every request, so push has nothing to fill.
    expect(keptPush.lines.join('\n')).not.toContain('Wrote');
    expect(readYaml('error-tracking-setup')).toMatchObject({
      from: 'error-tracking',
      job: ERRORS.name,
      requests: {
        add: ERRORS.prompts[0].text,
        recommend: ERRORS.prompts[1].text,
        hosted: null,
      },
    });

    // Deleting the null asks the category's hosted request again.
    const omitted = ownToolCopy(D('e'));
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace('  hosted: null\n', ''),
    );
    expect(readYaml('error-tracking-setup').requests).not.toHaveProperty(
      'hosted',
    );
    const revived = stubFetch({
      [`GET ${SETUPS}`]: [setupList([omitted])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('f'))],
    });
    expect(await main(['push', 'error-tracking-setup'], context().ctx)).toBe(0);
    expect(JSON.parse(revived.at(-1)!.body!).requests).toMatchObject({
      hosted: ERRORS.prompts.find((p) => p.intent === 'hosted')!.text,
    });
  });
});

describe('agentpicks run, linked to DevTune', () => {
  function uploadReplies(runs: number) {
    return {
      [`POST ${UPLOADS}`]: Array.from({ length: runs }, () =>
        created('0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21', [], {}),
      ),
      [`POST ${UPLOADS}/0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21/complete`]:
        Array.from({ length: runs }, () =>
          completed('0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21'),
        ),
    };
  }
  const uploadedCategory = (calls: ReturnType<typeof stubFetch>) =>
    calls
      .filter((c) => c.method === 'POST' && c.url === UPLOADS)
      .map((c) => JSON.parse(c.body!).request.category);

  describe('Muse Code, local-only where DevTune leaves it out, and saved on Muse Spark Open where DevTune offers it', () => {
    /** The agents the catalogue of a deployment whose hosted tests don't offer Muse Code leaves out. */
    const LOCAL = ['muse_code'];
    const saves = (calls: ReturnType<typeof stubFetch>) =>
      calls.filter((c) => c.method === 'PUT');
    const init = async (agents: string) => {
      const { ctx, errors } = museContext();
      expect(
        await main(
          [
            'init',
            '--category',
            'error-tracking',
            '--tool',
            'sentry',
            '--competitors',
            'bugsnag',
            '--stack',
            'nextjs',
            '--agent',
            agents,
            '--runs',
            '1',
            '--use',
            'none',
            '--name',
            'errors',
            '--yes',
          ],
          ctx,
        ),
        errors.join('\n'),
      ).toBe(0);
    };
    /** Pushes the file DevTune holds no setup for, as DevTune saves it; the agent pairs sent and what push said. */
    const firstPush = async () => {
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([], LOCAL)],
        [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('b'))],
      });
      const push = context();
      expect(await main(['push', 'errors'], push.ctx)).toBe(0);
      expect(push.errors).toEqual([]);
      const [save] = saves(calls);
      return { sent: JSON.parse(save!.body!).agent_models, lines: push.lines };
    };

    it('keeps muse-code in the file when a pull rewrites it after DevTune changed', async () => {
      await init('muse,claude');
      await firstPush();
      stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup(D('c'))], LOCAL)] });
      const pull = context();
      expect(await main(['pull', 'errors'], pull.ctx)).toBe(0);
      expect(readYaml('errors').agents).toEqual(['claude-code', 'muse-code']);
    });
  });

  it('refuses a DevTune setup by name that asks its own add request before any sandbox, saying to pull it', async () => {
    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const { ctx, errors } = context();
    let sandboxes = 0;
    ctx.docker!.provider = () => {
      sandboxes++;
      return fakeProvider();
    };
    expect(
      await main(['run', 'add-feature-flags', '--stack', 'nextjs'], ctx),
    ).toBe(1);
    expect(errors).toEqual([
      'DevTune setup add-feature-flags asks its own add request, which agentpicks runs only from a setup file. Run agentpicks pull add-feature-flags to write a setup file, then run that file; commit it for a workflow to run.',
    ]);
    expect(sandboxes).toBe(0);
    expect(uploadedCategory(calls)).toEqual([]);
    expect(existsSync(join(repo, 'agentpicks-runs'))).toBe(false);
  });

  it('runs a pulled DevTune job measuring a catalogue tool, recording the tool its run has no signals for', async () => {
    const job = jobSetup();
    const posthog = {
      ...job,
      tools: [
        job.tools[0]!,
        {
          tool_key: 'posthog',
          display_name: 'PostHog',
          brand_domain: 'posthog.com',
          signals: null,
        },
      ],
      competitor_tool_keys: ['posthog'],
    };
    stubFetch({
      [`GET ${SETUPS}`]: [
        setupList([posthog]),
        setupList([posthog]),
        setupList([posthog]),
      ],
      ...uploadReplies(1),
    });
    const pulled = context();
    expect(await main(['pull', 'add-feature-flags'], pulled.ctx)).toBe(0);
    const { ctx, errors } = context();
    expect(
      await main(['run', 'add-feature-flags', '--stack', 'nextjs'], ctx),
    ).toBe(0);
    expect(errors).toEqual([]);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const manifest = JSON.parse(
      readFileSync(join(repo, 'agentpicks-runs', id!, 'manifest.json'), 'utf8'),
    );
    expect(manifest.setup).toMatchObject({
      name: 'add-feature-flags',
      id: JOB_ID,
      unrecognised: ['posthog'],
    });
  });

  it('lists, pulls, runs and pushes back in sync a job whose competitor is known only by name, aliases and domain', async () => {
    const job = jobSetup();
    const nameOnly = {
      ...job,
      tools: [
        job.tools[0]!,
        {
          tool_key: 'cloudflare-bot-analytics',
          display_name: 'Cloudflare Bot Analytics',
          brand_domain: 'cloudflare.com',
          signals: {
            packages: {},
            configNames: [],
            importPatterns: [],
            brandDomains: ['cloudflare.com'],
            aliases: ['CF Bot Analytics'],
          },
        },
      ],
      competitor_tool_keys: ['cloudflare-bot-analytics'],
    };
    stubFetch({ [`GET ${SETUPS}`]: [setupList([nameOnly])] });
    const listed = context();
    expect(await main(['list'], listed.ctx)).toBe(0);
    expect(listed.lines[1]).toBe(
      'add-feature-flags  DevTune  -     Add feature flags  -     nextjs  claude-code  1',
    );

    stubFetch({
      [`GET ${SETUPS}`]: [
        setupList([nameOnly]),
        setupList([nameOnly]),
        setupList([nameOnly]),
      ],
      ...uploadReplies(1),
    });
    const pulled = context();
    expect(await main(['pull', 'add-feature-flags'], pulled.ctx)).toBe(0);
    expect(readYaml('add-feature-flags').tools?.competitors).toEqual([
      {
        key: 'cloudflare-bot-analytics',
        name: 'Cloudflare Bot Analytics',
        domain: 'cloudflare.com',
        signals: {
          brandDomains: ['cloudflare.com'],
          aliases: ['CF Bot Analytics'],
        },
      },
    ]);
    const run = context();
    expect(
      await main(['run', 'add-feature-flags', '--stack', 'nextjs'], run.ctx),
    ).toBe(0);
    expect(run.errors).toEqual([]);

    stubFetch({ [`GET ${SETUPS}`]: [setupList([nameOnly])] });
    const push = context();
    expect(await main(['push', 'add-feature-flags'], push.ctx)).toBe(0);
    expect(push.lines).toEqual([
      'agentpicks/add-feature-flags.yaml is in sync with DevTune; nothing to push.',
    ]);
  });

  it('uploads a linked custom file under its DevTune setup, and an unlinked category setup as its category', async () => {
    await pulled([jobSetup()]);
    const linked = stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      ...uploadReplies(1),
    });
    const run = context();
    expect(await main(['run', 'add-feature-flags'], run.ctx)).toBe(0);
    expect(uploadedCategory(linked)).toEqual(['job-add-feature-flags']);

    writeFileSync(
      setupPath('errors'),
      'from: error-tracking\nstacks: [nextjs]\n',
    );
    const plain = stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      ...uploadReplies(1),
    });
    const category = context();
    expect(await main(['run', 'errors'], category.ctx)).toBe(0);
    expect(uploadedCategory(plain)).toEqual(['error-tracking']);
    expect(category.lines.join('\n')).not.toContain('--link');
  });

  it('names push --link wherever a file meets the setup of its category it isn’t linked to, and each push --link named saves the file onto that setup and links them', async () => {
    const held = {
      ...copySetup(),
      check: { default: true, command: null, timeout: null, files: [] },
    };
    writeFileSync(
      setupPath('error-tracking'),
      `from: error-tracking
requests:
  use: Add Sentry to this app, and report its errors to Sentry.
tools: {own: sentry}
stacks: [nextjs]
agents: [claude-code]
check:
  command: npm test
  files: [package.json]
`,
    );
    const unlinked = readFileSync(setupPath('error-tracking'), 'utf8');

    const refusedPush = stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const push = context();
    expect(await main(['push', 'error-tracking'], push.ctx)).toBe(1);
    expect(refusedPush.filter((call) => call.method === 'PUT')).toEqual([]);

    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const pull = context();
    expect(await main(['pull', 'error-tracking'], pull.ctx)).toBe(1);

    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const use = context();
    expect(
      await main(['run', 'error-tracking', '--only', 'use'], use.ctx),
    ).toBe(1);

    const sent = stubFetch({
      [`GET ${SETUPS}`]: [setupList([held])],
      ...uploadReplies(1),
    });
    const add = context();
    expect(await main(['run', 'error-tracking'], add.ctx)).toBe(0);
    expect(uploadedCategory(sent)).toEqual(['error-tracking']);

    stubFetch({});
    const kept = context();
    expect(
      await main(
        ['run', 'error-tracking', '--only', 'use', '--no-check', '--no-upload'],
        kept.ctx,
      ),
      kept.errors.join('\n'),
    ).toBe(0);
    const dir = readdirSync(join(repo, 'agentpicks-runs'))
      .map((name) => join(repo, 'agentpicks-runs', name))
      .find(
        (each) =>
          existsSync(join(each, 'manifest.json')) &&
          JSON.parse(readFileSync(join(each, 'manifest.json'), 'utf8')).request
            .intent === 'use',
      )!;
    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const upload = context();
    expect(await main(['upload', dir], upload.ctx)).toBe(1);

    // An add run kept on this machine records what it tested; the one uploaded as it ran doesn't.
    stubFetch({});
    const keptAdd = context();
    expect(
      await main(['run', 'error-tracking', '--no-upload'], keptAdd.ctx),
    ).toBe(0);
    const addRuns = readdirSync(join(repo, 'agentpicks-runs'))
      .map((name) => join(repo, 'agentpicks-runs', name))
      .filter(
        (each) =>
          existsSync(join(each, 'manifest.json')) &&
          JSON.parse(readFileSync(join(each, 'manifest.json'), 'utf8')).request
            .intent === 'add',
      );
    const asked = (each: string) =>
      JSON.parse(readFileSync(join(each, 'manifest.json'), 'utf8')).setup.asked;
    const addRun = addRuns.find((each) => !asked(each))!;
    const keptAddRun = addRuns.find(asked)!;
    const again = stubFetch({
      [`GET ${SETUPS}`]: [setupList([held])],
      ...uploadReplies(1),
    });
    const addUpload = context();
    expect(await main(['upload', addRun], addUpload.ctx)).toBe(0);
    expect(uploadedCategory(again)).toEqual(['error-tracking']);

    // Each refusal's push --link, run from the unlinked file, saves it onto that setup and links them.
    for (const said of [
      push.errors,
      pull.errors,
      use.errors,
      add.lines,
      upload.errors,
      addUpload.lines,
    ]) {
      writeFileSync(setupPath('error-tracking'), unlinked);
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([held])],
        [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
      });
      const linked = context();
      expect(
        await main(suggestedCommand(said.join('\n')), linked.ctx),
        linked.errors.join('\n'),
      ).toBe(0);
      expect(
        calls
          .filter((call) => call.method === 'PUT')
          .map((call) => JSON.parse(call.body!)),
      ).toMatchObject([
        {
          setup: COPY_ID,
          snapshot_digest: D('b'),
          requests: {
            use: 'Add Sentry to this app, and report its errors to Sentry.',
          },
          check: {
            default: true,
            command: 'npm test',
            files: ['package.json'],
          },
        },
      ]);
      expect(readYaml('error-tracking')).toMatchObject({
        id: COPY_ID,
        synced: { setup: D('c') },
      });
    }

    // Linked now, the kept use run uploads under the setup.
    const filed = stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...held, snapshot_digest: D('c') }])],
      ...uploadReplies(1),
    });
    const later = context();
    expect(
      await main(['upload', dir], later.ctx),
      later.errors.join('\n'),
    ).toBe(0);
    expect(uploadedCategory(filed)).toEqual(['error-tracking-copy']);

    // Linked now, the kept add run uploads under the setup too.
    const keptFiled = stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...held, snapshot_digest: D('c') }])],
      ...uploadReplies(1),
    });
    const keptUpload = context();
    expect(await main(['upload', keptAddRun], keptUpload.ctx)).toBe(0);
    expect(keptUpload.lines.join('\n')).not.toContain('template');
    expect(uploadedCategory(keptFiled)).toEqual(['error-tracking-copy']);

    // An add run uploaded as it ran, or one whose file now tests other tools, uploads as its category, and says it
    // bypasses the setup.
    const linkedFile = readFileSync(setupPath('error-tracking'), 'utf8');
    writeFileSync(
      setupPath('error-tracking'),
      linkedFile.replace('own: sentry', 'own: rollbar'),
    );
    const edited = stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...held, snapshot_digest: D('c') }])],
      ...uploadReplies(1),
    });
    const editedUpload = context();
    expect(await main(['upload', keptAddRun], editedUpload.ctx)).toBe(0);
    const editedBypass = editedUpload.lines.filter((line) =>
      line.includes('error-tracking'),
    );
    expect(editedBypass).toHaveLength(1);
    expectNamesRun(editedBypass[0], keptAddRun);
    expect(uploadedCategory(edited)).toEqual(['error-tracking']);
    writeFileSync(setupPath('error-tracking'), linkedFile);
    const bypassed = stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...held, snapshot_digest: D('c') }])],
      ...uploadReplies(1),
    });
    const linkedUpload = context();
    expect(await main(['upload', addRun], linkedUpload.ctx)).toBe(0);
    const bypassing = linkedUpload.lines.filter((line) =>
      line.includes('error-tracking'),
    );
    expect(bypassing).toHaveLength(1);
    expectNamesRun(bypassing[0], addRun);
    expect(uploadedCategory(bypassed)).toEqual(['error-tracking']);
  });

  it('refuses a linked file DevTune changed since its pull before Docker, saying to pull, with only the read linking makes', async () => {
    await pulled([jobSetup()]);
    const pulls = [
      "agentpicks/add-feature-flags.yaml's DevTune setup changed since the setup file last saw it, so its runs would ask what DevTune no longer holds. Run agentpicks pull add-feature-flags, then run it again, or pass --no-upload to keep bundles on this machine.",
      'agentpicks/add-feature-flags.yaml and its DevTune setup both changed since the setup file last saw it, so its runs would ask what DevTune no longer holds. Copy your changes somewhere, run agentpicks pull add-feature-flags --force, apply them again, push, then run it again, or pass --no-upload to keep bundles on this machine.',
    ];
    // DevTune changed; then both changed once the file is edited too.
    for (const edit of [false, true]) {
      if (edit) {
        const path = setupPath('add-feature-flags');
        writeFileSync(
          path,
          readFileSync(path, 'utf8').replace('checkout', 'cart'),
        );
      }
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([jobSetup(D('d'))])],
      });
      const run = context();
      expect(await main(['run', 'add-feature-flags'], run.ctx)).toBe(1);
      expect(run.errors).toEqual([pulls[Number(edit)]]);
      expect(calls.map((c) => c.method)).toEqual(['GET']);
    }
    expect(() => readdirSync(join(repo, 'agentpicks-runs'))).toThrow();
  });

  it('refuses a linked file with changes not pushed before Docker, and with --no-upload, its bundle at upload until they are pushed', async () => {
    await pulled([jobSetup()]);
    const path = setupPath('add-feature-flags');
    writeFileSync(path, readFileSync(path, 'utf8').replace('checkout', 'cart'));
    const message =
      "agentpicks/add-feature-flags.yaml has unpushed changes to its DevTune setup, so its runs would ask what DevTune doesn't hold. Run agentpicks push add-feature-flags, then run it again, or pass --no-upload to keep bundles on this machine.";

    const read = stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const run = context();
    expect(await main(['run', 'add-feature-flags'], run.ctx)).toBe(1);
    expect(run.errors).toEqual([message]);
    expect(read.map((c) => c.method)).toEqual(['GET']);
    expect(() => readdirSync(join(repo, 'agentpicks-runs'))).toThrow();

    stubFetch({});
    const local = context();
    expect(
      await main(['run', 'add-feature-flags', '--no-upload'], local.ctx),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const dir = join(repo, 'agentpicks-runs', id!);
    expect(
      JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).setup,
    ).toMatchObject({ id: JOB_ID, unpushed: true });

    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const upload = context();
    expect(await main(['upload', dir], upload.ctx)).toBe(1);
    expect(upload.errors).toHaveLength(1);
    expectNamesRun(upload.errors[0], dir);
    expect(suggestedCommand(upload.errors[0]!)).toEqual([
      'push',
      'add-feature-flags',
    ]);
    expect(calls).toEqual([]);

    // Once a push saves what the run asked, the same bundle files under the setup.
    const pushed = jobSetup(
      D('c'),
      'Add feature flags to this app, and put a new cart page behind one.',
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(JOB_ID, 'job-add-feature-flags', D('c'))],
    });
    expect(await main(['push', 'add-feature-flags'], context().ctx)).toBe(0);
    const sent = stubFetch({
      [`GET ${SETUPS}`]: [setupList([pushed])],
      ...uploadReplies(1),
    });
    const after = context();
    expect(await main(['upload', dir], after.ctx)).toBe(0);
    expect(after.errors).toEqual([]);
    expect(uploadedCategory(sent)).toEqual(['job-add-feature-flags']);
  });

  it('runs a category file adding its own tool after push and uploads its earlier kept bundle under the copy', async () => {
    writeFileSync(
      setupPath('errors'),
      `from: error-tracking
tools:
  own:
    key: acme-errors
    name: Acme Errors
    signals:
      packages:
        npm: ['@acme/errors']
stacks: [nextjs]
agents: [claude-code]
`,
    );
    const untouched = stubFetch({});
    const before = context();
    let sandboxes = 0;
    before.ctx.docker!.provider = () => {
      sandboxes++;
      return fakeProvider();
    };
    expect(await main(['run', 'errors'], before.ctx)).toBe(1);
    expect(before.errors.join('\n')).toContain(
      'Run agentpicks push errors first',
    );
    expect(before.errors.join('\n')).not.toContain("push can't save tools");
    expect(sandboxes).toBe(0);
    untouched.length = 0;
    const local = context();
    expect(
      await main(['run', 'errors', '--no-upload'], local.ctx),
      local.errors.join('\n'),
    ).toBe(0);
    expect(untouched).toEqual([]);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const dir = join(repo, 'agentpicks-runs', id!);
    expect(
      JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).setup,
    ).toMatchObject({
      id: null,
      asked: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('b'))],
    });
    expect(await main(['push', 'errors'], context().ctx)).toBe(0);
    const copy = { ...ownToolCopy(), requests: copySetup().requests };
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copy]), setupList([copy])],
      ...uploadReplies(2),
    });
    const run = context();
    expect(await main(['run', 'errors'], run.ctx), run.errors.join('\n')).toBe(
      0,
    );
    const upload = context();
    expect(
      await main(['upload', dir], upload.ctx),
      upload.errors.join('\n'),
    ).toBe(0);
    expect(uploadedCategory(calls)).toEqual([
      'error-tracking-copy',
      'error-tracking-copy',
    ]);
  });

  it('uploads a custom setup run signed out with --no-upload once a push saves what it tested, and only that', async () => {
    writeFileSync(
      setupPath('add-feature-flags'),
      `job: Add feature flags
requests:
  add: Add feature flags to this app, and put a new checkout page behind one.
tools:
  own:
    key: acme-flags
    name: Acme Flags
    domain: acme.dev
    signals:
      packages:
        npm: ['@acme/flags']
      configNames: [ACME_FLAGS_KEY]
stacks: [nextjs]
agents: [claude-code]
`,
    );
    // No DevTune account: the run and its results need no sign-in and read nothing from DevTune.
    const offline = stubFetch({});
    const local = context({});
    expect(
      await main(['run', 'add-feature-flags', '--no-upload'], local.ctx),
      local.errors.join('\n'),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const dir = join(repo, 'agentpicks-runs', id!);
    expect(
      JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).setup,
    ).toMatchObject({
      id: null,
      asked: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(offline).toEqual([]);

    const early = context({});
    expect(await main(['upload', dir], early.ctx)).toBe(1);
    expect(early.errors).toHaveLength(1);
    expect(early.errors[0]).toMatch(/^Uploading needs a DevTune sign-in/);

    // A bundle's path is read only inside this repository, and its name only in the agentpicks folder, wherever it
    // came from.
    const manifestPath = join(dir, 'manifest.json');
    const manifest = readFileSync(manifestPath, 'utf8');
    const crafted = JSON.parse(manifest);
    crafted.setup.name = '/dev/zero';
    crafted.setup.path = '/dev/zero';
    writeFileSync(manifestPath, JSON.stringify(crafted));
    const elsewhere = context();
    expect(await main(['upload', dir], elsewhere.ctx)).toBe(1);
    expect(elsewhere.errors).toHaveLength(1);
    expectNamesRun(elsewhere.errors[0], dir);
    expect(elsewhere.errors[0]).toContain('/dev/zero');
    writeFileSync(manifestPath, manifest);

    // Signed up: push needs the recommend request a run doesn't, and the bundle still files under the setup it made.
    const path = setupPath('add-feature-flags');
    writeFileSync(
      path,
      readFileSync(path, 'utf8').replace(
        'tools:',
        '  recommend: Recommend a feature flag service for this app.\ntools:',
      ),
    );
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(JOB_ID, 'job-add-feature-flags', D('a'))],
    });
    expect(await main(['push', 'add-feature-flags'], context().ctx)).toBe(0);
    const sent = stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      ...uploadReplies(1),
    });
    const upload = context();
    expect(await main(['upload', dir], upload.ctx)).toBe(0);
    expect(upload.errors).toEqual([]);
    expect(uploadedCategory(sent)).toEqual(['job-add-feature-flags']);

    // A run of what the file no longer tests can't file under it, pushed or not.
    writeFileSync(path, readFileSync(path, 'utf8').replace('checkout', 'cart'));
    const changed = stubFetch({});
    const edited = context();
    expect(await main(['upload', dir], edited.ctx)).toBe(1);
    expect(edited.errors).toHaveLength(1);
    expectNamesRun(edited.errors[0], dir);
    expect(suggestedCommand(edited.errors[0]!)).toEqual([
      'push',
      'add-feature-flags',
    ]);
    expect(changed).toEqual([]);
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([jobSetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(JOB_ID, 'job-add-feature-flags', D('c'))],
    });
    expect(await main(['push', 'add-feature-flags'], context().ctx)).toBe(0);
    const later = context();
    expect(await main(['upload', dir], later.ctx)).toBe(1);
    expect(later.errors).toHaveLength(1);
    expectNamesRun(later.errors[0], dir);
    expect(suggestedCommand(later.errors[0]!, 'run')).toEqual([
      'run',
      'add-feature-flags',
    ]);
  });

  it("uploads an unedited linked copy's --no-upload bundle under its copy, not its category's series", async () => {
    await pulled([copySetup()]);
    stubFetch({});
    const local = context();
    expect(
      await main(['run', 'error-tracking', '--no-upload'], local.ctx),
    ).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );
    const dir = join(repo, 'agentpicks-runs', id!);
    const manifest = JSON.parse(
      readFileSync(join(dir, 'manifest.json'), 'utf8'),
    );
    expect(manifest.request.category).toBe('error-tracking');
    expect(manifest.setup).toMatchObject({ id: COPY_ID });

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      ...uploadReplies(1),
    });
    const upload = context();
    await main(['upload', dir], upload.ctx);
    expect(upload.errors).toEqual([]);
    expect(uploadedCategory(calls)).toEqual(['error-tracking-copy']);
  });

  const NEW_FLAGS = `job: Add feature flags\nrequests:\n  add: Add feature flags to this app.\n  recommend: Recommend a feature flag service for this app.\ntools:\n  own: {key: acme-flags, name: Acme Flags, signals: {packages: {npm: ['@acme/flags']}}}\nstacks: [nextjs]\nagents: [claude-code]\n`;

  it('names the setup file a new job file’s setup is linked to, not a push that refuses', async () => {
    await pulled([jobSetup()]);
    writeFileSync(setupPath('flags'), NEW_FLAGS);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const run = context();
    expect(await main(['run', 'flags'], run.ctx)).toBe(1);
    const said = run.errors.join('\n');
    expect(said).toContain('agentpicks/add-feature-flags.yaml');
    expect(said).not.toContain('agentpicks push');
  });

  it('upload of a kept run of such a job file names a run of the linked file, not an upload that refuses', async () => {
    await pulled([jobSetup()]);
    writeFileSync(setupPath('flags'), NEW_FLAGS);
    stubFetch({});
    expect(await main(['run', 'flags', '--no-upload'], context().ctx)).toBe(0);
    const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
      (name) => !name.startsWith('.'),
    );

    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const upload = context();
    expect(
      await main(['upload', join(repo, 'agentpicks-runs', id!)], upload.ctx),
    ).toBe(1);
    const said = upload.errors.join('\n');
    expect(suggestedCommand(said, 'run')).toEqual(['run', 'add-feature-flags']);
    expect(said).not.toContain('agentpicks upload');
  });

  it('refuses a linked file whose DevTune setup is gone before Docker, and a name neither has', async () => {
    writeFileSync(
      setupPath('gone'),
      `id: 9f000000-0000-4000-8000-000000000000\njob: Add feature flags\nrequests:\n  add: Add feature flags to this app.\ntools:\n  own: {key: acme-flags, name: Acme Flags, signals: {packages: {npm: ['@acme/flags']}}}\nstacks: [nextjs]\n`,
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([]), setupList([])] });
    const gone = context();
    expect(await main(['run', 'gone'], gone.ctx)).toBe(1);
    expect(gone.errors).toEqual([
      'agentpicks/gone.yaml is linked to DevTune setup 9f000000-0000-4000-8000-000000000000, which the project no longer has. Run agentpicks push gone --new to push it as a new setup, or delete the file.',
    ]);
    const missing = context();
    expect(await main(['run', 'payments'], missing.ctx)).toBe(1);
    expect(missing.errors).toEqual([
      `There is no setup payments in ${join(repo, 'agentpicks')}. Choose one of: gone.`,
    ]);
  });

  describe('run --category', () => {
    const category = [
      'run',
      '--category',
      'error-tracking',
      '--stack',
      'nextjs',
    ];
    const KEEP =
      'To keep its runs under a DevTune setup, run agentpicks init --from error-tracking, then agentpicks push';
    const KEEP_SIGNED_OUT =
      'To keep its runs under a DevTune setup, run agentpicks login, then agentpicks init --from error-tracking and agentpicks push';
    const manifestOf = () => {
      const [id] = readdirSync(join(repo, 'agentpicks-runs')).filter(
        (name) => !name.startsWith('.'),
      );
      const dir = join(repo, 'agentpicks-runs', id!);
      const manifest = JSON.parse(
        readFileSync(join(dir, 'manifest.json'), 'utf8'),
      );
      rmSync(join(repo, 'agentpicks-runs'), { recursive: true });
      return { request: manifest.request, setup: manifest.setup };
    };

    it('signed in, runs the public template here, makes no DevTune call and says how to keep its runs under a setup', async () => {
      const calls = stubFetch({});
      const { ctx, lines, errors } = context();
      expect(await main(category, ctx)).toBe(0);
      expect(errors).toEqual([]);
      expect(calls).toEqual([]);
      expect(lines).toContain(
        `--category tries a template on this machine and uploads nothing. ${KEEP}.`,
      );
      const { request, setup } = manifestOf();
      expect(request.category).toBe('error-tracking');
      expect(setup).toBeUndefined();
    });

    it.each([
      ['signed in', SIGNED_IN, KEEP],
      ['signed out', {}, KEEP_SIGNED_OUT],
    ])(
      '%s with the upload required, refuses before any sandbox or DevTune call, naming the fix',
      async (_case, env, keep) => {
        const calls = stubFetch({});
        const { ctx, errors } = context({
          ...env,
          AGENTPICKS_REQUIRE_UPLOAD: '1',
        });
        let sandboxes = 0;
        ctx.docker!.provider = () => {
          sandboxes++;
          return fakeProvider();
        };
        expect(await main(category, ctx)).toBe(1);
        expect(errors).toEqual([
          `--category tries a template on this machine and uploads nothing, and AGENTPICKS_REQUIRE_UPLOAD asks for an upload. ${keep}, then run that setup. Or pass --no-upload.`,
        ]);
        expect(calls).toEqual([]);
        expect(sandboxes).toBe(0);
        expect(existsSync(join(repo, 'agentpicks-runs'))).toBe(false);
      },
    );

    it('signed out, runs the public template, keeps the bundles here and says to sign in before keeping its runs under a setup', async () => {
      const calls = stubFetch({});
      const { ctx, lines } = context({});
      expect(await main(category, ctx)).toBe(0);
      expect(calls).toEqual([]);
      expect(lines).toContain(
        `--category tries a template on this machine and uploads nothing. ${KEEP_SIGNED_OUT}.`,
      );
      expect(lines.join('\n')).not.toMatch(/upload \.\/agentpicks-runs/);
      expect(manifestOf().request.category).toBe('error-tracking');
    });

    it('signed in with --no-upload, reads and saves no setups, runs the public template and never suggests upload', async () => {
      const calls = stubFetch({});
      const { ctx, lines } = context();
      expect(await main([...category, '--no-upload'], ctx)).toBe(0);
      expect(calls).toEqual([]);
      expect(lines).toContain(
        `--category tries a template on this machine and uploads nothing. ${KEEP}.`,
      );
      expect(lines.join('\n')).not.toMatch(/upload \.\/agentpicks-runs/);
      const { request, setup } = manifestOf();
      expect(request.category).toBe('error-tracking');
      expect(setup).toBeUndefined();
    });
  });
});
