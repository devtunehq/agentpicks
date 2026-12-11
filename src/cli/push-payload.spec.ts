/**
 * ABOUTME: Covers what `agentpicks push` sends for a file's competitors: a customer's setup tracks at most six, so a
 * file listing more is refused before sending, unless the DevTune setup it is linked to already holds more, as a
 * public board does. Template files save their copies in the job shape with their full tool list, a new one naming its
 * template, keeping a copy's name, the tools the fill lists and the file's last-seen snapshot digest; a copy, new or
 * linked, leaves a request out as "omitted" and sends its improve request only when the file changes it, in the job
 * shape too when that is its only change, as is a change to its job line alone; a linked file that lost `from:` saves
 * as the copy its DevTune setup is. A file's use request and success check push in both shapes and pull back as the file wrote them, with or without a DevTune that holds checks, and
 * so do the files a check lists.
 */
import { describe, expect, it } from 'vitest';

import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { devtuneSetupFile } from '../setup/link';
import { SETUP_MAX_COMPETITORS } from '../setup/rules';
import type { DevtuneSetup, DevtuneSetupList } from './devtune-setups';
import { UsageError } from './errors';
import { templateFill } from './push-fill';
import { pushRequest } from './push-payload';

const BOARD = CATEGORY_TOOLS['error-tracking']!;

const LIST: DevtuneSetupList = {
  jobs: [],
  catalogue: {
    common_jobs: [{ slug: 'error-tracking' }],
    environments: [],
    agents: [],
  },
};

/** The DevTune setup a file is linked to, holding `competitors`. */
const linked = (competitors: string[]): DevtuneSetup => ({
  id: 'setup-1',
  slug: 'error-tracking',
  name: 'Error tracking',
  kind: 'common',
  common_job: 'error-tracking',
  snapshot_digest: 'a'.repeat(64),
  requests: {},
  tools: competitors.map((key) => ({
    tool_key: key,
    display_name: key,
    brand_domain: null,
    signals: null,
  })),
  own_tool_key: null,
  competitor_tool_keys: competitors,
  environments: [{ id: 'env-1', slug: 'nextjs' }],
  agent_models: [{ agent: 'codex', model: 'gpt-5' }],
  building_blocks: null,
});

describe('pushRequest competitors', () => {
  const file = (competitors: readonly string[]) => ({
    from: 'error-tracking',
    tools: { competitors: [...competitors] },
  });

  it('refuses a file listing more than six competitors before sending, new or linked to a customer job', () => {
    const seven = BOARD.slice(0, SETUP_MAX_COMPETITORS + 1);
    for (const current of [null, linked(BOARD.slice(0, 2))])
      expect(() =>
        pushRequest(file(seven), current, LIST, 'errors.yaml'),
      ).toThrow(
        new UsageError(
          `errors.yaml: a job tracks at most ${SETUP_MAX_COMPETITORS} competitors, and tools.competitors lists ${SETUP_MAX_COMPETITORS + 1}. Remove 1, then push again.`,
        ),
      );
  });

  it('sends every competitor of a file linked to a public board that already holds them', () => {
    const { body } = pushRequest(
      file(BOARD),
      linked([...BOARD]),
      LIST,
      'errors.yaml',
    );
    expect(body.competitor_tool_keys).toEqual(BOARD);
  });
});

describe('pushRequest category copies adding tools', () => {
  const category = findCategoryRequests('error-tracking')!;
  const list: DevtuneSetupList = {
    ...LIST,
    catalogue: {
      ...LIST.catalogue,
      environments: [{ id: 'env-1', slug: 'nextjs' }],
      agents: [
        { agent: 'codex', models: ['gpt-6.1-sol'], included_in_plan: true },
      ],
    },
  };
  const own = {
    key: 'acme-errors',
    name: 'Acme Errors',
    signals: { packages: { npm: ['@acme/errors'] } },
  };
  const file = {
    from: 'error-tracking',
    tools: { own, competitors: ['clerk'] },
    stacks: ['nextjs'],
    agents: ['codex'],
  };
  const requests = Object.fromEntries(
    category.prompts.map((p) => [p.intent, p.text]),
  );

  it('creates a copy of the common job in the job shape with its requests and its full tool list', () => {
    expect(
      pushRequest(
        { ...file, tools: { ...file.tools, others: BOARD } },
        null,
        list,
        'errors.yaml',
      ),
    ).toEqual({
      localOnly: [],
      body: {
        line: category.name,
        common_job: 'error-tracking',
        requests: {
          add: requests.add,
          recommend: requests.recommend,
          hosted: requests.hosted ?? null,
        },
        tools: [
          {
            tool_key: own.key,
            display_name: own.name,
            brand_domain: null,
            signals: {
              ...own.signals,
              configNames: [],
              importPatterns: [],
              brandDomains: [],
            },
          },
          { tool_key: 'clerk' },
          ...BOARD.map((tool_key) => ({ tool_key })),
        ],
        own_tool_key: own.key,
        competitor_tool_keys: ['clerk'],
        environment_ids: ['env-1'],
        agent_models: [{ agent: 'codex', model: 'gpt-6.1-sol' }],
        snapshot_digest: null,
      },
    });
  });

  it('refuses added tools on a public-category job before choosing a save shape', () => {
    const current = linked(['sentry']);
    expect(() => pushRequest(file, current, list, 'errors.yaml')).toThrow(
      /common job itself.*copy.*pull/i,
    );
    expect(
      pushRequest(
        { ...file, tools: { own: 'sentry' } },
        current,
        list,
        'errors.yaml',
      ).body,
    ).not.toHaveProperty('line');
  });

  it.each(['sentry', 'clerk'])(
    'refuses unheld full catalogue entries for %s in both tool fields',
    (key) => {
      const entry = { ...own, key, name: key };
      for (const field of ['own', 'competitors'] as const) {
        const tools =
          field === 'own' ? { own: entry } : { competitors: [entry] };
        for (const current of [null, { ...linked([]), kind: 'copy' as const }])
          expect(() =>
            pushRequest({ ...file, tools }, current, list, 'errors.yaml'),
          ).toThrow(new RegExp(`tools\\.${field}.*${key}.*key alone`));
      }
    },
  );

  it('keeps full catalogue entries DevTune holds as written', () => {
    const current = {
      ...linked([]),
      kind: 'copy' as const,
      tools: [
        {
          tool_key: 'clerk',
          display_name: 'Clerk',
          brand_domain: null,
          signals: own.signals,
        },
      ],
    };
    const request = pushRequest(
      { ...file, tools: { own: { ...own, key: 'clerk', name: 'Clerk' } } },
      current,
      list,
      'errors.yaml',
    );
    expect(request.body.tools).toContainEqual(
      expect.objectContaining({ tool_key: 'clerk', display_name: 'Clerk' }),
    );
  });

  it('keeps request overrides and hosted omissions, and leaves a request out as "omitted"', () => {
    expect(
      pushRequest(
        {
          ...file,
          requests: {
            add: 'Add error tracking for the app and its workers.',
            hosted: null,
          },
        },
        null,
        list,
        'errors.yaml',
      ).body.requests,
    ).toEqual({
      add: 'Add error tracking for the app and its workers.',
      recommend: requests.recommend,
      hosted: 'omitted',
    });
    expect(
      pushRequest(
        { ...file, requests: { recommend: null } },
        null,
        list,
        'errors.yaml',
      ).body.requests,
    ).toEqual({
      add: requests.add,
      recommend: 'omitted',
      hosted: requests.hosted ?? null,
    });
    // A common job without an improve request: the save refuses one (invalid_job), so push sends it as written.
    const improve = 'Improve error tracking throughout this app.';
    expect(
      pushRequest({ ...file, requests: { improve } }, null, list, 'errors.yaml')
        .body.requests,
    ).toMatchObject({ improve });
  });

  describe('a copy of a common job with an improve request', () => {
    const ci = findCategoryRequests('ci')!;
    const published = Object.fromEntries(
      ci.prompts.map((p) => [p.intent, p.text]),
    );
    const ciList = {
      ...list,
      catalogue: {
        ...list.catalogue,
        common_jobs: [{ slug: 'ci' }],
      },
    };
    const ciFile = { ...file, from: 'ci' };
    const improve = 'Improve the checks for the app and its workers.';
    // A linked copy holding the common job's requests.
    const current = {
      ...linked([]),
      kind: 'copy' as const,
      name: ci.name,
      slug: 'job-ci-copy',
      common_job: 'ci',
      requests: published,
    };
    const push = (
      requests: Record<string, string | null>,
      held: DevtuneSetup | null,
      extra: Record<string, unknown> = {},
    ) =>
      pushRequest({ ...ciFile, requests, ...extra }, held, ciList, 'ci.yaml')
        .body;

    it('sends an improve request only when the file changes it, new or linked', () => {
      expect(push({}, null).requests).not.toHaveProperty('improve');
      expect(push({ improve }, null).requests).toMatchObject({ improve });
      expect(push({ improve: null }, null).requests).toMatchObject({
        improve: 'omitted',
      });
      const pulled = { ...current, requests: { ...published, improve } };
      expect(push({ improve }, pulled).requests).not.toHaveProperty('improve');
      // Deleting it from the file goes back to the common job's.
      expect(push({}, pulled).requests).toMatchObject({
        improve: published.improve,
      });
    });

    it('saves a linked copy whose file changes only its improve request in the job shape', () => {
      const body = push({ improve }, current);
      expect(body).toMatchObject({
        line: ci.name,
        common_job: 'ci',
        job: current.id,
        requests: {
          add: published.add,
          recommend: published.recommend,
          hosted: published.hosted ?? null,
          improve,
        },
      });
      expect(body).not.toHaveProperty('tool_key');
    });

    it("leaves a linked copy's add request out, then asks it again, both in the job shape", () => {
      const omitted = push({ add: null }, current);
      expect(omitted).toMatchObject({
        line: ci.name,
        requests: { add: 'omitted', recommend: published.recommend },
      });
      expect(omitted).not.toHaveProperty('tool_key');
      const restored = push(
        {},
        {
          ...current,
          // DevTune holds add left out.
          requests: Object.fromEntries(
            Object.entries(published).filter(([intent]) => intent !== 'add'),
          ),
        },
      );
      expect(restored).toMatchObject({
        line: ci.name,
        requests: { add: published.add },
      });
      expect(restored).not.toHaveProperty('tool_key');
    });

    it('saves a copy unchanged but for its line in the job shape', () => {
      const body = push({}, current, {
        job: 'Run CI for the app and its workers',
      });
      expect(body).toMatchObject({
        line: 'Run CI for the app and its workers',
        requests: {
          add: published.add,
          recommend: published.recommend,
        },
      });
      expect(body.requests).not.toHaveProperty('improve');
      expect(body).not.toHaveProperty('tool_key');
    });
  });

  it("keeps an existing copy's name, hidden tools, building blocks and last-seen digest", () => {
    const current = {
      ...linked(['sentry']),
      kind: 'copy' as const,
      name: 'Errors for our app',
      building_blocks: null,
      requests,
      snapshot_digest: 'b'.repeat(64),
      own_tool_key: 'old-errors',
      tools: [
        ...linked(['sentry']).tools,
        {
          tool_key: 'old-errors',
          display_name: 'Old Errors',
          brand_domain: null,
          signals: { packages: { npm: ['@acme/old-errors'] } },
        },
        {
          tool_key: 'hidden',
          display_name: 'Hidden',
          brand_domain: null,
          signals: { packages: {} },
        },
      ],
    };
    // push fills an older file's tools.others from what the copy holds before it saves.
    const pushed = pushRequest(
      templateFill(
        { ...file, synced: { file: 'a'.repeat(64), setup: 'a'.repeat(64) } },
        current,
      ).file,
      current,
      list,
      'errors.yaml',
    );
    expect(pushed.body).toHaveProperty('line');
    expect(pushed.body).toMatchObject({
      line: current.name,
      job: current.id,
      snapshot_digest: 'a'.repeat(64),
    });
    expect(pushed.body).not.toHaveProperty('building_blocks');
    // Sentry was the copy's competitor and old-errors its own tool; the file selects neither, and the fill lists both,
    // and the hidden tool, under tools.others, so the copy keeps them.
    for (const tool_key of ['sentry', 'old-errors', 'hidden'])
      expect(pushed.body.tools).toContainEqual(
        expect.objectContaining({ tool_key }),
      );
  });
});

describe('a use request and a success check', () => {
  const USE = 'Add error tracking to this app with Sentry.';
  const COMMAND = 'npm run check:sentry';
  const ERRORS = findCategoryRequests('error-tracking')!;
  /** DevTune's setup for the file, holding `use` and `check` as the setup read returns them. */
  const held = (more: Partial<DevtuneSetup>): DevtuneSetup => ({
    ...linked([]),
    tools: linked(BOARD).tools,
    own_tool_key: 'sentry',
    requests: Object.fromEntries(
      ERRORS.prompts.map((prompt) => [prompt.intent, prompt.text]),
    ),
    ...more,
  });
  const TOOLS = {
    own: 'sentry',
    others: BOARD.filter((key) => key !== 'sentry'),
  };
  const file = {
    from: 'error-tracking',
    tools: TOOLS,
    requests: { use: USE },
    check: { command: COMMAND, timeout: 120 },
    stacks: ['nextjs'],
    agents: ['codex'],
  };
  const STACKS: DevtuneSetupList = {
    ...LIST,
    catalogue: {
      ...LIST.catalogue,
      environments: [{ id: 'env-1', slug: 'nextjs' }],
      agents: [{ agent: 'codex', models: ['gpt-5'], included_in_plan: true }],
    },
  };

  it('pushes both, and pulls them back as the file wrote them', () => {
    const { body } = pushRequest(file, null, STACKS, 'agentpicks/acme.yaml');
    expect(body.requests).toMatchObject({ use: USE });
    expect(body.check).toEqual({
      default: true,
      command: COMMAND,
      timeout: 120,
    });
    const saved = held({
      requests: { ...held({}).requests, use: USE },
      check: body.check as DevtuneSetup['check'],
    });
    const pulled = devtuneSetupFile(saved);
    expect('file' in pulled && pulled.file).toMatchObject({
      requests: { use: USE },
      check: { command: COMMAND, timeout: 120 },
    });
  });

  it("sends neither for a file with none to a DevTune that holds none, and keeps the file's check when DevTune sends none", () => {
    const { body } = pushRequest(
      { from: 'error-tracking', tools: TOOLS, stacks: ['nextjs'] },
      held({}),
      STACKS,
      'agentpicks/acme.yaml',
    );
    expect(body).not.toHaveProperty('check');
    expect(body.requests ?? {}).not.toHaveProperty('use');
    // A DevTune from before setups held checks sends no check field.
    const pulled = devtuneSetupFile(held({}), { check: file.check });
    expect('file' in pulled && pulled.file.check).toEqual(file.check);
    // One that holds the default check sends it, and the file writes none.
    const plain = devtuneSetupFile(
      held({ check: { default: true, command: null, timeout: null } }),
      { check: file.check },
    );
    expect('file' in plain && plain.file).not.toHaveProperty('check');
  });

  it('removes the use request and the check DevTune holds when the file drops them', () => {
    const { body } = pushRequest(
      { from: 'error-tracking', tools: TOOLS, stacks: ['nextjs'] },
      held({
        requests: { ...held({}).requests, use: USE },
        check: { default: false, command: COMMAND, timeout: 120 },
      }),
      STACKS,
      'agentpicks/acme.yaml',
    );
    expect(body.requests).toEqual({ use: 'omitted' });
    expect(body.check).toEqual({ default: true, command: null, timeout: null });
  });

  it("pushes a check's files and pulls them back, and sends none to a DevTune whose check lists none", () => {
    const listed = {
      ...file,
      check: { ...file.check, files: ['smoke.js', 'test/helpers.js'] },
    };
    const { body } = pushRequest(listed, null, STACKS, 'agentpicks/acme.yaml');
    expect(body.check).toEqual({
      default: true,
      command: COMMAND,
      timeout: 120,
      files: ['smoke.js', 'test/helpers.js'],
    });
    const pulled = devtuneSetupFile(
      held({ check: body.check as DevtuneSetup['check'] }),
    );
    expect('file' in pulled && pulled.file.check).toEqual(listed.check);
    // A file listing none sends no files where DevTune lists none, so a DevTune from before files takes it.
    const plain = pushRequest(file, held({}), STACKS, 'agentpicks/acme.yaml');
    expect(plain.body.check).not.toHaveProperty('files');
  });

  it('keeps the files DevTune lists when a file pulled by an older agentpicks, which wrote none, changes only the time limit', () => {
    const listing = held({
      check: {
        default: true,
        command: COMMAND,
        timeout: 120,
        files: ['smoke.js'],
      },
    });
    // agentpicks 0.9.0 drops the files key it doesn't know, so the file it pulled holds none.
    const pulled = { ...file, check: { command: COMMAND, timeout: 120 } };
    const { body } = pushRequest(
      { ...pulled, check: { ...pulled.check, timeout: 60 } },
      listing,
      STACKS,
      'agentpicks/acme.yaml',
    );
    expect(body.check).toEqual({
      default: true,
      command: COMMAND,
      timeout: 60,
    });
  });

  it('clears the files DevTune lists when the file sets files: []', () => {
    const { body } = pushRequest(
      { ...file, check: { ...file.check, files: [] } },
      held({
        check: {
          default: true,
          command: COMMAND,
          timeout: 120,
          files: ['smoke.js'],
        },
      }),
      STACKS,
      'agentpicks/acme.yaml',
    );
    expect(body.check).toEqual({
      default: true,
      command: COMMAND,
      timeout: 120,
      files: [],
    });
  });

  it('carries both in the job shape for a job', () => {
    const { body } = pushRequest(
      {
        job: 'Add feature flags',
        requests: {
          add: 'Add feature flags to this app, and put a new checkout page behind one.',
          recommend:
            'What should I use for feature flags here? Pick one and set it up.',
          use: 'Add feature flags to this app with flagkit.',
        },
        tools: {
          own: {
            key: 'flagkit',
            name: 'flagkit',
            signals: { packages: { npm: ['@acme/flagkit'] } },
          },
        },
        check: { default: false, command: COMMAND },
        stacks: ['nextjs'],
        agents: ['codex'],
      },
      null,
      STACKS,
      'agentpicks/flags.yaml',
    );
    expect(body).toHaveProperty('line');
    expect(body.requests).toMatchObject({
      use: 'Add feature flags to this app with flagkit.',
    });
    expect(body.check).toEqual({
      default: false,
      command: COMMAND,
      timeout: null,
    });
  });
});
