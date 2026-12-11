/**
 * ABOUTME: Drives `agentpicks push --link` against a fake DevTune for a setup file's test keys and finish line (spec
 * 53 §6): a file that leaves out a key DevTune attaches saves over it, naming check.keys, and a finish line DevTune
 * already holds links without saving.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { findCategoryRequests } from '../catalogue/categories';
import {
  savedSetup,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  templateToolRows,
} from './fake-devtune';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';

const D = (c: string) => c.repeat(64);
const COPY_ID = '1a000000-0000-4000-8000-000000000002';
const NEXTJS = { id: 'e0000000-0000-4000-8000-000000000001', slug: 'nextjs' };
const ERRORS = findCategoryRequests('error-tracking')!;
const SIGNED_IN = {
  DEVTUNE_API_KEY: TARGET.apiKey,
  DEVTUNE_PROJECT_ID: TARGET.projectId,
  DEVTUNE_API_BASE_URL: TARGET.baseUrl,
};

/** The project's unedited copy of error-tracking. */
function copySetup() {
  return {
    id: COPY_ID,
    category_slug: 'error-tracking-copy',
    name: 'Error tracking',
    kind: 'copy' as const,
    source_category_slug: 'error-tracking',
    snapshot_digest: D('b'),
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

function context() {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({
      commands: { claude: '2.1.322 (Claude Code)' },
      env: {
        ANTHROPIC_API_KEY: 'sk-ant-api03-secret-value-000000',
        ...SIGNED_IN,
      },
    }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: repo,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: true,
  };
  return { ctx, lines, errors };
}

let repo: string;
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'agentpicks-link-keys-'));
  mkdirSync(join(repo, '.git'));
  writeFileSync(join(repo, '.git', 'HEAD'), 'ref: refs/heads/main\n');
  mkdirSync(join(repo, 'agentpicks'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(repo, { recursive: true, force: true });
});

const setupPath = (name: string) => join(repo, 'agentpicks', `${name}.yaml`);

it.each([
  [
    'saves over a key DevTune attaches that the file leaves out',
    `check:\n  keys: [{name: ACME_API_KEY, hosts: [api.acme.com]}]\n`,
    { command: null, keys: ['ACME_API_KEY', 'OTHER_KEY'] },
    'check.keys',
  ],
  [
    'links without saving a finish line DevTune holds',
    `check:\n  keys: [{name: ACME_API_KEY, hosts: [api.acme.com]}]\n  finish_line: {label: Sent, host: api.acme.com}\n`,
    {
      command: null,
      keys: ['ACME_API_KEY'],
      finish_line: {
        ...{ label: 'Sent', host: 'api.acme.com', method: null },
        ...{ path_prefix: null, status: '2xx', counts: 'run' },
      },
    },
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
