/**
 * ABOUTME: Drives `agentpicks push` for a setup file the project already has a setup of, against a fake DevTune: off a
 * terminal it refuses naming `--link --setup <id>` and `--new`, and each command it names saves as it says; on a
 * terminal it prints what replacing the setup changes and asks whether to replace it, save the file as a new setup
 * beside it, or skip the file, and each choice does that for that file alone. A job's file is offered no new setup, and
 * `--json` never asks. Where another setup file is linked to that setup, a template's file is offered or named only the
 * new setup.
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
import { parse, stringify } from 'yaml';

import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { templateContent } from '../setup/template';
import {
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
} from './fake-devtune';
import { fakeHost } from './fake-host';
import type { MenuQuestion } from './init-menu';
import { main, type CliContext } from './main';
import { PUSH_CHOICES, type PushChoice } from './push-command';
import { suggestedCommands } from './suggested-command';

const D = (c: string) => c.repeat(64);
const COPY_ID = '1a000000-0000-4000-8000-000000000002';
const NEW_ID = '1a000000-0000-4000-8000-000000000003';
const JOB_ID = '1a000000-0000-4000-8000-000000000004';
const NEXTJS = { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' };
const TEMPLATE = templateContent('error-tracking')!;
const TOOLS = CATEGORY_TOOLS['error-tracking']!;
const OTHERS = TOOLS.filter((key) => key !== 'sentry');
const SIGNED_IN = {
  DEVTUNE_API_KEY: TARGET.apiKey,
  DEVTUNE_PROJECT_ID: TARGET.projectId,
  DEVTUNE_API_BASE_URL: TARGET.baseUrl,
};

/** The project's unedited copy of error-tracking, with Sentry as its tool. */
function copySetup() {
  return {
    id: COPY_ID,
    category_id: 'c1000000-0000-4000-8000-000000000001',
    category_slug: 'error-tracking-copy',
    name: 'Error tracking',
    kind: 'copy' as const,
    source_category_slug: 'error-tracking',
    source_category_id: 'c0000000-0000-4000-8000-000000000001',
    snapshot_digest: D('b'),
    requests: { ...TEMPLATE.requests, improve: null },
    tools: TOOLS.map((tool_key) => ({
      tool_key,
      display_name: tool_key,
      brand_domain: null,
      signals: null,
    })),
    own_tool_key: 'sentry',
    competitor_tool_keys: [],
    environments: [NEXTJS],
    agent_models: [{ agent: 'codex', model: 'gpt-6.2-sol' }],
    building_blocks: null,
  };
}

/** The project's job of adding feature flags, with Acme Flags as its tool. */
function jobSetup() {
  return {
    id: JOB_ID,
    category_id: 'c1000000-0000-4000-8000-000000000004',
    category_slug: 'job-add-feature-flags',
    name: 'Add feature flags',
    kind: 'job' as const,
    source_category_slug: null,
    source_category_id: null,
    snapshot_digest: D('a'),
    requests: {
      add: 'Add feature flags to this app.',
      recommend: 'Recommend a feature flag service for this app.',
      hosted: null,
      improve: null,
    },
    tools: [
      {
        tool_key: 'acme-flags',
        display_name: 'Acme Flags',
        brand_domain: 'acme.dev',
        signals: { packages: { npm: ['@acme/flags'] } },
      },
    ],
    own_tool_key: 'acme-flags',
    competitor_tool_keys: [],
    environments: [NEXTJS],
    agent_models: [{ agent: 'codex', model: 'gpt-6.2-sol' }],
    building_blocks: null,
  };
}

/** What `init --from error-tracking` writes, with a use request the project's copy doesn't hold. */
const UNLINKED = {
  from: 'error-tracking',
  ...TEMPLATE,
  requests: { ...TEMPLATE.requests, use: 'Add Sentry to this app.' },
  tools: { own: 'sentry', others: OTHERS },
  stacks: ['nextjs'],
  agents: ['codex'],
};

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-push-conflict-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

const path = (name = 'errors') => join(repo, 'agentpicks', `${name}.yaml`);
const write = (file: object, name = 'errors') =>
  writeFileSync(path(name), stringify(file));
const read = (name = 'errors') => parse(readFileSync(path(name), 'utf8'));

/** The setups these tests' menus name. */
const NAMES = ['error-tracking', 'add-feature-flags'];

/** The choice each item of a menu question is, by key, and the one the cursor starts on. */
function choicesOf(question: MenuQuestion) {
  const keys = question.items.map(
    (item) =>
      (Object.keys(PUSH_CHOICES) as PushChoice[]).find((key) =>
        NAMES.some((name) => PUSH_CHOICES[key](name) === item),
      )!,
  );
  return { keys, initial: keys[question.chosen[0]!] };
}

/** A context off a terminal, or on one whose menu answers each question with the next of `answers`. */
function context(answers?: PushChoice[]) {
  const lines: string[] = [];
  const errors: string[] = [];
  const questions: MenuQuestion[] = [];
  const ctx: CliContext = {
    io: fakeHost({ env: SIGNED_IN }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: answers !== undefined,
    interactive: answers !== undefined,
    menu:
      answers &&
      (() => async (question) => {
        questions.push(question);
        return [choicesOf(question).keys.indexOf(answers.shift()!)];
      }),
  };
  return { ctx, lines, errors, questions };
}

const puts = (calls: ReturnType<typeof stubFetch>) =>
  calls
    .filter((call) => call.method === 'PUT')
    .map((call) => JSON.parse(call.body!) as Record<string, unknown>);

/** The commands the refusal of agentpicks/errors.yaml names: replacing the project's copy, or a new setup beside it. */
const NAMED = [
  ['push', 'errors', '--link', '--setup', COPY_ID],
  ['push', 'errors', '--new'],
];

describe('push of a file whose template the project has a setup of', () => {
  it('refuses off a terminal naming --link --setup and --new, and each command it names saves as it says', async () => {
    write(UNLINKED);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const refused = context();
    expect(await main(['push', 'errors'], refused.ctx)).toBe(1);
    expect(refused.errors).toHaveLength(1);
    expect(refused.errors[0]).toContain('error-tracking');
    const [link, add] = suggestedCommands(refused.errors[0]!);
    expect([link, add]).toEqual(NAMED);

    const replaced = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const linked = context();
    expect(await main(link!, linked.ctx), linked.errors.join('\n')).toBe(0);
    expect(puts(replaced)).toMatchObject([
      { setup: COPY_ID, snapshot_digest: D('b') },
    ]);
    expect(read()).toMatchObject({ id: COPY_ID });

    write(UNLINKED);
    const added = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(NEW_ID, 'error-tracking-copy-2', D('e'))],
    });
    const beside = context();
    expect(await main(add!, beside.ctx), beside.errors.join('\n')).toBe(0);
    expect(puts(added)).toMatchObject([
      { new_setup: true, snapshot_digest: null },
    ]);
    expect(read()).toMatchObject({ id: NEW_ID });
  });

  it('names a setup pushed by its path as that path in the --link hint', async () => {
    mkdirSync(join(repo, 'examples'));
    writeFileSync(
      join(repo, 'examples', 'my errors.yaml'),
      stringify(UNLINKED),
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const push = context();
    expect(await main(['push', 'examples/my errors.yaml'], push.ctx)).toBe(1);
    expect(push.errors).toHaveLength(1);
    expect(suggestedCommands(push.errors[0]!)).toEqual([
      ['push', 'examples/my errors.yaml', '--link', '--setup', COPY_ID],
      ['push', 'examples/my errors.yaml', '--new'],
    ]);
  });

  it('on a terminal, prints what replacing the setup changes and replaces it when chosen', async () => {
    write(UNLINKED);
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const { ctx, lines, errors, questions } = context(['replace']);
    expect(await main(['push', 'errors'], ctx), errors.join('\n')).toBe(0);
    expect(questions.map(choicesOf)).toEqual([
      { keys: ['replace', 'new', 'skip'], initial: 'skip' },
    ]);
    // What replacing changes, before the choice: the use request the copy doesn't hold.
    expect(lines.join('\n')).toContain('requests.use');
    expect(puts(calls)).toMatchObject([{ setup: COPY_ID }]);
    expect(read()).toMatchObject({ id: COPY_ID });
  });

  it('on a terminal, saves the file as a new setup beside it when chosen', async () => {
    write(UNLINKED);
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(NEW_ID, 'error-tracking-copy-2', D('e'))],
    });
    const { ctx, errors } = context(['new']);
    expect(await main(['push', 'errors'], ctx), errors.join('\n')).toBe(0);
    expect(puts(calls)).toMatchObject([
      { new_setup: true, snapshot_digest: null },
    ]);
    expect(read()).toMatchObject({ id: NEW_ID });
  });

  it('skips only the file whose menu says so in a push of every file, which still exits 1', async () => {
    write(UNLINKED, 'errors-a');
    write(UNLINKED, 'errors-b');
    const before = readFileSync(path('errors-a'), 'utf8');
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(COPY_ID, 'error-tracking-copy', D('c'))],
    });
    const { ctx, errors, questions } = context(['skip', 'replace']);
    expect(await main(['push'], ctx)).toBe(1);
    expect(questions).toHaveLength(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('agentpicks/errors-a.yaml');
    expect(errors[0]).not.toContain('errors-b');
    expect(puts(calls)).toMatchObject([{ setup: COPY_ID }]);
    expect(readFileSync(path('errors-a'), 'utf8')).toBe(before);
    expect(read('errors-b')).toMatchObject({ id: COPY_ID });
  });

  it('never asks with --json, which lists the refusal', async () => {
    write(UNLINKED);
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const { ctx, lines, questions } = context(['replace']);
    expect(await main(['push', 'errors', '--json'], ctx)).toBe(1);
    expect(questions).toEqual([]);
    const [entry] = JSON.parse(lines.join('\n')).setups;
    expect(entry).toMatchObject({ result: 'refused', id: null });
    expect(suggestedCommands(entry.problem)).toEqual(NAMED);
  });

  it("offers a job's file no new setup, since a job saves onto the setup of its job line", async () => {
    write(
      {
        job: 'Add feature flags',
        requests: {
          add: 'Add feature flags to this app, behind a checkout page.',
          recommend: 'Recommend a feature flag service for this app.',
        },
        tools: {
          own: {
            key: 'acme-flags',
            name: 'Acme Flags',
            domain: 'acme.dev',
            signals: { packages: { npm: ['@acme/flags'] } },
          },
        },
        stacks: ['nextjs'],
        agents: ['codex'],
      },
      'flags',
    );
    stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const refused = context();
    expect(await main(['push', 'flags'], refused.ctx)).toBe(1);
    expect(refused.errors).toHaveLength(1);
    expect(refused.errors[0]).toContain('add-feature-flags');
    expect(suggestedCommands(refused.errors[0]!)).toEqual([
      ['push', 'flags', '--link', '--setup', JOB_ID],
    ]);

    const calls = stubFetch({ [`GET ${SETUPS}`]: [setupList([jobSetup()])] });
    const asked = context(['skip']);
    expect(await main(['push', 'flags'], asked.ctx)).toBe(1);
    expect(asked.questions.map(choicesOf)).toEqual([
      { keys: ['replace', 'skip'], initial: 'skip' },
    ]);
    expect(puts(calls)).toEqual([]);
  });
});

describe('push of a template file whose setup another setup file is linked to', () => {
  /** agentpicks/error-tracking.yaml pulled and linked to the project's copy, and agentpicks/errors.yaml beside it. */
  async function linkedBeside() {
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    expect(await main(['pull', 'error-tracking'], context().ctx)).toBe(0);
    write(UNLINKED);
  }

  it('off a terminal and with --json, names push --new, which saves the file as a new setup', async () => {
    await linkedBeside();
    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const json = context(['new']);
    expect(await main(['push', 'errors', '--json'], json.ctx)).toBe(1);
    expect(json.questions).toEqual([]);
    const [entry] = JSON.parse(json.lines.join('\n')).setups;
    // It names the file holding the link, and the new setup beside it as the way to keep both.
    expect(entry.problem).toContain('agentpicks/error-tracking.yaml');
    const keep = suggestedCommands(entry.problem).find((words) =>
      words.includes('--new'),
    );
    expect(keep).toEqual(['push', 'errors', '--new']);

    stubFetch({ [`GET ${SETUPS}`]: [setupList([copySetup()])] });
    const refused = context();
    expect(await main(['push', 'errors'], refused.ctx)).toBe(1);
    expect(refused.errors).toEqual([entry.problem]);

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(NEW_ID, 'error-tracking-copy-2', D('e'))],
    });
    const added = context();
    expect(await main(keep!, added.ctx), added.errors.join('\n')).toBe(0);
    expect(puts(calls)).toMatchObject([
      { new_setup: true, snapshot_digest: null },
    ]);
    expect(read()).toMatchObject({ id: NEW_ID });
    expect(read('error-tracking')).toMatchObject({ id: COPY_ID });
  });

  it('on a terminal, offers the new setup or skipping the file, never replacing the linked setup', async () => {
    await linkedBeside();
    const skippedCalls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
    });
    const skip = context(['skip']);
    expect(await main(['push', 'errors'], skip.ctx)).toBe(1);
    expect(skip.questions.map(choicesOf)).toEqual([
      { keys: ['new', 'skip'], initial: 'skip' },
    ]);
    expect(puts(skippedCalls)).toEqual([]);
    expect(read()).not.toHaveProperty('id');

    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([copySetup()])],
      [`PUT ${SETUPS}`]: [savedSetup(NEW_ID, 'error-tracking-copy-2', D('e'))],
    });
    const add = context(['new']);
    expect(await main(['push', 'errors'], add.ctx), add.errors.join('\n')).toBe(
      0,
    );
    expect(puts(calls)).toMatchObject([{ new_setup: true }]);
    expect(read()).toMatchObject({ id: NEW_ID });
  });
});
