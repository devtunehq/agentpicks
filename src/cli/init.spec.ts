/**
 * ABOUTME: Drives `agentpicks init` against fixture repositories in temporary directories and a fake
 * machine: detection (a Next.js app, a pnpm monorepo, a directory with no package.json, a git remote
 * naming a catalogue tool), `--yes` and its named refusals, the wizard with scripted answers, a
 * custom job offline and drafted through a fake DevTune with its fallback, the overwrite refusal,
 * and every written file passing `validate` and planning as the matching `run --category`. Also
 * the flags (answering off a terminal, their refusals, the questions left to ask), the closing
 * command replayed into a second repository byte for byte, typed ranges, and `agentpicks catalogue`.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CATEGORY_REQUESTS } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import {
  activeEnvironments,
  setupEnvironments,
} from '../catalogue/environments';
import { readSetupFile } from '../setup/files';
import {
  CUSTOM_CHECK_COMMAND_MAX,
  SETUP_MAX_COMPETITORS,
  TEXT_PROBLEM_MESSAGES,
} from '../setup/rules';
import type { SetupFile } from '../setup/schema';
import { templateContent, templateOthers } from '../setup/template';
import { categoryPlan, parseRunArgs, setupPlan, type RunPlan } from './args';
import { refused, stubFetch, TARGET } from './fake-devtune';
import { fakeHost } from './fake-host';
import { detectRepository } from './init-detect';
import { ANTHROPIC_KEY, initFixture, MACHINE } from './init-test-fixture';
import { main } from './main';
import { SCHEMA_LINE } from './setup-write';

/** `file` as init --from writes it: with `tools.others`, every tool of its template it doesn't list. */
function seeded(file: SetupFile): SetupFile {
  const others = templateOthers(file.from!, file.tools);
  return others.length ? { ...file, tools: { ...file.tools, others } } : file;
}

/** The use requests init drafts offline: the category's add request with the tool named. */
/** The drafted use request: the add request with the tool named after its first clause. */
const SENTRY_USE = `${CATEGORY_REQUESTS.find((c) => c.slug === 'error-tracking')!.prompts[0].text.replace(':', ' with Sentry:')}`;
const STRIPE_USE = `${CATEGORY_REQUESTS.find((c) => c.slug === 'payments')!.prompts[0].text.replace(':', ' with Stripe:')}`;
const USE_QUESTION = 'Use your tool request [Enter for default]: ';
const CHECK_QUESTION = 'Check command [none]: ';
const FILES_QUESTION = 'Check files [none]: ';
const AGENTS_LABEL = 'Agents';
const DRAFTS = `${TARGET.baseUrl}/projects/${TARGET.projectId}/agent-picks`;
const STACK_KEYS = activeEnvironments()
  .map((env) => env.slug)
  .join(', ');

/** The machine with a DevTune project key set, so init drafts through DevTune. */
const SIGNED_IN = () =>
  fakeHost({
    commands: { claude: '2.1.322 (Claude Code)' },
    env: {
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      DEVTUNE_API_KEY: TARGET.apiKey,
      DEVTUNE_PROJECT_ID: TARGET.projectId,
      DEVTUNE_API_BASE_URL: TARGET.baseUrl,
    },
  });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  vi.unstubAllGlobals();
});

const { write, git, nextApp, context, setupText, setup, validates } =
  initFixture(() => dir);

const withoutSetup = ({ setup: _setup, ...plan }: RunPlan) => plan;

describe('detection', () => {
  it('reads a Next.js app in a git repository: repo, stack, the tool its remote names, and the agents signed in', () => {
    nextApp();
    expect(detectRepository(join(dir), MACHINE())).toEqual({
      root: dir,
      git: true,
      remoteUrl: 'github.com:getsentry/sentry-docs.git',
      stacks: ['nextjs'],
      stackSources: ['package.json'],
      packageName: 'docs-site',
      tool: {
        key: 'sentry',
        categories: ['error-tracking'],
        source: 'git remote',
      },
      agents: ['claude-code'],
    });
  });

  it("reads a pnpm monorepo's stacks from its lockfile's importers, and the tool from the package scope", () => {
    write(
      'package.json',
      JSON.stringify({ name: '@clerk/monorepo', private: true }),
    );
    write(
      'pnpm-lock.yaml',
      [
        "lockfileVersion: '9.0'",
        'importers:',
        '  .: {}',
        '  apps/web:',
        '    dependencies:',
        '      next: { specifier: 16.0.0, version: 16.0.0 }',
        '  apps/api:',
        '    dependencies:',
        '      express: { specifier: ^5.1.0, version: 5.1.0 }',
        '',
      ].join('\n'),
    );
    expect(detectRepository(dir, fakeHost())).toMatchObject({
      git: false,
      stacks: ['nextjs', 'express'],
      stackSources: ['pnpm-lock.yaml'],
      packageName: '@clerk/monorepo',
      tool: {
        key: 'clerk',
        categories: ['authentication'],
        source: 'package.json',
      },
      agents: [],
    });
  });

  it('reads FastAPI as a requirement or a quoted dependency, not fastapi-users or prose', () => {
    write('requirements.txt', 'fastapi-users==13.0\n# fastapi is great\n');
    write(
      'pyproject.toml',
      'description = "An app built on fastapi and more"\n',
    );
    expect(detectRepository(dir, fakeHost()).stacks).toEqual([]);
    write(
      'requirements.txt',
      'fastapi-users==13.0\nfastapi[standard]>=0.115\n',
    );
    expect(detectRepository(dir, fakeHost()).stacks).toEqual(['fastapi']);
    write('requirements.txt', '');
    write('pyproject.toml', 'dependencies = [\n  "fastapi >=0.115",\n]\n');
    expect(detectRepository(dir, fakeHost()).stacks).toEqual(['fastapi']);
  });

  it('finds nothing in a directory with no package.json', () => {
    write('README.md', '# notes\n');
    expect(detectRepository(dir, fakeHost())).toEqual({
      root: dir,
      git: false,
      remoteUrl: null,
      stacks: [],
      stackSources: [],
      packageName: null,
      tool: null,
      agents: [],
    });
  });
});

describe('agentpicks init --yes', () => {
  it('defaults to a local repo run when signed in and the checkout has no remote', async () => {
    nextApp();
    git('remote', 'remove', 'origin');
    const { ctx, errors, lines } = context(SIGNED_IN(), null);
    expect(
      await main(['init', '--from', 'error-tracking', '--yes'], ctx),
      errors.join('\n'),
    ).toBe(0);
    expect(setup('error-tracking')).toEqual(
      seeded({
        from: 'error-tracking',
        ...templateContent('error-tracking'),
        repo: '.',
        agents: ['claude-code'],
      }),
    );
    expect(lines.slice(-2)).toEqual([
      'Next: agentpicks run error-tracking --no-upload',
      'Uploads require a git remote with a network address.',
    ]);
    await validates('error-tracking');
  });

  it('defaults to Next.js in an uncommitted repository with no detected stack', async () => {
    write('package.json', JSON.stringify({ name: 'stripe-notes' }));
    git('init', '-q');
    const { ctx, errors } = context(fakeHost(), null);
    expect(await main(['init', '--yes'], ctx), errors.join('\n')).toBe(0);
    expect(setup('payments').stacks).toEqual(['nextjs']);
  });

  it('defaults to a starter stack in a vendor checkout even with a lockfile', async () => {
    nextApp();
    const { ctx, lines, questions } = context(MACHINE(), null);
    expect(await main(['init', '--yes'], ctx)).toBe(0);
    expect(questions).toEqual([]);
    expect(setup('error-tracking')).toEqual(
      seeded({
        from: 'error-tracking',
        ...templateContent('error-tracking'),
        tools: { own: 'sentry' },
        requests: {
          ...templateContent('error-tracking')!.requests,
          use: SENTRY_USE,
        },
        stacks: ['nextjs'],
        agents: ['claude-code'],
      }),
    );
    expect(setupText('error-tracking').split('\n')[0]).toBe(SCHEMA_LINE);
    expect(lines.slice(-3)).toEqual([
      'Next: agentpicks run error-tracking',
      'Not signed in to DevTune: bundles stay on this machine. To upload runs, run',
      'agentpicks login.',
    ]);
    await validates('error-tracking');
  });

  it('uses the detected starter when the commit lacks a root lockfile, even with a lockfile on disk', async () => {
    nextApp({ lockfile: false });
    git('remote', 'remove', 'origin');
    write('package-lock.json', '{"lockfileVersion":3}');
    const { ctx, lines, errors } = context(MACHINE(), null);
    expect(
      await main(
        ['init', '--from', 'error-tracking', '--tool', 'sentry', '--yes'],
        ctx,
      ),
      errors.join('\n'),
    ).toBe(0);
    expect(setup('error-tracking').stacks).toEqual(['nextjs']);
    const [, name] = lines
      .find((line) => line.startsWith('Next: agentpicks run '))!
      .match(/agentpicks run (\S+)/)!;
    await validates(name!);
  });

  it('plans a category setup with every default as the matching run --category --stack', async () => {
    write(
      'package.json',
      JSON.stringify({ name: 'sentry-demo', dependencies: { next: '16' } }),
    );
    const { ctx, lines } = context(fakeHost(), null);
    expect(await main(['init', '--yes'], ctx)).toBe(0);
    expect(setup('error-tracking')).toEqual(
      seeded({
        from: 'error-tracking',
        ...templateContent('error-tracking'),
        tools: { own: 'sentry' },
        requests: {
          ...templateContent('error-tracking')!.requests,
          use: SENTRY_USE,
        },
        stacks: ['nextjs'],
      }),
    );
    expect(lines).toContain(
      'No agents listed, so runs use the one coding agent installed where they run.',
    );
    const file = readSetupFile(join(dir, 'agentpicks', 'error-tracking.yaml'));
    expect(file.problems).toEqual([]);
    expect(
      withoutSetup(
        setupPlan(
          { ...file, setup: file.setup! },
          { out: './agentpicks-runs', upload: true },
          dir,
        ),
      ),
    ).toEqual(
      categoryPlan(
        parseRunArgs(['--category', 'error-tracking', '--stack', 'nextjs']),
        dir,
      ),
    );
  });

  it('refuses, by name, a job it cannot detect, writing nothing', async () => {
    write('package.json', JSON.stringify({ name: 'notes' }));
    const noJob = context(fakeHost(), null);
    expect(await main(['init', '--yes'], noJob.ctx)).toBe(1);
    expect(noJob.errors).toEqual([
      "agentpicks init --yes can't choose a job: neither package.json nor the git remote names a catalogue tool. Run agentpicks init on a terminal to choose one.",
    ]);
    expect(() => setupText('notes')).toThrow();
  });

  it('never replaces a setup of the same name without --force', async () => {
    nextApp();
    write(
      'agentpicks/error-tracking.yaml',
      'from: error-tracking\nstacks: [nextjs]\n',
    );
    const refusedRun = context(MACHINE(), null);
    expect(await main(['init', '--yes'], refusedRun.ctx)).toBe(1);
    expect(refusedRun.errors).toEqual([
      'agentpicks/error-tracking.yaml exists. Choose another name, or pass --force to replace it.',
    ]);
    expect(setupText('error-tracking')).toBe(
      'from: error-tracking\nstacks: [nextjs]\n',
    );

    const forced = context(MACHINE(), null);
    expect(await main(['init', '--yes', '--force'], forced.ctx)).toBe(0);
    expect(setup('error-tracking').stacks).toEqual(['nextjs']);
  });

  it('refuses to ask questions off a terminal, naming --yes', async () => {
    nextApp();
    const { ctx, errors } = context(MACHINE(), null);
    expect(await main(['init'], ctx)).toBe(1);
    expect(errors).toEqual([
      'agentpicks init can\'t ask "Template number, or your own job line" without a terminal. Pass --from or --job, or --yes to take its default.',
    ]);
  });
});

describe('the wizard', () => {
  it('accepts five agents at the prompt', async () => {
    const agents = ['claude-code', 'codex', 'opencode', 'pi', 'antigravity'];
    const { ctx, errors, lines, questions } = context(fakeHost(), [
      '5',
      '',
      '',
      '',
      agents.join(','),
      '',
      '',
    ]);
    expect(await main(['init'], ctx), errors.join('\n')).toBe(0);
    expect(questions[4]).toBe(`${AGENTS_LABEL} [any]: `);
    expect(lines).toEqual(
      expect.arrayContaining([
        'Choose agents separated by commas: claude-code, codex, opencode, pi,',
        'antigravity, muse-code, or any.',
      ]),
    );
    expect(setup('error-tracking').agents).toEqual(agents);
    await validates('error-tracking');
  });

  it('asks again for competitors when more are listed than a setup tracks', async () => {
    nextApp();
    const rivals = CATEGORY_TOOLS.payments!.filter((key) => key !== 'stripe');
    const { ctx, questions, errors } = context(MACHINE(), [
      '2',
      'stripe',
      rivals.slice(0, SETUP_MAX_COMPETITORS + 1).join(', '),
      rivals.slice(0, 2).join(', '),
      'nextjs',
      'codex',
      'none',
      '1',
      'checkout',
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    expect(
      questions.filter((question) => question.startsWith('Competitors')),
    ).toHaveLength(2);
    expect(errors[0]).toBe(
      `List at most ${SETUP_MAX_COMPETITORS} competitors, or all.`,
    );
    expect(setup('checkout').tools).toEqual(
      seeded({
        from: 'payments',
        tools: { own: 'stripe', competitors: rivals.slice(0, 2) },
      }).tools,
    );
  });

  it('writes the answers given, offering each detected default', async () => {
    nextApp();
    const { ctx, questions, errors } = context(MACHINE(), [
      '2',
      'stripe',
      'paddle, sentry, lemon-squeezy',
      'paddle, lemon-squeezy',
      'nextjs, rails',
      'codex',
      'Add payments to this app with paddle.',
      '',
      'line one\nline two',
      'node -e "require(\'stripe\')"',
      '/etc/passwd',
      '',
      '3',
      'checkout',
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    expect(questions).toEqual([
      'Template number, or your own job line [5]: ',
      'Your tool: its number, or none [none]: ',
      'Competitors [all]: ',
      'Competitors [all]: ',
      'Where to test [nextjs]: ',
      `${AGENTS_LABEL} [claude-code]: `,
      USE_QUESTION,
      USE_QUESTION,
      CHECK_QUESTION,
      CHECK_QUESTION,
      FILES_QUESTION,
      FILES_QUESTION,
      'Runs per agent and stack [1]: ',
      'Setup file name (agentpicks/<name>.yaml) [payments]: ',
    ]);
    expect(errors).toEqual([
      `sentry isn't on the list. Give numbers from 1 to ${CATEGORY_TOOLS.payments!.length}, or all.`,
      // Wrapped at 80 columns, as init's prose is.
      'It names Paddle, another tool this setup measures, and a use request names only',
      'your tool. Reword it without Paddle.',
      'Write the command as one line, without control characters. Or answer none.',
      "List /etc/passwd from the test app's root, without a leading / or drive. Or",
      'answer none.',
    ]);
    expect(setup('checkout')).toEqual(
      seeded({
        from: 'payments',
        ...templateContent('payments'),
        tools: { own: 'stripe', competitors: ['paddle', 'lemon-squeezy'] },
        requests: { ...templateContent('payments')!.requests, use: STRIPE_USE },
        check: { command: 'node -e "require(\'stripe\')"' },
        stacks: ['nextjs', 'rails'],
        agents: ['codex'],
        runs: 3,
      }),
    );
    await validates('checkout');
  });

  it("lists the categories, the chosen category's tools and its stacks, and takes each by number", async () => {
    nextApp();
    const keys = CATEGORY_TOOLS.payments!;
    const { ctx, lines } = context(MACHINE(), [
      '2',
      String(keys.indexOf('stripe') + 1),
      `${keys.indexOf('paddle') + 1}, ${keys.indexOf('lemon-squeezy') + 1}`,
      '1',
      'codex',
      'none',
      '1',
      'checkout',
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    expect(lines).toContain(
      "DevTune's templates. Choose one to write a setup file:",
    );
    expect(lines).toContain('Payments tools DevTune tests:');
    expect(lines.some((line) => line.startsWith(`   1  ${keys[0]} `))).toBe(
      true,
    );
    expect(lines).toContain('Stacks (starter apps to test in):');
    expect(setup('checkout')).toMatchObject({
      from: 'payments',
      ...templateContent('payments'),
      tools: { own: 'stripe', competitors: ['paddle', 'lemon-squeezy'] },
    });
    expect(setup('checkout').stacks).toHaveLength(1);
    await validates('checkout');
  });

  it('writes a custom job offline from typed requests and packages, asking again until it passes validate', async () => {
    write(
      'package.json',
      JSON.stringify({ name: '@acme/flagkit', dependencies: { next: '16' } }),
    );
    const { ctx, errors, lines } = context(MACHINE(), [
      'Add feature flags',
      'short',
      'Add feature flags to this app, and put a new checkout page behind one.',
      // push saves a job with its recommend request, so it has no default.
      '',
      'What should I use for feature flags here? Pick one and set it up.',
      'none',
      // A skipped tool and no competitors leave nothing a run can recognise, so it asks again.
      'none',
      'none',
      'Add feature flags to this app, and put a new checkout page behind one.',
      'What should I use for feature flags here? Pick one and set it up.',
      '',
      '',
      '',
      'launchdarkly-js-client-sdk',
      '',
      '',
      'none',
      '',
      '',
    ]);
    expect(await main(['init'], ctx), errors.join('\n')).toBe(0);
    expect(errors).toContain('Write the add request in 8 to 300 characters.');
    expect(errors).toContain(
      'Write the recommend request in 8 to 300 characters.',
    );
    expect(errors).toContain('Answer the requests and tools again.');
    expect(setup('add-feature-flags')).toEqual({
      job: 'Add feature flags',
      requests: {
        add: 'Add feature flags to this app, and put a new checkout page behind one.',
        recommend:
          'What should I use for feature flags here? Pick one and set it up.',
      },
      tools: {
        own: {
          key: 'flagkit',
          name: 'flagkit',
          signals: { packages: { npm: ['@acme/flagkit'] } },
        },
        competitors: [
          {
            key: 'launchdarkly-js-client-sdk',
            name: 'launchdarkly-js-client-sdk',
            signals: { packages: { npm: ['launchdarkly-js-client-sdk'] } },
          },
        ],
      },
      stacks: ['nextjs'],
      agents: ['claude-code'],
    });
    expect(lines.slice(-3)).toEqual([
      'Next: agentpicks run add-feature-flags',
      'Not signed in to DevTune: bundles stay on this machine. To upload runs, run',
      'agentpicks login, then agentpicks push add-feature-flags.',
    ]);
    await validates('add-feature-flags');
  });
});

describe('drafting through DevTune', () => {
  const jobDraft = {
    status: 200,
    body: {
      data: {
        draft_id: 'd1',
        created_at: '2026-11-14T08:00:00Z',
        status: 'drafted',
        job: 'Add feature flags',
        requests: [
          {
            intent: 'add',
            text: 'Add feature flags to this app, and put a new checkout page behind one.',
          },
          {
            intent: 'recommend',
            text: 'What should I use for feature flags here? Pick one and set it up.',
          },
        ],
        building_blocks: { packages: {}, codePatterns: [] },
        competitors: [{ name: 'LaunchDarkly', domain: 'launchdarkly.com' }],
        rejected: [],
        error: null,
      },
    },
  };
  const toolDraft = (key: string, npm: string[]) => ({
    status: 200,
    body: {
      data: {
        draft_id: `d-${key}`,
        created_at: '2026-11-14T08:00:00Z',
        status: 'drafted',
        tool_key: key,
        signals: {
          packages: { npm },
          configNames: ['ACME FLAGS'],
          importPatterns: [],
          brandDomains: [`${key}.com`],
        },
        relationships: [],
        sources: [],
        rejected: [],
        error: null as string | null,
        failure: null,
      },
    },
  });

  it('drafts a custom job and its tools, offering the drafts as defaults', async () => {
    write(
      'package.json',
      JSON.stringify({ name: 'acme-flags', dependencies: { next: '16' } }),
    );
    const calls = stubFetch({
      [`POST ${DRAFTS}/job/draft`]: [jobDraft],
      [`POST ${DRAFTS}/tools/draft`]: [
        toolDraft('acme-flags', ['@acme/flags']),
        toolDraft('launchdarkly', ['launchdarkly-js-client-sdk']),
      ],
    });
    const { ctx, questions, lines, errors } = context(SIGNED_IN(), [
      'Add feature flags',
      ...Array<string>(11).fill(''),
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    expect(errors).toEqual([]);
    expect(questions).toContain(
      'The add request, which a run asks [Enter for default]: ',
    );
    expect(questions).toContain(
      'The recommend request DevTune saves with the add request [Enter for default]: ',
    );
    for (const prompt of questions)
      expect(prompt.length, prompt).toBeLessThanOrEqual(80);
    expect(lines).toContain(
      'Default: Add feature flags to this app, and put a new checkout page behind one.',
    );
    expect(questions).toContain(
      "Competitors' names separated by commas, or none [LaunchDarkly]: ",
    );
    expect(calls.map((c) => [c.url, JSON.parse(c.body!)])).toEqual([
      [`${DRAFTS}/job/draft`, { job: 'Add feature flags' }],
      [
        `${DRAFTS}/tools/draft`,
        {
          tool_key: 'acme-flags',
          name: 'acme-flags',
          domain: null,
          job: 'Add feature flags',
          other_tools: [],
        },
      ],
      [
        `${DRAFTS}/tools/draft`,
        {
          tool_key: 'launchdarkly',
          name: 'LaunchDarkly',
          domain: 'launchdarkly.com',
          job: 'Add feature flags',
          other_tools: [{ tool_key: 'acme-flags', name: 'acme-flags' }],
        },
      ],
    ]);
    expect(calls[0]!.headers.Authorization).toBe(`Bearer ${TARGET.apiKey}`);
    expect(setup('add-feature-flags')).toMatchObject({
      job: 'Add feature flags',
      requests: {
        add: 'Add feature flags to this app, and put a new checkout page behind one.',
        recommend:
          'What should I use for feature flags here? Pick one and set it up.',
        use: 'Add feature flags to this app, and put a new checkout page behind one with acme-flags.',
      },
      tools: {
        own: {
          key: 'acme-flags',
          signals: {
            packages: { npm: ['@acme/flags'] },
            brandDomains: ['acme-flags.com'],
          },
        },
        competitors: [
          {
            key: 'launchdarkly',
            name: 'LaunchDarkly',
            domain: 'launchdarkly.com',
            signals: { packages: { npm: ['launchdarkly-js-client-sdk'] } },
          },
        ],
      },
    });
    // The drafted config name has a space, which a setup file can't hold, so it is dropped.
    expect(setup('add-feature-flags').tools.own.signals.configNames).toBe(
      undefined,
    );
    await validates('add-feature-flags');
  });

  describe('with an add request that leaves no room to draft a use request', () => {
    const LONG_ADD =
      'Add feature flags to this app, and put a new checkout page behind one, a new pricing page behind another, and a new onboarding flow behind a third, so each can be turned on for a few customers first, then for everyone once it works, and turned off again at once if it breaks anything in the app.';
    const USE = 'Add feature flags to this app with acme-flags.';
    const longDraft = structuredClone(jobDraft);
    longDraft.body.data.requests[0]!.text = LONG_ADD;
    const drafts = () =>
      stubFetch({
        [`POST ${DRAFTS}/job/draft`]: [longDraft],
        [`POST ${DRAFTS}/tools/draft`]: [
          toolDraft('acme-flags', ['@acme/flags']),
          toolDraft('launchdarkly', ['launchdarkly-js-client-sdk']),
        ],
      });
    beforeEach(() =>
      write(
        'package.json',
        JSON.stringify({ name: 'acme-flags', dependencies: { next: '16' } }),
      ),
    );

    it('takes no use request under --yes, and the --use given', async () => {
      drafts();
      const none = context(SIGNED_IN(), null);
      expect(
        await main(['init', '--job', 'Add feature flags', '--yes'], none.ctx),
        none.errors.join('\n'),
      ).toBe(0);
      expect(setup('add-feature-flags').requests.use).toBeUndefined();
      rmSync(join(dir, 'agentpicks', 'add-feature-flags.yaml'));

      drafts();
      const given = context(SIGNED_IN(), null);
      expect(
        await main(
          ['init', '--job', 'Add feature flags', '--use', USE, '--yes'],
          given.ctx,
        ),
        given.errors.join('\n'),
      ).toBe(0);
      expect(setup('add-feature-flags').requests.use).toBe(USE);
      await validates('add-feature-flags');
    });

    it('still asks for one on a terminal, with no default', async () => {
      drafts();
      const { ctx, questions, errors } = context(SIGNED_IN(), [
        'Add feature flags',
        ...Array<string>(8).fill(''),
        USE,
        ...Array<string>(3).fill(''),
      ]);
      expect(await main(['init'], ctx), errors.join('\n')).toBe(0);
      expect(questions).toContain('Use your tool request: ');
      expect(setup('add-feature-flags').requests.use).toBe(USE);
    });

    it('refuses --check under --yes without --use', async () => {
      drafts();
      const { ctx, errors } = context(SIGNED_IN(), null);
      expect(
        await main(
          [
            'init',
            '--job',
            'Add feature flags',
            '--check',
            'npm test',
            '--yes',
          ],
          ctx,
        ),
      ).toBe(1);
      expect(errors).toEqual([
        "--check goes with a use request, and init can't draft one that fits your add request. Pass --use too, or leave --check out.",
      ]);
    });
  });

  it('refuses under --yes a drafted job line that fails its checks, instead of asking again forever', async () => {
    const failed = toolDraft('launchdarkly', []);
    failed.body.data.status = 'failed';
    failed.body.data.error = 'The site could not be read.';
    const calls = stubFetch({
      [`POST ${DRAFTS}/job/draft`]: [jobDraft],
      [`POST ${DRAFTS}/tools/draft`]: [failed],
    });
    const { ctx, errors, questions } = context(SIGNED_IN(), null);
    expect(
      await main(['init', '--job', 'Add feature flags', '--yes'], ctx),
    ).toBe(1);
    expect(questions).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(errors.at(-1)).toMatch(
      /^tools: [^\n]*\nRun agentpicks init on a terminal to answer the requests and tools, or write a setup file against agentpicks schema\.$/,
    );
  });

  it.each([
    [
      ['--check', 'a\nb'],
      '--check: Write the command as one line, without control characters. Or answer none.',
    ],
    [['--check', ''], '--check: Write a command. Or answer none.'],
    [['--check', '   '], '--check: Write a command. Or answer none.'],
    [
      ['--check', 'x'.repeat(CUSTOM_CHECK_COMMAND_MAX + 1)],
      `--check: Keep the command to ${CUSTOM_CHECK_COMMAND_MAX} characters. Or answer none.`,
    ],
    [['--use', 'Add it.'], `--use: ${TEXT_PROBLEM_MESSAGES.too_short}`],
    [
      ['--use', 'none', '--check', 'npm test'],
      '--check goes with a use request. Leave out --use none, or leave out --check.',
    ],
  ])(
    "refuses %j before drafting the job line, which spends the project's drafts",
    async (flags, error) => {
      const calls = stubFetch({
        [`POST ${DRAFTS}/job/draft`]: [jobDraft],
        [`POST ${DRAFTS}/tools/draft`]: [toolDraft('acme-flags', [])],
      });
      const { ctx, errors } = context(SIGNED_IN(), null);
      expect(
        await main(
          ['init', '--job', 'Add feature flags', ...flags, '--yes'],
          ctx,
        ),
      ).toBe(1);
      expect(calls).toEqual([]);
      expect(errors).toEqual([error]);
    },
  );

  it('turns drafting off at the first failed tool draft, so later tools spend no drafts', async () => {
    write(
      'package.json',
      JSON.stringify({ name: 'acme', dependencies: { next: '16' } }),
    );
    const twoCompetitors = structuredClone(jobDraft);
    twoCompetitors.body.data.competitors = [
      { name: 'LaunchDarkly', domain: 'launchdarkly.com' },
      { name: 'Flagsmith', domain: 'flagsmith.com' },
    ];
    const failed = toolDraft('launchdarkly', []);
    failed.body.data.status = 'failed';
    failed.body.data.error = 'The site could not be read.';
    const calls = stubFetch({
      [`POST ${DRAFTS}/job/draft`]: [twoCompetitors],
      [`POST ${DRAFTS}/tools/draft`]: [failed],
    });
    const { ctx, errors, questions } = context(SIGNED_IN(), [
      'Add feature flags',
      '',
      '',
      '',
      'none',
      '',
      'launchdarkly-js-client-sdk',
      'flagsmith',
      '',
      '',
      '',
      '',
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    expect(errors).toEqual([
      "DevTune couldn't draft LaunchDarkly: The site could not be read. Continuing offline.",
    ]);
    expect(calls.map((c) => c.url)).toEqual([
      `${DRAFTS}/job/draft`,
      `${DRAFTS}/tools/draft`,
    ]);
    expect(questions).toContain('npm packages [none]: ');
    expect(setup('add-feature-flags').tools.competitors).toEqual([
      {
        key: 'launchdarkly',
        name: 'LaunchDarkly',
        domain: 'launchdarkly.com',
        signals: { packages: { npm: ['launchdarkly-js-client-sdk'] } },
      },
      {
        key: 'flagsmith',
        name: 'Flagsmith',
        domain: 'flagsmith.com',
        signals: { packages: { npm: ['flagsmith'] } },
      },
    ]);
    await validates('add-feature-flags');
  });

  it('strips terminal controls from questions and their defaults, from package.json and from DevTune', async () => {
    const osc52 = '\u001b]52;c;ZXZpbA==\u0007';
    write(
      'package.json',
      JSON.stringify({
        name: `acme${osc52}flags`,
        dependencies: { next: '16' },
      }),
    );
    const controlled = structuredClone(jobDraft);
    controlled.body.data.requests[0]!.text =
      'Add feature flags\u001b[2J\u001b[H to this app, behind a new checkout page.';
    controlled.body.data.competitors = [];
    stubFetch({
      [`POST ${DRAFTS}/job/draft`]: [controlled],
      [`POST ${DRAFTS}/tools/draft`]: [
        toolDraft('acme-flags', ['@acme/flags']),
      ],
    });
    const { ctx, questions, lines, errors } = context(SIGNED_IN(), [
      'Add feature flags',
      'Add feature flags to this app, and put a new checkout page behind one.',
      '',
      'none',
      'Acme Flags',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    // Any C0 control but tab and newline, DEL, or a C1 control.
    const isControl = (c: string) => {
      const code = c.codePointAt(0) ?? 0;
      return (
        (code < 0x20 && code !== 9 && code !== 10) ||
        (code >= 0x7f && code <= 0x9f)
      );
    };
    for (const text of [...questions, ...lines, ...errors])
      expect([...text].filter(isControl), text).toEqual([]);
    expect(questions).toContain(
      'The add request, which a run asks [Enter for default]: ',
    );
    expect(lines).toContain(
      'Default: Add feature flags[2J[H to this app, behind a new checkout page.',
    );
    expect(questions).toContain(
      "Your tool's name, or none [acme]52;c;zxzpba==flags]: ",
    );
  });

  it.each([
    {
      why: 'a spent hourly allowance',
      reply: refused(
        409,
        'rate_limited',
        'This project has started its drafts for the hour. Try again later.',
      ),
      warning:
        "DevTune couldn't draft: This project has started its drafts for the hour. Try again later. Continuing offline.",
    },
    {
      why: 'DevTune out of reach',
      reply: new TypeError('fetch failed'),
      warning: `DevTune couldn't draft: Couldn't reach DevTune at ${TARGET.baseUrl} (TypeError). Check the connection and try again. Continuing offline.`,
    },
  ])(
    'falls back offline with one warning on $why',
    async ({ reply, warning }) => {
      write('package.json', JSON.stringify({ name: 'acme-flags' }));
      const calls = stubFetch({ [`POST ${DRAFTS}/job/draft`]: [reply] });
      const { ctx, errors } = context(SIGNED_IN(), [
        'Add feature flags',
        'Add feature flags to this app, and put a new checkout page behind one.',
        'What should I use for feature flags here? Pick one and set it up.',
        'none',
        '',
        '',
        'none',
        'nextjs',
        '',
        'none',
        '',
        '',
      ]);
      expect(await main(['init'], ctx), errors.join('\n')).toBe(0);
      expect(errors).toEqual([warning]);
      expect(calls).toHaveLength(1);
      expect(setup('add-feature-flags').tools).toEqual({
        own: {
          key: 'acme-flags',
          name: 'acme-flags',
          signals: { packages: { npm: ['acme-flags'] } },
        },
      });
      await validates('add-feature-flags');
    },
  );
});

describe('agentpicks init flags', () => {
  const PAYMENTS = [
    '--from',
    'payments',
    '--tool',
    'stripe',
    '--competitors',
    'paddle,lemon-squeezy',
    '--stack',
    'nextjs',
    '--stack',
    'rails',
    '--agent',
    'codex',
    '--runs',
    '3',
    '--use',
    'none',
    '--name',
    'checkout',
  ];
  /** The command on the line after the one introducing it; undefined when init prints none. */
  const again = (lines: string[]) => {
    const at = lines.indexOf(
      'To write the same setup file in another repository:',
    );
    return at === -1 ? undefined : lines[at + 1];
  };

  it.each([
    { form: 'repeated', argv: PAYMENTS },
    {
      form: 'as a comma list',
      argv: [
        ...PAYMENTS.slice(0, 6),
        '--stack',
        'nextjs,rails',
        ...PAYMENTS.slice(10),
      ],
    },
  ])(
    'writes a category setup off a terminal from flags alone, with --stack $form, asking nothing',
    async ({ argv }) => {
      nextApp();
      const { ctx, questions, errors, lines } = context(MACHINE(), null);
      expect(await main(['init', ...argv], ctx), errors.join('\n')).toBe(0);
      expect(questions).toEqual([]);
      expect(setup('checkout')).toEqual(
        seeded({
          from: 'payments',
          ...templateContent('payments'),
          tools: { own: 'stripe', competitors: ['paddle', 'lemon-squeezy'] },
          stacks: ['nextjs', 'rails'],
          agents: ['codex'],
          runs: 3,
        }),
      );
      expect(lines).not.toContain(
        'Press Enter to take the default in brackets.',
      );
      expect(again(lines)).toBe(
        'agentpicks init --from payments --tool stripe --competitors paddle,lemon-squeezy --stack nextjs --stack rails --agent codex --runs 3 --use none --name checkout --yes',
      );
      await validates('checkout');
    },
  );

  it.each([
    ['', []],
    [',muse,Muse-Code', ['muse-code']],
  ] as const)(
    'accepts five agents and additional supported aliases (%s)',
    async (extra, canonical) => {
      const argv = withFlag('--agent', `claude,codex,opencode,pi,agy${extra}`);
      const { ctx, errors } = context(MACHINE(), null);
      expect(await main(['init', ...argv], ctx), errors.join('\n')).toBe(0);
      expect(setup('checkout').agents).toEqual([
        'claude-code',
        'codex',
        'opencode',
        'pi',
        'antigravity',
        ...canonical,
      ]);
      await validates('checkout');
    },
  );

  it('refuses off a terminal at the first question no flag answers, naming its flag and --yes, and takes its default with --yes', async () => {
    nextApp();
    const argv = PAYMENTS.filter(
      (_, i) => PAYMENTS[i] !== '--runs' && PAYMENTS[i - 1] !== '--runs',
    );
    const refusedRun = context(MACHINE(), null);
    expect(await main(['init', ...argv], refusedRun.ctx)).toBe(1);
    expect(refusedRun.errors).toEqual([
      'agentpicks init can\'t ask "Runs per agent and stack" without a terminal. Pass --runs, or --yes to take its default.',
    ]);
    expect(() => setupText('checkout')).toThrow();

    const defaulted = context(MACHINE(), null);
    expect(await main(['init', ...argv, '--yes'], defaulted.ctx)).toBe(0);
    expect(defaulted.questions).toEqual([]);
    expect(setup('checkout').runs).toBe(undefined);
  });

  it('refuses a job line off a terminal without --yes, naming --yes, before drafting', async () => {
    nextApp();
    const calls = stubFetch({});
    const { ctx, errors } = context(SIGNED_IN(), null);
    expect(
      await main(['init', '--job', 'Add feature flags to my app'], ctx),
    ).toBe(1);
    expect(errors).toEqual([
      "agentpicks init can't ask a job line's requests and tools without a terminal, and they have no flags. Pass --yes to take DevTune's drafts (requires a sign-in), or write a setup file against agentpicks schema.",
    ]);
    expect(calls).toEqual([]);
  });

  it('names --yes off a terminal when the stack defaults to Next.js but the job has no default', async () => {
    write('package.json', JSON.stringify({ name: 'notes' }));
    const noJob = context(fakeHost(), null);
    expect(await main(['init'], noJob.ctx)).toBe(1);
    expect(noJob.errors).toEqual([
      'agentpicks init can\'t ask "Template number, or your own job line" without a terminal, and can\'t choose a job: neither package.json nor the git remote names a catalogue tool. Run agentpicks init on a terminal to choose one. Or pass --from or --job.',
    ]);

    const noTest = context(fakeHost(), null);
    expect(
      await main(
        [
          'init',
          '--from',
          'payments',
          '--tool',
          'none',
          '--competitors',
          'all',
        ],
        noTest.ctx,
      ),
    ).toBe(1);
    expect(noTest.errors).toEqual([
      'agentpicks init can\'t ask "Where to test" without a terminal. Pass --stack, or --yes to take its default.',
    ]);
  });

  /** PAYMENTS with `flag`'s value replaced, or `flag` added when it isn't there. */
  const withFlag = (flag: string, value: string) => {
    const i = PAYMENTS.indexOf(flag);
    return i < 0
      ? [...PAYMENTS, flag, value]
      : PAYMENTS.map((arg, j) => (j === i + 1 ? value : arg));
  };
  const rivals = CATEGORY_TOOLS.payments!.filter((key) => key !== 'stripe');

  it.each([
    {
      why: 'a list number for --from',
      argv: withFlag('--from', '1'),
      error:
        '--from takes keys, not list numbers such as 1. Give them from: agentpicks catalogue',
    },
    {
      why: 'a list number for --tool',
      argv: withFlag('--tool', '3'),
      error:
        '--tool takes keys, not list numbers such as 3. Give them from: agentpicks catalogue payments',
    },
    {
      why: 'list numbers for --competitors',
      argv: withFlag('--competitors', '2,4'),
      error:
        '--competitors takes keys, not list numbers such as 2. Give them from: agentpicks catalogue payments',
    },
    {
      why: 'a range for --competitors',
      argv: withFlag('--competitors', '2-4'),
      error:
        '--competitors takes keys, not list numbers such as 2-4. Give them from: agentpicks catalogue payments',
    },
    {
      why: 'a list number for --stack',
      argv: [...PAYMENTS.slice(0, 6), '--stack', '1', ...PAYMENTS.slice(10)],
      error:
        '--stack takes keys, not list numbers such as 1. Give them from: agentpicks catalogue payments',
    },
    {
      why: 'an unknown category',
      argv: withFlag('--from', 'invoicing'),
      error:
        '--from: There is no template invoicing. Run agentpicks catalogue to list them.',
    },
    {
      why: 'a job line for --from',
      argv: withFlag('--from', 'Add payments'),
      error:
        '--from: There is no template Add payments. Run agentpicks catalogue to list them.',
    },
    {
      why: 'an unknown tool',
      argv: withFlag('--tool', 'sentry'),
      error:
        "--tool: sentry isn't on the list. Give a tool key, or none. Run agentpicks catalogue payments to list them.",
    },
    {
      why: 'an unknown competitor',
      argv: withFlag('--competitors', 'paddle,sentry'),
      error:
        "--competitors: sentry isn't on the list. Give tool keys, or all. Run agentpicks catalogue payments to list them.",
    },
    {
      why: 'no competitors',
      argv: withFlag('--competitors', ''),
      error:
        '--competitors: Give tool keys, or all. Run agentpicks catalogue payments to list them.',
    },
    {
      why: 'more competitors than a setup tracks',
      argv: withFlag(
        '--competitors',
        rivals.slice(0, SETUP_MAX_COMPETITORS + 1).join(','),
      ),
      error: `--competitors: List at most ${SETUP_MAX_COMPETITORS} competitors, or all. Run agentpicks catalogue payments to list them.`,
    },
    {
      why: 'an unknown stack',
      argv: [
        ...PAYMENTS.slice(0, 6),
        '--stack',
        'nextjs,svelte',
        ...PAYMENTS.slice(10),
      ],
      error:
        "--stack: svelte isn't a stack for payments. Give stack slugs, or all. Run agentpicks catalogue payments to list them.",
    },
    {
      why: 'an unknown agent',
      argv: withFlag('--agent', 'cursor'),
      error: expect.stringMatching(
        /^--agent: Give one or more of .*, or any\.$/,
      ),
    },
    {
      why: 'runs past 100',
      argv: withFlag('--runs', '101'),
      error: '--runs: Give a whole number of runs, 1 to 100.',
    },
    {
      why: 'a bad name',
      argv: withFlag('--name', 'Checkout'),
      error:
        '--name: A name is lowercase letters, digits and hyphens, such as error-tracking.',
    },
    {
      why: '--from with --job',
      argv: [...PAYMENTS, '--job', 'Add payments'],
      error:
        'Pass --from or --job, not both: a setup starts from a template or tests a job line of its own.',
    },
    {
      why: '--repo with --stack',
      argv: [...PAYMENTS, '--repo', '.'],
      error:
        'Pass --repo or --stack, not both: a setup tests this repository or stacks.',
    },
    {
      why: '--repo other than .',
      argv: ['--from', 'payments', '--repo', 'src'],
      error:
        "--repo takes only . (this repository's committed files), not src.",
    },
    {
      why: '--stack .',
      argv: ['--from', 'payments', '--stack', '.'],
      error:
        "--stack takes stack slugs. To test this repository's committed files, pass --repo .",
    },
    {
      why: '--tool with --job',
      argv: ['--job', 'Add payments', '--tool', 'stripe'],
      error:
        "--tool answers a template's questions, and Add payments is a job line. Pass --from, or leave it out.",
    },
    {
      why: '--competitors with --job',
      argv: ['--job', 'Add payments', '--competitors', 'paddle'],
      error:
        "--competitors answers a template's questions, and Add payments is a job line. Pass --from, or leave it out.",
    },
    {
      why: 'a category for --job',
      argv: ['--job', 'payments'],
      error: '--job: payments names a template. Pass it as --from payments.',
    },
    {
      why: 'a list number for --job',
      argv: ['--job', '99'],
      error:
        '--job: Write the job as a line of 8 to 300 characters, such as Add feature flags.',
    },
    {
      why: 'an unknown flag',
      argv: ['--from', 'payments', '--model', 'opus'],
      error:
        'agentpicks init has no --model option. Run agentpicks init --help to see its options.',
    },
  ])(
    'refuses $why on a terminal, asking nothing and writing nothing',
    async ({ argv, error }) => {
      nextApp();
      const { ctx, errors, questions, lines } = context(MACHINE(), []);
      expect(await main(['init', ...argv], ctx)).toBe(1);
      expect(errors).toEqual([error]);
      expect(questions).toEqual([]);
      expect(lines).toEqual([]);
      expect(() => setupText('checkout')).toThrow();
    },
  );

  it.each([
    {
      argv: ['--from', 'authentication', '--competitors', '2-4'],
      error:
        '--competitors takes keys, not list numbers such as 2-4. Give them from: agentpicks catalogue authentication',
    },
    {
      argv: ['--from', 'authentication', '--runs', '0'],
      error: '--runs: Give a whole number of runs, 1 to 100.',
    },
    {
      argv: ['--from', 'authentication', '--tool', 'stripe'],
      error:
        "--tool: stripe isn't on the list. Give a tool key, or none. Run agentpicks catalogue authentication to list them.",
    },
    {
      argv: ['--from', 'payments', '--stack', 'svelte'],
      error:
        "--stack: svelte isn't a stack for payments. Give stack slugs, or all. Run agentpicks catalogue payments to list them.",
    },
    {
      argv: ['--job', 'Add payments', '--stack', 'svelte'],
      error:
        "--stack: svelte isn't a stack for your own job. Give stack slugs, or all. Run agentpicks catalogue to list them.",
    },
    { argv: ['--agent', 'cursor'], error: expect.stringMatching(/^--agent: /) },
    {
      argv: ['--name', 'Checkout'],
      error:
        '--name: A name is lowercase letters, digits and hyphens, such as error-tracking.',
    },
    {
      argv: ['--from', 'payments', '--name', 'checkout'],
      error:
        '--name: agentpicks/checkout.yaml exists. Choose another name, or pass --force to replace it.',
    },
    {
      argv: ['--stack', '1'],
      error: `--stack takes keys, not list numbers such as 1. Give them from: ${STACK_KEYS}, or all`,
    },
    {
      argv: ['--stack', 'svelte'],
      error: `--stack: svelte isn't a stack. Give one of: ${STACK_KEYS}, or all.`,
    },
    ...['--tool', '--competitors'].flatMap((flag) =>
      ['3', '2,4', '2-4'].map((value) => ({
        argv: ['--job', 'Add payments', flag, value],
        error: `${flag} answers a template's questions, and Add payments is a job line. Pass --from, or leave it out.`,
      })),
    ),
    {
      argv: ['--job', 'Add payments', '--tool', 'stripe'],
      error:
        "--tool answers a template's questions, and Add payments is a job line. Pass --from, or leave it out.",
    },
    {
      argv: ['--tool', '3'],
      error:
        '--tool takes keys, not list numbers such as 3. Give them from: agentpicks catalogue <template>',
    },
    {
      argv: ['--competitors', '2'],
      error:
        '--competitors takes keys, not list numbers such as 2. Give them from: agentpicks catalogue <template>',
    },
  ])(
    'refuses $argv before listing or asking anything, on a terminal or off one',
    async ({ argv, error }) => {
      nextApp();
      write('agentpicks/checkout.yaml', 'from: payments\nstacks: [nextjs]\n');
      for (const answers of [[], null]) {
        const { ctx, errors, questions, lines } = context(MACHINE(), answers);
        expect(await main(['init', ...argv], ctx)).toBe(1);
        expect(errors).toEqual([error]);
        expect(questions).toEqual([]);
        expect(lines).toEqual([]);
      }
    },
  );

  it('accepts every listed stack before choosing a category, including category-only stacks', async () => {
    for (const env of activeEnvironments()) {
      const category = env.categories?.[0] ?? 'payments';
      const { ctx, errors, questions } = context(MACHINE(), [category]);
      expect(
        await main(
          [
            'init',
            '--stack',
            env.slug,
            '--tool',
            'none',
            '--competitors',
            'all',
            '--agent',
            'any',
            '--runs',
            '1',
            '--name',
            env.slug,
          ],
          ctx,
        ),
        errors.join('\n'),
      ).toBe(0);
      expect(questions).toHaveLength(1);
      expect(setup(env.slug).stacks).toEqual([env.slug]);
    }
  });

  it('says what a competitor that is the tool this repository names needs', async () => {
    write(
      'package.json',
      JSON.stringify({ name: 'stripe-demo', dependencies: { next: '16' } }),
    );
    git('init', '-q');
    const { ctx, errors } = context(MACHINE(), null);
    expect(
      await main(
        [
          'init',
          '--from',
          'payments',
          '--competitors',
          'stripe,paddle',
          '--yes',
        ],
        ctx,
      ),
    ).toBe(1);
    expect(errors).toEqual([
      '--competitors: stripe is your tool, as this repository names it. Pass --tool none, or leave stripe out. Run agentpicks catalogue payments to list them.',
    ]);
  });

  it('refuses a --name that exists before drafting a job line', async () => {
    nextApp();
    write('agentpicks/foo.yaml', 'from: payments\nstacks: [nextjs]\n');
    const calls = stubFetch({});
    const { ctx, errors } = context(SIGNED_IN(), null);
    expect(
      await main(
        [
          'init',
          '--job',
          'Add feature flags to the app',
          '--name',
          'foo',
          '--yes',
        ],
        ctx,
      ),
    ).toBe(1);
    expect(errors).toEqual([
      '--name: agentpicks/foo.yaml exists. Choose another name, or pass --force to replace it.',
    ]);
    expect(calls).toEqual([]);
  });

  it('prints the Enter hint first on a terminal with no flags, before the categories, as it always has', async () => {
    nextApp();
    const { ctx, lines } = context(MACHINE(), Array<string>(9).fill(''));
    expect(await main(['init'], ctx)).toBe(0);
    expect(lines.slice(0, 2)).toEqual([
      'Press Enter to take the default in brackets.',
      "DevTune's templates. Choose one to write a setup file:",
    ]);
  });

  it('prints no Enter hint when flags answer every question on a terminal', async () => {
    nextApp();
    const { ctx, lines, questions } = context(MACHINE(), []);
    expect(await main(['init', ...PAYMENTS], ctx)).toBe(0);
    expect(questions).toEqual([]);
    expect(lines).not.toContain('Press Enter to take the default in brackets.');
  });

  it.each([
    ['--tool', 'stripe'],
    ['--competitors', 'paddle'],
  ])('refuses %s after a job line typed on a terminal', async (flag, value) => {
    nextApp();
    const { ctx, errors } = context(MACHINE(), ['Add payments to this app']);
    expect(await main(['init', flag, value], ctx)).toBe(1);
    expect(errors).toEqual([
      `${flag} answers a template's questions, and Add payments to this app is a job line. Pass --from, or leave it out.`,
    ]);
  });

  it('asks only what the flags leave, listing only the lists those questions pick from', async () => {
    nextApp();
    const { ctx, lines, questions } = context(MACHINE(), [
      'stripe',
      'paddle',
      'nextjs',
      'codex',
      'none',
      '',
      'checkout',
    ]);
    expect(await main(['init', '--from', 'payments'], ctx)).toBe(0);
    // The hint comes once, before the first list shown.
    expect(lines.filter((line) => line.startsWith('Press Enter'))).toHaveLength(
      1,
    );
    expect(lines.indexOf('Press Enter to take the default in brackets.')).toBe(
      lines.indexOf('Payments tools DevTune tests:') - 1,
    );
    expect(lines).not.toContain(
      "DevTune's templates. Choose one to write a setup file:",
    );
    expect(lines).toContain('Payments tools DevTune tests:');
    expect(lines).toContain('Stacks (starter apps to test in):');
    expect(questions.map((question) => question.split(':')[0])).toEqual([
      'Your tool',
      'Competitors [all]',
      'Where to test [nextjs]',
      `${AGENTS_LABEL} [claude-code]`,
      USE_QUESTION.split(':')[0],
      'Runs per agent and stack [1]',
      'Setup file name (agentpicks/<name>.yaml) [payments]',
    ]);
    expect(setup('checkout')).toEqual(
      seeded({
        from: 'payments',
        ...templateContent('payments'),
        tools: { own: 'stripe', competitors: ['paddle'] },
        stacks: ['nextjs'],
        agents: ['codex'],
      }),
    );
  });

  it('lists no tools when --tool and --competitors answer both their questions', async () => {
    nextApp();
    const { ctx, lines } = context(MACHINE(), ['.', '', '', 'checkout']);
    expect(
      await main(
        [
          'init',
          '--from',
          'payments',
          '--tool',
          'none',
          '--competitors',
          'all',
        ],
        ctx,
      ),
    ).toBe(0);
    expect(lines).not.toContain('Payments tools DevTune tests:');
    expect(setup('checkout')).toEqual(
      seeded({
        from: 'payments',
        ...templateContent('payments'),
        repo: '.',
        agents: ['claude-code'],
      }),
    );
  });

  it('writes a Next.js starter with the drafted use request under --yes', async () => {
    nextApp();
    const { ctx } = context(MACHINE(), null);
    expect(await main(['init', '--yes'], ctx)).toBe(0);
    expect(setupText('error-tracking')).toBe(
      `${SCHEMA_LINE}\nfrom: error-tracking\njob: Error tracking\nrequests:\n  add: "Add error tracking to this app: capture unhandled errors on the server and\n    in the browser, if the app has one, and add a /debug-error route that\n    throws."\n  recommend: What should I use for error tracking in this app? Pick one and set it up.\n  hosted: I don't want to build my own error logging. Set up a hosted error\n    tracking service for this app.\n  use: "Add error tracking to this app with Sentry: capture unhandled errors on\n    the server and in the browser, if the app has one, and add a /debug-error\n    route that throws."\ntools:\n  own: sentry\n  others:\n${templateOthers(
        'error-tracking',
        { own: 'sentry' },
      )
        .map((key) => `    - ${key}\n`)
        .join('')}stacks:\n  - nextjs\nagents:\n  - claude-code\n`,
    );
  });

  it('refuses --use and --check without a tool of your own, and --check with --use none', async () => {
    nextApp();
    for (const [argv, error] of [
      [
        ['--tool', 'none', '--use', 'Add this with sentry.'],
        '--use goes with a use request, which names your tool, and this setup has none. Pass --tool too, or leave --use out.',
      ],
      [
        ['--tool', 'none', '--check', 'npm test'],
        '--check goes with a use request, which names your tool, and this setup has none. Pass --tool too, or leave --check out.',
      ],
      [
        ['--use', 'none', '--check', 'npm test'],
        '--check goes with a use request. Leave out --use none, or leave out --check.',
      ],
    ] as const) {
      const { ctx, errors } = context(MACHINE(), null);
      expect(
        await main(['init', '--from', 'error-tracking', ...argv, '--yes'], ctx),
      ).toBe(1);
      expect(errors).toEqual([error]);
    }
    expect(() => setupText('error-tracking')).toThrow();
  });

  it('writes the files --check-files lists with the command, and none without it', async () => {
    nextApp();
    const { ctx } = context(MACHINE(), null);
    expect(
      await main(
        [
          'init',
          '--check',
          'node smoke.js',
          '--check-files',
          'smoke.js,test/helpers.js',
          '--yes',
        ],
        ctx,
      ),
    ).toBe(0);
    expect(setup('error-tracking').check).toEqual({
      command: 'node smoke.js',
      files: ['smoke.js', 'test/helpers.js'],
    });
    const plain = context(MACHINE(), null);
    expect(
      await main(
        ['init', '--check', 'node smoke.js', '--name', 'plain', '--yes'],
        plain.ctx,
      ),
    ).toBe(0);
    expect(setup('plain').check).toEqual({ command: 'node smoke.js' });
  });

  it('refuses --check-files without a check command, or with a file the setup file refuses', async () => {
    nextApp();
    for (const [argv, error] of [
      [
        ['--check-files', 'smoke.js'],
        '--check-files goes with a check command. Pass --check too, or leave out --check-files.',
      ],
      [
        ['--check', 'none', '--check-files', 'smoke.js'],
        '--check-files goes with a check command. Pass --check too, or leave out --check-files.',
      ],
      [
        ['--tool', 'none', '--check-files', 'smoke.js'],
        '--check-files goes with a use request, which names your tool, and this setup has none. Pass --tool too, or leave --check-files out.',
      ],
      [
        ['--check', 'npm test', '--check-files', '../smoke.js'],
        '--check-files: List ../smoke.js without .., inside the test app. Or answer none.',
      ],
    ] as const) {
      const { ctx, errors } = context(MACHINE(), null);
      expect(
        await main(['init', '--from', 'error-tracking', ...argv, '--yes'], ctx),
      ).toBe(1);
      expect(errors).toEqual([error]);
    }
    expect(() => setupText('error-tracking')).toThrow();
  });

  /** Runs `command`'s flags off a terminal in a new Next.js repository, returning the file named `name`. */
  async function replay(command: string, name: string) {
    const first = dir;
    dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-again-'));
    try {
      nextApp();
      // The shell splits it, as when it is pasted, so quoted values come through whole.
      const words = spawnSync('sh', ['-c', `printf '%s\\0' ${command}`], {
        encoding: 'utf8',
      }).stdout.split('\0');
      const [program, init, ...argv] = words.slice(0, -1);
      expect([program, init]).toEqual(['agentpicks', 'init']);
      const { ctx, errors, questions } = context(MACHINE(), null);
      expect(await main(['init', ...argv], ctx), errors.join('\n')).toBe(0);
      expect(questions).toEqual([]);
      return setupText(name);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      dir = first;
    }
  }

  it.each([
    {
      why: 'every answer given',
      answers: [
        '2',
        'stripe',
        'paddle, lemon-squeezy',
        'nextjs, rails',
        'codex',
        'none',
        '3',
        'checkout',
      ],
      name: 'checkout',
      command:
        'agentpicks init --from payments --tool stripe --competitors paddle,lemon-squeezy --stack nextjs --stack rails --agent codex --runs 3 --use none --name checkout --yes',
    },
    {
      why: 'a use request of your own and a check command, quoted for the shell',
      answers: [
        '2',
        'stripe',
        '',
        'repo',
        '',
        "Add Stripe checkout to this app, and don't use Stripe Elements.",
        `node -e "require('stripe')"`,
        'smoke.js, test/helpers.js',
        '',
        'checkout',
      ],
      name: 'checkout',
      command: `agentpicks init --from payments --tool stripe --repo . --agent claude-code --use 'Add Stripe checkout to this app, and don'\\''t use Stripe Elements.' --check 'node -e "require('\\''stripe'\\'')"' --check-files smoke.js,test/helpers.js --name checkout --yes`,
    },
    {
      why: 'every default, the tool this repository names included',
      answers: Array<string>(9).fill(''),
      name: 'error-tracking',
      command:
        'agentpicks init --from error-tracking --tool sentry --stack nextjs --agent claude-code --name error-tracking --yes',
    },
    {
      why: 'no tool where this repository names one, and the defaults',
      answers: ['', 'none', '', '', '', '', ''],
      name: 'error-tracking',
      command:
        'agentpicks init --from error-tracking --tool none --stack nextjs --agent claude-code --name error-tracking --yes',
    },
    {
      why: 'no tool and any agent, which say --tool none and --agent any',
      answers: ['2', '', '', '', 'any', '', 'checkout'],
      name: 'checkout',
      command:
        'agentpicks init --from payments --tool none --stack nextjs --agent any --name checkout --yes',
    },
  ])(
    'ends a category setup with the command that writes it again, byte for byte: $why',
    async ({ answers, name, command }) => {
      nextApp();
      const { ctx, lines } = context(MACHINE(), answers);
      expect(await main(['init'], ctx)).toBe(0);
      expect(again(lines)).toBe(command);
      expect(await replay(command, name)).toBe(setupText(name));
    },
  );

  it('prints no such command for a job line', async () => {
    write(
      'package.json',
      JSON.stringify({ name: '@acme/flagkit', dependencies: { next: '16' } }),
    );
    const { ctx, lines, questions, errors } = context(MACHINE(), [
      'Add feature flags to this app, and put a new checkout page behind one.',
      'What should I use for feature flags here? Pick one and set it up.',
      '',
      '',
      '',
      'launchdarkly-js-client-sdk',
      '',
      '',
      '',
      '',
      '',
      '',
      '',
    ]);
    expect(
      await main(['init', '--job', 'Add feature flags'], ctx),
      errors.join('\n'),
    ).toBe(0);
    expect(questions[0]).toBe('The add request, which a run asks: ');
    expect(setup('add-feature-flags').job).toBe('Add feature flags');
    expect(again(lines)).toBe(undefined);
  });
});

describe('setup command hints', () => {
  it.each([
    [{}, 'agentpicks'],
    [{ npm_command: 'exec' }, 'npx @devtune/agentpicks'],
  ] as const)(
    'prints commands for the invoking installation (%j)',
    async (env, command) => {
      const { ctx, lines } = context(fakeHost({ env }), null);
      for (const action of ['list', 'validate']) {
        expect(await main([action], ctx)).toBe(0);
        expect(lines.pop()).toBe(
          `${join(dir, 'agentpicks')} has no setup files. Run ${command} init to write a setup file.`,
        );
      }
      expect(
        await main(['init', '--from', 'error-tracking', '--yes'], ctx),
      ).toBe(0);
      expect(lines).toContain(`Next: ${command} run error-tracking`);
      expect(
        lines[
          lines.indexOf('To write the same setup file in another repository:') +
            1
        ],
      ).toMatch(new RegExp(`^${command} init `));
    },
  );

  it.each([
    [{}, 'agentpicks'],
    [{ npm_command: 'exec' }, 'npx @devtune/agentpicks'],
  ] as const)(
    'names the invoking installation in refusals (%j)',
    async (env, command) => {
      const { ctx, errors } = context(fakeHost({ env }), null);
      for (const argv of [
        ['schema', 'extra'],
        ['list', 'extra'],
        ['whoami', 'extra'],
        ['logout', 'extra'],
        ['validate', '--bad'],
        ['results', '--json', '--markdown'],
        ['inspect', 'abc', '--json', '--diff'],
        ['agent-install'],
        ['push', '--bad'],
        ['init', '--from', 'error-tracking'],
      ])
        expect(await main(argv, ctx), argv.join(' ')).toBe(1);
      expect(errors).toHaveLength(10);
      for (const error of errors)
        expect(error.startsWith(`${command} `)).toBe(true);
      expect(errors.at(-1)).toMatch(
        new RegExp(`^${command} init can't ask "[^"]+" without a terminal`),
      );
      expect(errors[0]).toBe(`${command} schema takes no arguments.`);
    },
  );
});

describe('ranges in typed answers', () => {
  it('picks competitors 2-4 and stacks 1-2, refusing a range backwards, from 0 or past the list', async () => {
    nextApp();
    const keys = CATEGORY_TOOLS.payments!;
    const { ctx, errors } = context(MACHINE(), [
      '2',
      'none',
      '4-2',
      '0-3',
      '1-99',
      '2-4',
      '4-2',
      '0-3',
      '1-99',
      '1-2',
      '',
      '',
      'checkout',
    ]);
    expect(await main(['init'], ctx)).toBe(0);
    const stacks = setupEnvironments('payments').map((env) => env.slug);
    expect(errors).toEqual([
      ...['4-2', '0-3', '1-99'].map(
        (entry) =>
          `${entry} isn't on the list. Give numbers from 1 to ${keys.length}, or all.`,
      ),
      ...['4-2', '0-3', '1-99'].map(
        (entry) =>
          `${entry} isn't a stack for payments. Give repo, all, or numbers from 1 to ${stacks.length}.`,
      ),
    ]);
    expect(setup('checkout')).toMatchObject({
      tools: { competitors: keys.slice(1, 4) },
      stacks: stacks.slice(0, 2),
    });
  });
});

describe('agentpicks catalogue', () => {
  const run = async (argv: string[]) => {
    const { ctx, lines, errors } = context(MACHINE(), null);
    const code = await main(['catalogue', ...argv], ctx);
    return { code, lines, errors };
  };
  const pairs = (items: { slug: string; name: string }[]) =>
    items.map(({ slug, name }) => ({ slug, name }));

  it('lists every template and the stacks a job line can run in, as text and JSON', async () => {
    const text = await run([]);
    expect(text.code).toBe(0);
    expect(text.lines[0]).toBe('Templates:');
    for (const category of CATEGORY_REQUESTS)
      expect(
        text.lines.some((line) =>
          new RegExp(`^  ${category.slug} +${category.name}$`).test(line),
        ),
        category.slug,
      ).toBe(true);
    expect(text.lines).toContain('Stacks a job line can run in:');

    const json = await run(['--json']);
    expect(json.code).toBe(0);
    expect(JSON.parse(json.lines.join('\n'))).toEqual({
      categories: pairs(CATEGORY_REQUESTS),
      stacks: pairs(setupEnvironments('job-')),
    });
  });

  it("lists a category's tool keys and stacks, as text and JSON", async () => {
    const text = await run(['authentication']);
    expect(text.code).toBe(0);
    expect(text.lines[0]).toMatch(/^ {2}authentication +Authentication$/);
    for (const key of CATEGORY_TOOLS.authentication!)
      expect(text.lines).toContain(`  ${key}`);
    expect(text.lines).toContain('Stacks:');

    const json = await run(['authentication', '--json']);
    expect(JSON.parse(json.lines.join('\n'))).toEqual({
      category: { slug: 'authentication', name: 'Authentication' },
      tools: CATEGORY_TOOLS.authentication,
      stacks: pairs(setupEnvironments('authentication')),
    });
  });

  it('refuses an unknown category, naming agentpicks catalogue', async () => {
    const { code, errors } = await run(['invoicing', '--json']);
    expect(code).toBe(1);
    expect(errors).toEqual([
      'There is no template invoicing. List them with: agentpicks catalogue',
    ]);
  });
});
