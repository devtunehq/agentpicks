/**
 * ABOUTME: Drives `agentpicks push` for a setup file started from a template against a fake DevTune: an `init --from`
 * file with no setup of its template saves a new one through PUT agent-picks/setup naming it by `common job`, sending
 * every request it holds, and keeps `from:`; with an unedited copy of the template it links to that copy as an older
 * file does, writing in what the older file left to its template; a linked copy's file that lost `from:` still saves
 * as the copy; an older file that leaves its job line, requests and tools.others to the template gets them written in
 * after a save or when push finds it in sync, and a refused push leaves any file as it was. A kept run of an older file
 * still matches once push fills its add request in. A job line of the file's own saves as a copy of the template; a
 * setup on a public template refuses one, as a linked setup refuses a from: other than its template. A linked copy
 * that adds a tool keeps its DevTune name, and one made before its template gained a tool keeps the template's name
 * and runs as custom. `pull` writes a copy's job line and every request, so push finds the pulled file in sync with
 * nothing to fill, while the names, list and push keep the compact shape.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse, stringify } from 'yaml';

import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { fileDigest, runDigest } from '../setup/digest';
import { devtuneSetupFile, devtuneSetupNames } from '../setup/link';
import { resolveSetup } from '../setup/resolve';
import { templateContent } from '../setup/template';
import {
  refused,
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
} from './fake-devtune';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';
import { templateFill } from './push-fill';
import { pushRequest } from './push-payload';

const D = (c: string) => c.repeat(64);
const COPY_ID = '1a000000-0000-4000-8000-000000000002';
const NEXTJS = { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' };
const ERRORS = findCategoryRequests('error-tracking')!;
const SIGNED_IN = {
  DEVTUNE_API_KEY: TARGET.apiKey,
  DEVTUNE_PROJECT_ID: TARGET.projectId,
  DEVTUNE_API_BASE_URL: TARGET.baseUrl,
};

const TEMPLATE_TOOLS = CATEGORY_TOOLS['error-tracking']!;
const OTHERS = TEMPLATE_TOOLS.filter((key) => key !== 'sentry');

/** The project's unedited copy of error-tracking, with Sentry as its tool and the template's tools. */
function copySetup(digest = D('b')) {
  return {
    id: COPY_ID,
    slug: 'error-tracking-copy',
    name: 'Error tracking',
    kind: 'copy' as const,
    common_job: 'error-tracking',
    snapshot_digest: digest,
    requests: Object.fromEntries(
      ['add', 'recommend', 'hosted', 'improve'].map((intent) => [
        intent,
        ERRORS.prompts.find((p) => p.intent === intent)?.text ?? null,
      ]),
    ),
    tools: TEMPLATE_TOOLS.map((tool_key) => ({
      tool_key,
      display_name: tool_key === 'sentry' ? 'Sentry' : tool_key,
      brand_domain: tool_key === 'sentry' ? 'sentry.io' : null,
      signals: null,
    })),
    own_tool_key: 'sentry',
    competitor_tool_keys: [],
    environments: [NEXTJS],
    agent_models: [{ agent: 'codex', model: 'gpt-6.2-sol' }],
    building_blocks: null,
  };
}

/** What `init --from error-tracking --tool sentry --stack nextjs --agent codex` writes. */
const SEEDED = {
  from: 'error-tracking',
  ...templateContent('error-tracking'),
  tools: { own: 'sentry', others: OTHERS },
  stacks: ['nextjs'],
  agents: ['codex'],
};

/** The same setup as older `init --from` wrote it: its job line, requests and other tools left to the template. */
const OLDER = {
  from: 'error-tracking',
  tools: { own: 'sentry' },
  stacks: ['nextjs'],
  agents: ['codex'],
};

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-push-template-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

const path = () => join(repo, 'agentpicks', 'errors.yaml');
const write = (file: object) => writeFileSync(path(), stringify(file));
const text = () => readFileSync(path(), 'utf8');

function context() {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({ env: SIGNED_IN }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: true,
  };
  return { ctx, lines, errors };
}

const puts = (calls: ReturnType<typeof stubFetch>) =>
  calls.filter((call) => call.method === 'PUT');

describe('push of a file started from a common job', () => {
  it('saves a new copy by common job in the job shape with its job line, every request and its full tool list, keeps from:, and fills nothing in', async () => {
    write(SEEDED);
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const { ctx, lines, errors } = context();
    expect(await main(['push', 'errors'], ctx)).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toEqual([
      'Pushed agentpicks/errors.yaml to DevTune and linked it.',
    ]);
    const [save] = puts(calls);
    expect(save!.url).toBe(SETUPS);
    // DevTune's common job may word a request or hold a tool differently from this version's, so a new copy sends the
    // file's own.
    expect(JSON.parse(save!.body!)).toEqual({
      line: ERRORS.name,
      common_job: 'error-tracking',
      requests: SEEDED.requests,
      tools: TEMPLATE_TOOLS.map((tool_key) => ({ tool_key })),
      own_tool_key: 'sentry',
      competitor_tool_keys: [],
      environment_ids: [NEXTJS.id],
      agent_models: [{ agent: 'codex', model: 'gpt-6.2-sol' }],
      snapshot_digest: null,
    });
    expect(parse(text())).toMatchObject({ ...SEEDED, id: COPY_ID });
  });

  it("saves exactly the file's tools on a new copy, leaving out a tool DevTune's common job holds that the file doesn't list", async () => {
    const [dropped, ...kept] = OTHERS;
    write({ ...SEEDED, tools: { own: 'sentry', others: kept } });
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const { ctx, errors } = context();
    expect(await main(['push', 'errors'], ctx), errors.join('\n')).toBe(0);
    const { tools } = JSON.parse(puts(calls)[0]!.body!);
    expect(tools).toEqual(
      ['sentry', ...kept].map((tool_key) => ({ tool_key })),
    );
    expect(tools).not.toContainEqual({ tool_key: dropped });
  });

  it.each([
    ['written out', SEEDED, []],
    [
      'left to the common job',
      OLDER,
      [
        'Wrote job, requests.add, requests.recommend, requests.hosted, tools.others from error-tracking into agentpicks/errors.yaml, which left them to its common job.',
      ],
    ],
  ])(
    "links to the project's unedited copy of its common job it says, with its requests %s, and is in sync after",
    async (_case, file, filled) => {
      write(file);
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([copySetup()])],
      });
      const { ctx, lines, errors } = context();
      expect(await main(['push', 'errors'], ctx)).toBe(0);
      expect(errors).toEqual([]);
      expect(lines).toEqual([
        'Linked agentpicks/errors.yaml to job error-tracking, which DevTune already holds.',
        ...filled,
      ]);
      expect(puts(calls)).toEqual([]);
      expect(parse(text())).toMatchObject({
        ...SEEDED,
        id: COPY_ID,
        synced: { setup: D('b') },
      });
      const again = stubFetch({
        [`GET ${SETUPS}`]: [setupList([copySetup()])],
      });
      const second = context();
      expect(await main(['push', 'errors'], second.ctx)).toBe(0);
      expect(second.lines).toEqual([
        'agentpicks/errors.yaml is in sync with DevTune; nothing to push.',
      ]);
      expect(puts(again)).toEqual([]);
    },
  );

  it('writes what an older linked file left to its common job into it when push finds it in sync, saving nothing', async () => {
    write({
      ...OLDER,
      id: COPY_ID,
      synced: { setup: D('b'), file: fileDigest(OLDER) },
    });
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
    });
    const { ctx, lines, errors } = context();
    expect(await main(['push', 'errors'], ctx)).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toEqual([
      'agentpicks/errors.yaml is in sync with DevTune; nothing to push.',
      'Wrote job, requests.add, requests.recommend, requests.hosted, tools.others from error-tracking into agentpicks/errors.yaml, which left them to its common job.',
    ]);
    expect(puts(calls)).toEqual([]);
    expect(parse(text())).toMatchObject({
      ...SEEDED,
      id: COPY_ID,
      synced: { setup: D('b'), file: fileDigest(SEEDED) },
    });
    const again = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
    });
    const second = context();
    expect(await main(['push', 'errors'], second.ctx)).toBe(0);
    expect(second.lines).toEqual([
      'agentpicks/errors.yaml is in sync with DevTune; nothing to push.',
    ]);
    expect(puts(again)).toEqual([]);
  });

  it("saves a linked copy's file that lost from: as the copy, never as a blank job", () => {
    const { from: _from, ...file } = SEEDED;
    const { catalogue } = setupList([]).body.data;
    const list = { jobs: [copySetup()], catalogue };
    const { body } = pushRequest(
      { ...file, id: COPY_ID },
      copySetup(),
      list,
      'agentpicks/errors.yaml',
    );
    expect(body).toMatchObject({
      line: ERRORS.name,
      common_job: 'error-tracking',
      job: COPY_ID,
      own_tool_key: 'sentry',
    });
    expect(body).not.toHaveProperty('building_blocks');
  });

  it('writes the job line and requests an older file left to its common job into it after a save, keeping from:', async () => {
    write({ ...OLDER, agents: ['claude-code'] });
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const { ctx, lines, errors } = context();
    expect(await main(['push', 'errors', '--link'], ctx)).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toContain(
      'Wrote job, requests.add, requests.recommend, requests.hosted, tools.others from error-tracking into agentpicks/errors.yaml, which left them to its common job.',
    );
    // The copy saves in the job shape with the requests it holds, which are its template's.
    expect(JSON.parse(puts(calls)[0]!.body!).requests).toEqual(SEEDED.requests);
    expect(parse(text())).toMatchObject({
      ...SEEDED,
      agents: ['claude-code'],
      id: COPY_ID,
      synced: { setup: D('c') },
    });
    const list = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup(D('c'))])],
    });
    const again = context();
    expect(await main(['push', 'errors'], again.ctx)).toBe(0);
    expect(again.lines).toEqual([
      'agentpicks/errors.yaml is in sync with DevTune; nothing to push.',
    ]);
    expect(puts(list)).toEqual([]);
  });

  it.each([
    ['a new job', SEEDED, [], { common_job: 'error-tracking' }],
    [
      "a linked copy's file",
      { ...SEEDED, id: COPY_ID, synced: { setup: D('b'), file: D('f') } },
      [copySetup()],
      { job: COPY_ID, common_job: 'error-tracking' },
    ],
  ])(
    'saves the job line of %s as a copy of its common job',
    async (_case, file, setups, ids) => {
      write({ ...file, job: 'Error tracking for the API' });
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList(setups)],
        [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
      });
      const { ctx, errors } = context();
      expect(await main(['push', 'errors'], ctx), errors.join('\n')).toBe(0);
      const body = JSON.parse(puts(calls)[0]!.body!);
      expect(body).toMatchObject({
        line: 'Error tracking for the API',
        ...ids,
      });
      expect(
        body.tools.map((tool: { tool_key: string }) => tool.tool_key),
      ).toEqual(TEMPLATE_TOOLS);
      expect(parse(text())).toMatchObject({
        job: 'Error tracking for the API',
      });
    },
  );

  it("saves a linked copy's add request left out, then asked again, both in the job shape", async () => {
    write({
      ...SEEDED,
      requests: { ...SEEDED.requests, add: null },
      id: COPY_ID,
      synced: { setup: D('b'), file: D('f') },
    });
    const omitted = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const first = context();
    expect(
      await main(['push', 'errors'], first.ctx),
      first.errors.join('\n'),
    ).toBe(0);
    expect(JSON.parse(puts(omitted)[0]!.body!)).toMatchObject({
      line: ERRORS.name,
      job: COPY_ID,
      common_job: 'error-tracking',
      requests: { add: 'omitted', recommend: SEEDED.requests?.recommend },
    });

    const add = SEEDED.requests?.add;
    write({ ...parse(text()), requests: { ...SEEDED.requests, add } });
    const held = copySetup(D('c'));
    const restored = stubFetch({
      [`GET ${SETUPS}`]: [
        setupList([{ ...held, requests: { ...held.requests, add: null } }]),
      ],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('d'))],
    });
    const again = context();
    expect(
      await main(['push', 'errors'], again.ctx),
      again.errors.join('\n'),
    ).toBe(0);
    expect(JSON.parse(puts(restored)[0]!.body!)).toMatchObject({
      line: ERRORS.name,
      requests: { add, recommend: SEEDED.requests?.recommend },
    });
  });

  it("saves a copy's job line reset to the common job's name, after a push that gave it one of its own", async () => {
    const OWN = 'Error tracking for the API';
    write({
      ...SEEDED,
      job: OWN,
      id: COPY_ID,
      synced: { setup: D('b'), file: D('f') },
    });
    const first = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const customised = context();
    expect(
      await main(['push', 'errors'], customised.ctx),
      customised.errors.join('\n'),
    ).toBe(0);
    expect(JSON.parse(puts(first)[0]!.body!).line).toBe(OWN);

    writeFileSync(path(), text().replace(`job: ${OWN}`, `job: ${ERRORS.name}`));
    const reset = stubFetch({
      [`GET ${SETUPS}`]: [setupList([{ ...copySetup(D('c')), name: OWN }])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('d'))],
    });
    const again = context();
    expect(
      await main(['push', 'errors'], again.ctx),
      again.errors.join('\n'),
    ).toBe(0);
    expect(JSON.parse(puts(reset)[0]!.body!)).toMatchObject({
      line: ERRORS.name,
      job: COPY_ID,
      common_job: 'error-tracking',
    });
    expect(parse(text())).toMatchObject({
      job: ERRORS.name,
      synced: { setup: D('d') },
    });
  });

  it.each([
    [
      'a job line of its own onto a common job itself',
      { ...SEEDED, job: 'Error tracking for the API' },
      { ...copySetup(), kind: 'common' as const, name: ERRORS.name },
      /common job itself.*job: Error tracking for the API.*remove id and synced/,
    ],
    [
      'a from: other than the common job its job started from',
      { ...SEEDED, from: 'transactional-email' },
      copySetup(),
      /from: transactional-email.*started from error-tracking.*common job is fixed/,
    ],
    [
      'a from: onto a job of its own',
      SEEDED,
      {
        ...copySetup(),
        kind: 'own' as const,
        common_job: null,
      },
      /job of its own.*Remove from:/,
    ],
    [
      'a from: other than its job started from, in a file an older push left in sync',
      { ...OLDER, from: 'transactional-email' },
      copySetup(),
      /from: transactional-email.*started from error-tracking.*common job is fixed/,
    ],
  ])(
    'refuses %s before writing the file or saving',
    async (_case, file, setup, message) => {
      write({
        ...file,
        id: COPY_ID,
        synced: {
          setup: D('b'),
          // A file without a job line here is one an older push left in sync; the rest changed since.
          file: 'job' in file ? D('f') : fileDigest(file),
        },
      });
      const before = text();
      const calls = stubFetch({
        [`GET ${SETUPS}`]: [setupList([setup])],
      });
      const { ctx, errors } = context();
      expect(await main(['push', 'errors'], ctx)).toBe(1);
      expect(errors.join('\n')).toMatch(message);
      expect(puts(calls)).toEqual([]);
      expect(text()).toBe(before);
    },
  );

  it("keeps a linked copy's DevTune name when an older file that leaves its job line out adds a tool of its own", () => {
    const { catalogue } = setupList([]).body.data;
    const copy = { ...copySetup(), name: 'Error tracking 2' };
    const { file, filled } = templateFill(
      {
        ...OLDER,
        id: COPY_ID,
        tools: {
          own: {
            key: 'acme-errors',
            name: 'Acme Errors',
            signals: { packages: { npm: ['@acme/errors'] } },
          },
        },
      },
      copy,
    );
    expect(file.job).toBe('Error tracking 2');
    expect(filled).toContain('job');
    const { body } = pushRequest(
      file,
      copy,
      { jobs: [copy], catalogue },
      'agentpicks/errors.yaml',
    );
    expect(body.line).toBe('Error tracking 2');
  });

  it.each([
    ['an older file', OLDER],
    ['a file written out', SEEDED],
  ])(
    'leaves %s as it was when DevTune refuses the save',
    async (_case, file) => {
      write(file);
      const before = text();
      stubFetch({
        [`GET ${SETUPS}`]: [setupList([])],
        [`PUT ${SETUPS}`]: [
          refused(403, 'agent_not_in_plan', "The plan doesn't include Codex."),
        ],
      });
      const { ctx, errors } = context();
      expect(await main(['push', 'errors'], ctx)).toBe(1);
      expect(errors.join('\n')).toContain("The plan doesn't include Codex.");
      expect(text()).toBe(before);
    },
  );

  it("keeps the common job's name for a copy made before its common job gained a tool, which runs as custom on the tools it holds", () => {
    const older = { ...copySetup(), tools: copySetup().tools.slice(0, -1) };
    const missing = TEMPLATE_TOOLS.at(-1)!;
    expect(devtuneSetupNames([older]).get(COPY_ID)).toBe('error-tracking');
    const pulled = devtuneSetupFile(older);
    if (!('file' in pulled)) throw new Error(pulled.problem);
    expect(pulled.file.tools?.others).toEqual(OTHERS.slice(0, -1));
    const resolved = resolveSetup('error-tracking', pulled.file, older.tools);
    if (!('setup' in resolved))
      throw new Error(JSON.stringify(resolved.problems));
    expect(resolved.setup.customReason).toBe(
      `it doesn't measure ${missing}, which error-tracking does`,
    );
    expect(resolved.setup.category).toBeNull();
  });

  it("moves a linked older file's tools between roles, fills tools.others from the rest DevTune holds, and leaves a file validate passes", async () => {
    write({
      ...OLDER,
      tools: { own: 'bugsnag', competitors: ['sentry'] },
      id: COPY_ID,
      synced: { setup: D('b'), file: D('f') },
    });
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const { ctx, errors } = context();
    expect(await main(['push', 'errors'], ctx), errors.join('\n')).toBe(0);
    const rest = TEMPLATE_TOOLS.filter(
      (key) => key !== 'bugsnag' && key !== 'sentry',
    );
    expect(parse(text()).tools).toEqual({
      own: 'bugsnag',
      competitors: ['sentry'],
      others: rest,
    });
    expect(JSON.parse(puts(calls)[0]!.body!)).toMatchObject({
      own_tool_key: 'bugsnag',
      competitor_tool_keys: ['sentry'],
      tools: ['bugsnag', 'sentry', ...rest].map((tool_key) =>
        expect.objectContaining({ tool_key }),
      ),
    });
    const validate = context();
    expect(
      await main(['validate', 'errors'], validate.ctx),
      validate.errors.join('\n'),
    ).toBe(0);
  });

  it('writes the job line of a copy with one of its own on pull, and names it by that line', () => {
    const own = { ...copySetup(), name: 'Error tracking for the API' };
    const pulled = devtuneSetupFile(own);
    if (!('file' in pulled)) throw new Error(pulled.problem);
    expect(pulled.file).toMatchObject({
      from: 'error-tracking',
      job: 'Error tracking for the API',
    });
    expect(devtuneSetupNames([own]).get(COPY_ID)).not.toBe('error-tracking');
    expect(devtuneSetupFile(copySetup())).not.toHaveProperty('file.job');
  });

  it('covers the measured tools in a run digest, giving an older file the digest it gives once its tools are written in', () => {
    const written = { ...OLDER, tools: { ...OLDER.tools, others: OTHERS } };
    expect(runDigest(written)).toBe(runDigest(OLDER));
    expect(runDigest(written, 'use')).toBe(runDigest(OLDER, 'use'));
    for (const others of [
      OTHERS.slice(1),
      [...OTHERS, 'clerk'],
      [
        ...OTHERS.slice(1),
        {
          key: OTHERS[0]!,
          name: 'Bugsnag',
          signals: { packages: { npm: ['@acme/bugsnag'] } },
        },
      ],
    ])
      expect(
        runDigest({ ...OLDER, tools: { ...OLDER.tools, others } }),
      ).not.toBe(runDigest(OLDER));
  });

  it("keeps a kept run's add digest when push writes the common job's add request in", () => {
    const filled = {
      ...OLDER,
      ...templateContent('error-tracking'),
    };
    expect(runDigest(filled)).toBe(runDigest(OLDER));
    expect(
      runDigest({
        ...filled,
        requests: { ...filled.requests, add: 'Add error tracking to the API.' },
      }),
    ).not.toBe(runDigest(OLDER));
  });
});

describe('pull of a copy of a common job', () => {
  const USE = 'Add error tracking to this app with Sentry.';
  const published = (intent: string) =>
    ERRORS.prompts.find((p) => p.intent === intent)!.text;
  const full = (setup: Parameters<typeof devtuneSetupFile>[0]) => {
    const mapped = devtuneSetupFile(setup, { full: true });
    if (!('file' in mapped)) throw new Error(mapped.problem);
    return mapped.file;
  };

  it("writes an unedited copy's job line, every request and the common job's other tools in the full shape, and keeps the compact shape and name for the rest", () => {
    expect(full(copySetup())).toMatchObject({
      from: 'error-tracking',
      job: ERRORS.name,
      requests: templateContent('error-tracking')!.requests,
      tools: { own: 'sentry', others: OTHERS },
    });
    expect(devtuneSetupFile(copySetup())).not.toHaveProperty('file.job');
    expect(devtuneSetupFile(copySetup())).not.toHaveProperty('file.requests');
    expect(devtuneSetupNames([copySetup()]).get(COPY_ID)).toBe(
      'error-tracking',
    );
  });

  it("writes an edited copy's own job line, changed request and left-out request as they are, beside the common job's", () => {
    const edited = {
      ...copySetup(),
      name: 'Error tracking for the API',
      requests: {
        ...copySetup().requests,
        recommend: 'Which error tracker should this API use? Set it up.',
        hosted: null,
      },
    };
    expect(full(edited)).toMatchObject({
      job: 'Error tracking for the API',
      requests: {
        add: published('add'),
        recommend: 'Which error tracker should this API use? Set it up.',
        hosted: null,
      },
    });
    expect(devtuneSetupFile(edited)).toMatchObject({
      file: {
        job: 'Error tracking for the API',
        requests: {
          recommend: 'Which error tracker should this API use? Set it up.',
          hosted: null,
        },
      },
    });
    expect(devtuneSetupFile(edited)).not.toHaveProperty('file.requests.add');
  });

  it('writes a job as it did', () => {
    const job = {
      ...copySetup(),
      kind: 'own' as const,
      name: 'Error tracking for the API',
      common_job: null,
      requests: { ...copySetup().requests, improve: 'Improve error capture.' },
    };
    expect(devtuneSetupFile(job, { full: true })).toEqual(
      devtuneSetupFile(job),
    );
    expect(full(job)).not.toHaveProperty('requests.improve');
  });

  it("writes an unedited copy's file that push finds in sync with nothing to fill, that validate passes, and that resolves as the common job as published", async () => {
    const held = {
      ...copySetup(),
      requests: { ...copySetup().requests, use: USE },
    };
    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const pull = context();
    expect(
      await main(['pull', 'error-tracking'], pull.ctx),
      pull.errors.join('\n'),
    ).toBe(0);
    const pulled = join(repo, 'agentpicks', 'error-tracking.yaml');
    const before = readFileSync(pulled, 'utf8');
    // A fixed past mtime shows the in-sync pull and push below leave the file unwritten, not rewritten with the same bytes.
    const written = new Date('2026-01-01T00:00:00Z');
    utimesSync(pulled, written, written);
    const file = parse(before);
    expect(file).toMatchObject({
      from: 'error-tracking',
      job: ERRORS.name,
      tools: { own: 'sentry', others: OTHERS },
    });
    expect(file.requests).toEqual({
      ...templateContent('error-tracking')!.requests,
      use: USE,
    });

    stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const again = context();
    expect(await main(['pull', 'error-tracking'], again.ctx)).toBe(0);
    expect(again.lines).toEqual([
      'agentpicks/error-tracking.yaml is in sync with DevTune.',
    ]);

    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([held])] });
    const push = context();
    expect(
      await main(['push', 'error-tracking'], push.ctx),
      push.errors.join('\n'),
    ).toBe(0);
    expect(push.lines).toEqual([
      'agentpicks/error-tracking.yaml is in sync with DevTune; nothing to push.',
    ]);
    expect(puts(calls)).toEqual([]);
    expect(readFileSync(pulled, 'utf8')).toBe(before);
    expect(statSync(pulled).mtimeMs).toBe(written.getTime());

    const validate = context();
    expect(
      await main(['validate', 'error-tracking'], validate.ctx),
      validate.errors.join('\n'),
    ).toBe(0);

    const compact = devtuneSetupFile(held);
    if (!('file' in compact)) throw new Error(compact.problem);
    for (const each of [file, compact.file]) {
      const resolved = resolveSetup('error-tracking', each, held.tools);
      if (!('setup' in resolved))
        throw new Error(JSON.stringify(resolved.problems));
      expect(resolved.setup.category).toBe(ERRORS);
      expect(resolved.setup.customReason).toBeNull();
    }
    expect(runDigest(file)).toBe(runDigest(compact.file));
    expect(runDigest(file, 'use')).toBe(runDigest(compact.file, 'use'));
  });
});
