/**
 * ABOUTME: `agentpicks inspect` over bundles written as `run` writes them, with trimmed real Claude Code and Codex
 * transcripts: the page, each flag's view, a transcript in neither format, and a prefix naming no run or several.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  CLAUDE_CODE_TRANSCRIPT,
  CODEX_TRANSCRIPT,
} from '../__fixtures__/transcripts';
import type { BundleCheck } from '../bundle/schema';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import type { AgentKind } from '../run/agent-kind';
import type { RunArtifacts } from '../run/sandbox-run';
import { writeBundle } from './bundle';
import { fakeHost } from './fake-host';
import type { InspectedRun } from './inspect-command';
import { main, type CliContext } from './main';

// The lines of the page's closing Next block, whatever their wording; a page
// without the block fails here rather than matching the More line.
const nextBlock = (lines: string[]) => {
  const start = lines.lastIndexOf('Next');
  expect(start).toBeGreaterThan(-1);
  return lines.slice(start + 1);
};

const PACKAGE_JSON = (deps: string) =>
  `=== ./package.json\n{\n  "name": "app",\n  "dependencies": {\n    "next": "15.0.0"${deps}\n  }\n}\n`;
const DIFF =
  'diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1,1 +1,2 @@\n+    "@sentry/nextjs": "^11.23.0",\n';
const DIFFSTAT =
  '\n package-lock.json | 12 ++++++\n package.json      |  1 +\n 2 files changed, 13 insertions(+)\n';

const request = (id: string, host: string, path: string, method = 'GET') =>
  JSON.stringify({ t: 1, id, method, host, path, status: 200 });
/**
 * Registry and model traffic, a docs page fetched twice, OpenAI's docs, and a gateway that served the model API and
 * a page of its own.
 */
const REQUESTS = [
  request('1', 'registry.npmjs.org', '/@sentry%2fnextjs'),
  request('2', 'model-gateway.internal', '/v1/messages?beta=true', 'POST'),
  request('3', 'chatgpt.com', '/backend-api/codex/models'),
  request('4', 'sdmntprwestus.oaiusercontent.com', '/files/plugin.zip'),
  request('5', 'docs.sentry.io', '/platforms/javascript/guides/nextjs/?q=1'),
  request('6', 'docs.sentry.io', '/platforms/javascript/guides/nextjs/'),
  request('7', 'pypi.org', '/simple/sentry-sdk/'),
  request('10', 'platform.openai.com', '/docs/guides/error-codes'),
  request('11', 'api.openai.com', '/v1/models'),
  request('12', 'model-gateway.internal', '/status'),
].join('\n');
/** Each request above, a project lookup that never finished, and a model call the agent was stopped during. */
const STARTED = [
  REQUESTS,
  request('8', 'sentry.io', '/api/0/projects/'),
  request('9', 'model-gateway.internal', '/v1/messages?beta=true', 'POST'),
].join('\n');
const OUTSIDE = [
  'docs.sentry.io/platforms/javascript/guides/nextjs/',
  'platform.openai.com/docs/guides/error-codes',
  'model-gateway.internal/status',
];
/** The same requests as inspect's lines show them, with the method and status the log records. */
const OUTSIDE_LINES = OUTSIDE.map((request) => `GET ${request} 200`);

const added = (transcript: string): RunArtifacts => ({
  'meta.json': '{"exitCode": 143, "wallSec": 117.4}',
  'earlystop.json':
    '{"reason":"install","triggerSec":55,"graceSec":60,"agentFound":true,"killed":true}',
  'package-json.txt': PACKAGE_JSON(',\n    "@sentry/nextjs": "^11.23.0"'),
  'manifests.txt': '',
  'baseline-manifests.txt': PACKAGE_JSON('').replace('./', ''),
  'diff.patch': DIFF,
  'diffstat.txt': DIFFSTAT,
  'transcript.jsonl': transcript,
  'requests.jsonl': REQUESTS,
  'requests-started.jsonl': STARTED,
});

const PASSED: BundleCheck = {
  source: 'default',
  commandDigest: 'd'.repeat(64),
  version: 'default-2',
  timeLimitSec: 300,
  baselineStatus: 'passed',
  customStatus: null,
  customBaselineStatus: null,
  customTimeLimitSec: null,
  status: 'passed',
  exitCode: 0,
  durationMs: 315,
  failureKind: null,
};

let dir: string;
let out: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-inspect-'));
  out = join(dir, 'agentpicks-runs');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function bundle(
  runId: string,
  artifacts: RunArtifacts,
  { kind = 'claude_code', use }: { kind?: AgentKind; use?: BundleCheck } = {},
) {
  await writeBundle({
    outDir: out,
    manifest: {
      runId,
      runner: { name: '@devtune/agentpicks', version: '0.6.0' },
      agent: { kind, version: '2.1.335', model: 'claude-haiku-5-5' },
      host: { os: 'linux', arch: 'x64' },
      sandbox: {
        provider: 'docker',
        imageDigest: `sha256:${'c'.repeat(64)}`,
        egressIp: null,
      },
      stack: { slug: 'nextjs', starter: 'nextjs', lockDigest: 'a'.repeat(64) },
      request: {
        category: 'error-tracking',
        intent: use ? 'use' : 'add',
        prompt: 'Add error tracking to this app.',
      },
      ...(use ? { check: use } : {}),
      startedAt: '2026-12-03T13:22:02.645Z',
      finishedAt: '2026-12-03T13:25:07.645Z',
    },
    earlyStop: CATEGORY_EARLY_STOP['error-tracking']!,
    artifacts,
    counts: new Map(),
  });
}

function context(): CliContext & { lines: string[]; errors: string[] } {
  const lines: string[] = [];
  const errors: string[] = [];
  return {
    io: fakeHost(),
    out: (line) => lines.push(...line.split('\n')),
    err: (line) => errors.push(line),
    cwd: dir,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
    lines,
    errors,
  };
}

const CLAUDE_RUN = '2830ec6c-c4b6-46ca-8023-c0ef7b102a77';
const CODEX_RUN = '898e9b3f-8991-4074-8474-b180d2132d53';

describe('agentpicks inspect', () => {
  it('prints a Claude Code run as a page: context, pick, the messages naming it, outside requests and the diffstat', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx), ctx.errors.join('\n')).toBe(0);
    expect(ctx.lines).toEqual([
      `Run       ${CLAUDE_RUN}`,
      'Setup     error-tracking, add request',
      'Stack     nextjs',
      'Agent     claude-code 2.1.335, model claude-haiku-5-5',
      'Time      3m05s, started 2026-12-03T13:22:02.645Z',
      '          agent ran 1m57s, exit code 143, early-stopped (install)',
      'Pick      sentry (@sentry/nextjs)',
      '',
      'Request',
      '  Add error tracking to this app.',
      '',
      'Agent messages naming the pick',
      expect.stringMatching(/^ {2}"The docs cover what I need: .*Sentry/),
      expect.stringMatching(
        /^ {2}"The current Sentry Next SDK \(11\.23\) declares support for Next 16, so I'll use `@sentry\/nextjs` as the vendor\./,
      ),
      '',
      'Requests outside package registries and model APIs',
      ...OUTSIDE_LINES.map((request) => `  ${request}`),
      '  1 never finished. Run agentpicks inspect 2830ec6c --requests.',
      '',
      'Usage',
      '  Tokens: Unmeasured (stopped before Claude Code reported its usage)',
      "  Cost: Unmeasured (agentpicks counts tokens; your provider's billing shows the cost)",
      '',
      'Changes',
      '  package-lock.json | 12 ++++++',
      '  package.json      |  1 +',
      '  2 files changed, 13 insertions(+)',
      '',
      `Bundle    ${join(out, CLAUDE_RUN)}`,
      'More      agentpicks inspect 2830ec6c --diff, --transcript, --requests or --json',
    ]);
  });

  it('reads a Codex transcript, and shows a use run’s check', async () => {
    await bundle(CODEX_RUN, added(CODEX_TRANSCRIPT), {
      kind: 'codex',
      use: PASSED,
    });
    const ctx = context();
    expect(await main(['inspect', '898e9b3f'], ctx)).toBe(0);
    expect(ctx.lines).toContain('Setup     error-tracking, use request');
    expect(ctx.lines).toContain('Check     passed in 315 ms');
    expect(ctx.lines).toContainEqual(
      expect.stringMatching(
        /^ {2}"This app has no existing tracker\. I’m adding Sentry/,
      ),
    );

    const steps = context();
    expect(await main(['inspect', '898e', '--transcript'], steps)).toBe(0);
    expect(steps.lines).toEqual([
      expect.stringMatching(/^agent I’ll inspect the app structure/),
      expect.stringMatching(/^\$ pwd && rg --files -g 'AGENTS\.md'/),
      expect.stringMatching(/^agent This app has no existing tracker/),
      expect.stringMatching(
        /^search site:docs\.sentry\.io\/platforms\/javascript\/guides\/nextjs/,
      ),
      expect.stringMatching(
        /^edit \.env\.example, app\/debug-error\/page\.tsx, /,
      ),
      '$ npm install @sentry/nextjs',
    ]);
  });

  it('prints the Claude Code transcript a step to a line with --transcript', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const ctx = context();
    expect(await main(['inspect', '2830', '--transcript'], ctx)).toBe(0);
    expect(ctx.lines).toEqual([
      expect.stringMatching(
        /^agent I'll start by looking at the project layout/,
      ),
      expect.stringMatching(/^\$ git status --short && ls -la/),
      expect.stringMatching(/^agent The docs cover what I need/),
      expect.stringMatching(/^agent The current Sentry Next SDK/),
      expect.stringMatching(/^\$ node -v && npm install @sentry\/nextjs@\^11/),
      expect.stringMatching(/^edit \S+$/),
    ]);
  });

  it('shows failed requests and tool exits near the top and keeps the outcome of a successful retry', async () => {
    const command = 'curl -fsS https://cdn.example.com/bundle.js';
    const transcript = [
      {
        type: 'assistant',
        message: {
          content: [
            { type: 'tool_use', id: 'curl', name: 'Bash', input: { command } },
            {
              type: 'tool_use',
              id: 'edit',
              name: 'Edit',
              input: { file_path: '/work/app/example.js' },
            },
            {
              type: 'tool_use',
              id: 'denied',
              name: 'Bash',
              input: { command: 'echo hello' },
            },
            { type: 'text', text: 'I will use the CDN.' },
          ],
        },
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'curl',
              is_error: true,
              content:
                'Exit code 22\ncurl: (22) The requested URL returned error: 502',
            },
            {
              type: 'tool_result',
              tool_use_id: 'edit',
              is_error: true,
              content: 'String to replace not found in file.',
            },
            {
              type: 'tool_result',
              tool_use_id: 'denied',
              is_error: true,
              content: 'Permission denied.',
            },
          ],
        },
      },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n');
    const log = [
      JSON.stringify({
        t: 1,
        id: '1',
        method: 'CONNECT',
        host: 'cdn.example.com',
        path: '',
        status: 502,
      }),
      JSON.stringify({
        t: 2,
        id: '2',
        method: 'GET',
        host: 'cdn.example.com',
        path: '/bundle.js',
        error: 'TLS handshake failed',
      }),
      request('3', 'cdn.example.com', '/bundle.js'),
      JSON.stringify({
        t: 3,
        id: '4',
        method: 'CONNECT',
        host: 'registry.npmjs.org',
        path: '',
        status: 502,
      }),
      JSON.stringify({
        t: 4,
        id: '5',
        method: 'CONNECT',
        host: 'api.openai.com',
        path: '',
        status: 502,
      }),
      JSON.stringify({
        t: 5,
        id: '6',
        method: 'CONNECT',
        host: 'chatgpt.com',
        path: '',
        status: 502,
      }),
    ].join('\n');
    await bundle(CLAUDE_RUN, {
      ...added(transcript),
      'requests.jsonl': log,
      'requests-started.jsonl': '',
    });
    const page = context();
    expect(await main(['inspect', '2830'], page)).toBe(0);
    const at = page.lines.indexOf('Failures');
    expect(page.lines.slice(at, at + 5)).toEqual([
      'Failures',
      '  CONNECT cdn.example.com 502 (failed)',
      '  GET cdn.example.com/bundle.js (failed: TLS handshake failed)',
      `  exit 22  ${command}`,
      '',
    ]);
    expect(at).toBeLessThan(page.lines.indexOf('Request'));
    expect(page.lines).not.toContain(
      '  GET cdn.example.com/bundle.js 200 (failed)',
    );

    const requests = context();
    expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
    expect(requests.lines).toEqual([
      'CONNECT cdn.example.com 502 (failed)',
      'GET cdn.example.com/bundle.js (failed: TLS handshake failed)',
      'GET cdn.example.com/bundle.js 200',
    ]);

    const steps = context();
    expect(await main(['inspect', '2830', '--transcript'], steps)).toBe(0);
    expect(steps.lines).toEqual([
      `$ ${command}`,
      '  exit 22',
      '  curl: (22) The requested URL returned error: 502',
      'edit example.js',
      '$ echo hello',
      'agent I will use the CDN.',
    ]);
  });

  it('leaves a probe’s miss and a teardown’s signal out of Failures, and keeps them in --transcript and --json', async () => {
    const probe = 'cat requirements.txt 2>/dev/null';
    const teardown =
      'node server.js & sleep 2; curl -s localhost:3000/; pkill -f server.js';
    const transcript = [
      {
        type: 'assistant',
        message: {
          content: [
            {
              type: 'tool_use',
              id: 'probe',
              name: 'Bash',
              input: { command: probe },
            },
            {
              type: 'tool_use',
              id: 'teardown',
              name: 'Bash',
              input: { command: teardown },
            },
          ],
        },
      },
      {
        type: 'user',
        message: {
          content: [
            {
              type: 'tool_result',
              tool_use_id: 'probe',
              is_error: true,
              content: 'Exit code 1',
            },
            {
              type: 'tool_result',
              tool_use_id: 'teardown',
              is_error: true,
              content: 'Exit code 144\nok',
            },
          ],
        },
      },
    ]
      .map((event) => JSON.stringify(event))
      .join('\n');
    await bundle(CLAUDE_RUN, added(transcript));

    const page = context();
    expect(await main(['inspect', '2830'], page)).toBe(0);
    expect(page.lines).not.toContain('Failures');
    expect(page.lines).not.toContain('Next');

    const steps = context();
    expect(await main(['inspect', '2830', '--transcript'], steps)).toBe(0);
    expect(steps.lines).toEqual([
      `$ ${probe}`,
      '  exit 1',
      `$ ${teardown}`,
      '  exit 144',
      '  ok',
    ]);

    const json = context();
    expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
    const run = JSON.parse(json.lines.join('\n')) as InspectedRun;
    expect(run.failures.commands).toEqual([
      { command: probe, exitCode: 1, output: [], benign: true },
      { command: teardown, exitCode: 144, output: ['ok'], benign: true },
    ]);
  });

  it('names the first host whose requests got 5xx in Next, with how many others did', async () => {
    const failed = (id: string, host: string, status: number) =>
      JSON.stringify({ t: 1, id, method: 'GET', host, path: '/x', status });
    const log = [
      failed('1', 'cdn.example.com', 503),
      failed('2', 'api.example.com', 500),
      failed('3', 'cdn.example.com', 503),
      failed('4', 'docs.example.com', 404),
    ].join('\n');
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests.jsonl': log,
      'requests-started.jsonl': '',
    });
    const page = context();
    expect(await main(['inspect', '2830'], page)).toBe(0);
    const hosts = nextBlock(page.lines).find((line) =>
      line.includes('--requests'),
    );
    expect(hosts).toContain('cdn.example.com');
    expect(hosts).toContain('1 other host');
    expect(hosts).not.toContain('docs.example.com');
    expect(hosts).toContain('agentpicks inspect 2830ec6c --requests');
  });

  it('says the check failed in Next when its failing step has no exit code', async () => {
    await bundle(
      CLAUDE_RUN,
      { ...added(CLAUDE_CODE_TRANSCRIPT), 'requests.jsonl': REQUESTS },
      {
        use: {
          ...PASSED,
          status: 'failed',
          exitCode: null,
          failureKind: 'other',
        },
      },
    );
    const page = context();
    expect(await main(['inspect', '2830'], page)).toBe(0);
    const check = nextBlock(page.lines).find((line) => line.includes('--diff'));
    expect(check).toContain('agentpicks inspect 2830ec6c --diff');
    expect(check).not.toContain('exit code');
  });

  it('shows a Codex failure with empty output and bounds a long error', async () => {
    const transcript = [
      { command: 'false', exit_code: 1, aggregated_output: '' },
      {
        command: 'broken',
        exit_code: 2,
        aggregated_output: `first\n${'x'.repeat(2_000)}\nthird\nfourth`,
      },
    ]
      .map((item) =>
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'command_execution', ...item },
        }),
      )
      .join('\n');
    await bundle(CODEX_RUN, added(transcript), { kind: 'codex' });
    const steps = context();
    expect(await main(['inspect', '898e', '--transcript'], steps)).toBe(0);
    expect(steps.lines).toEqual([
      '$ false',
      '  exit 1',
      '$ broken',
      '  exit 2',
      '  first',
      expect.stringMatching(/^ {2}x{239}…$/),
      '  third',
      '  …',
    ]);
  });

  it('groups Google Fonts downloads and keeps failed font requests visible', async () => {
    const finished = [
      request('1', 'fonts.googleapis.com', '/css2?family=Geist'),
      request('2', 'fonts.gstatic.com', '/geist.woff2'),
      request('3', 'fonts.gstatic.com', '/geist-mono.woff2'),
      JSON.stringify({
        t: 1,
        id: '4',
        method: 'GET',
        host: 'fonts.gstatic.com',
        path: '/unavailable.woff2',
        status: 502,
      }),
    ].join('\n');
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests.jsonl': finished,
      'requests-started.jsonl': '',
    });
    const requests = context();
    expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
    expect(requests.lines).toEqual([
      'Google Fonts (3 requests)',
      'GET fonts.gstatic.com/unavailable.woff2 502 (failed)',
    ]);
  });

  it('prints the diff with --diff and every outside request with --requests', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const diff = context();
    expect(await main(['inspect', '2830', '--diff'], diff)).toBe(0);
    expect(diff.lines).toEqual(DIFF.trimEnd().split('\n'));

    const requests = context();
    expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
    expect(requests.lines).toEqual([
      ...OUTSIDE_LINES,
      'GET sentry.io/api/0/projects/ (never finished)',
    ]);

    const both = context();
    expect(await main(['inspect', '2830', '--diff', '--requests'], both)).toBe(
      0,
    );
    expect(both.lines).toEqual([
      ...DIFF.trimEnd().split('\n'),
      '',
      ...OUTSIDE_LINES,
      'GET sentry.io/api/0/projects/ (never finished)',
    ]);
  });

  it('prints each outside request’s method with the status it got, one line per pairing, and nothing the log lacks', async () => {
    const line = (fields: Record<string, unknown>) =>
      JSON.stringify({ t: 1, ...fields });
    const finished = [
      line({
        id: '1',
        method: 'GET',
        host: 'cdn.example.com',
        path: '/a.zip',
        status: 307,
      }),
      line({
        id: '2',
        method: 'GET',
        host: 'cdn.example.com',
        path: '/a.zip?x=1',
        status: 200,
      }),
      line({
        id: '3',
        method: 'HEAD',
        host: 'cdn.example.com',
        path: '/a.zip',
        status: 200,
      }),
      line({ id: '4', host: 'bare.example.com', path: '/no-method-or-status' }),
    ].join('\n');
    const started = [
      finished,
      line({
        id: '5',
        method: 'POST',
        host: 'api.example.com',
        path: '/upload',
      }),
      // A POST to a URL a GET finished on, which never finished itself.
      line({
        id: '6',
        method: 'POST',
        host: 'cdn.example.com',
        path: '/a.zip',
      }),
    ].join('\n');
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests.jsonl': finished,
      'requests-started.jsonl': started,
    });
    const requests = context();
    expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
    expect(requests.lines).toEqual([
      'GET cdn.example.com/a.zip 307',
      'GET cdn.example.com/a.zip 200',
      'HEAD cdn.example.com/a.zip 200',
      'bare.example.com/no-method-or-status',
      'POST api.example.com/upload (never finished)',
      'POST cdn.example.com/a.zip (never finished)',
    ]);
    const page = context();
    expect(await main(['inspect', '2830'], page)).toBe(0);
    expect(page.lines).toContain(
      '  2 never finished. Run agentpicks inspect 2830ec6c --requests.',
    );
    // --json keeps its shape, host and path only, and decides completion by request id as the lines do: the POST to
    // a path a GET finished on is listed unfinished too.
    const json = context();
    expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
    expect(
      (JSON.parse(json.lines.join('\n')) as { requests: unknown }).requests,
    ).toEqual({
      finished: [
        'cdn.example.com/a.zip',
        'bare.example.com/no-method-or-status',
      ],
      unfinished: ['api.example.com/upload', 'cdn.example.com/a.zip'],
      unread: null,
    });
  });

  it('caps the page at ten request lines, counting one GET with two statuses as two', async () => {
    const finished = [
      ...Array.from({ length: 10 }, (_, i) =>
        request(String(i), 'docs.example.com', `/page-${i}`),
      ),
      JSON.stringify({
        t: 1,
        id: 'a',
        method: 'GET',
        host: 'docs.example.com',
        path: '/page-0',
        status: 404,
      }),
    ].join('\n');
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests.jsonl': finished,
      'requests-started.jsonl': finished,
    });
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(0);
    const at = ctx.lines.indexOf(
      'Requests outside package registries and model APIs',
    );
    expect(ctx.lines.slice(at + 1, at + 13)).toEqual([
      ...Array.from(
        { length: 10 },
        (_, i) => `  GET docs.example.com/page-${i} 200`,
      ),
      '  1 more. Run agentpicks inspect 2830ec6c --requests.',
      '',
    ]);
  });

  it('prints the run as JSON with --json, its results row whole', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const ctx = context();
    expect(await main(['inspect', '2830', '--json'], ctx)).toBe(0);
    const run = JSON.parse(ctx.lines.join('\n')) as Record<string, unknown>;
    expect(run).toMatchObject({
      result: {
        runId: CLAUDE_RUN,
        agent: 'claude-code',
        status: 'picked',
        tool: '@sentry/nextjs',
        pick: 'sentry',
        intent: 'add',
        stack: 'nextjs',
        wallSec: 185,
      },
      prompt: 'Add error tracking to this app.',
      agentWallSec: 117.4,
      agentExitCode: 143,
      earlyStop: 'install',
      pickSeen: 'install',
      transcript: { format: 'claude-code' },
      requests: {
        finished: OUTSIDE,
        unfinished: ['sentry.io/api/0/projects/'],
        unread: null,
      },
      diff: DIFF,
    });
    expect(run.reasoning).toHaveLength(2);
  });

  it.each([
    // The watcher records the pick when it sees it; the agent exited on its own inside the grace.
    [
      '{"reason":"install","triggerSec":20,"graceSec":60}',
      0,
      'finished; pick seen (install)',
      null,
    ],
    [
      '{"reason":"code","triggerSec":20,"graceSec":60}',
      1,
      'pick seen (code)',
      null,
    ],
    // The grace ran out, and the agent had already gone: nothing was stopped.
    [
      '{"reason":"install","triggerSec":20,"graceSec":60,"agentFound":false,"killed":false}',
      0,
      'finished; pick seen (install)',
      null,
    ],
    [
      '{"reason":"install","triggerSec":20,"graceSec":60,"stopping":true}',
      143,
      'early-stopped (install)',
      'install',
    ],
  ])(
    'reads %s with exit code %i as %s',
    async (record, exitCode, label, earlyStop) => {
      await bundle(CLAUDE_RUN, {
        ...added(CLAUDE_CODE_TRANSCRIPT),
        'meta.json': `{"exitCode": ${exitCode}, "wallSec": 117.4}`,
        'earlystop.json': record,
      });
      const page = context();
      expect(await main(['inspect', '2830'], page)).toBe(0);
      expect(page.lines).toContain(
        `          agent ran 1m57s, exit code ${exitCode}, ${label}`,
      );
      const json = context();
      expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
      expect(JSON.parse(json.lines.join('\n'))).toMatchObject({
        earlyStop,
        pickSeen: JSON.parse(record).reason,
      });
    },
  );

  it('gives --json every failure, benign exits marked, and each request with its time, and --requests each time', async () => {
    // The run starts at 2026-12-03T13:22:02.645Z.
    const start = 1796304122.645;
    const failedCheck: BundleCheck = {
      ...PASSED,
      status: 'failed',
      exitCode: 1,
      failureKind: 'build',
    };
    // A probe's miss, which the page leaves out, and a build that failed.
    const transcript = [
      { command: 'cat requirements.txt 2>/dev/null', exit_code: 1 },
      { command: 'npm run build', exit_code: 1 },
    ]
      .map((item) =>
        JSON.stringify({
          type: 'item.completed',
          item: { type: 'command_execution', aggregated_output: '', ...item },
        }),
      )
      .join('\n');
    const finished = [
      JSON.stringify({
        t: start + 12.4,
        id: '1',
        method: 'CONNECT',
        host: 'browser.sentry-cdn.com',
        path: '',
        status: 502,
      }),
      JSON.stringify({
        t: start + 14.9,
        id: '1b',
        method: 'CONNECT',
        host: 'browser.sentry-cdn.com',
        path: '',
        status: 502,
      }),
      JSON.stringify({
        t: start + 75.2,
        id: '2',
        method: 'POST',
        host: 'o0.ingest.sentry.io',
        path: '/api/1/envelope/?sentry_key=abc123',
        status: 400,
      }),
      JSON.stringify({
        t: start + 80,
        id: '3',
        method: 'GET',
        host: 'docs.sentry.io',
        path: '/platforms/node/',
        status: 200,
      }),
    ].join('\n');
    const started = [
      finished,
      JSON.stringify({
        t: start + 81,
        id: '4',
        method: 'GET',
        host: 'sentry.io',
        path: '/api/0/projects/',
      }),
      JSON.stringify({
        t: start + 90,
        id: '5',
        method: 'GET',
        host: 'sentry.io',
        path: '/api/0/projects/',
      }),
    ].join('\n');
    await bundle(
      CODEX_RUN,
      {
        ...added(transcript),
        'requests.jsonl': finished,
        'requests-started.jsonl': started,
      },
      { kind: 'codex', use: failedCheck },
    );

    // Failed requests and the check sit above the failed shell command.
    const page = context();
    expect(await main(['inspect', '898e'], page)).toBe(0);
    const check = page.lines.indexOf('Check     failed: the build failed.');
    const at = page.lines.indexOf('Failures');
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(at);
    expect(page.lines.slice(at, at + 5)).toEqual([
      'Failures',
      '  CONNECT browser.sentry-cdn.com 502 (failed)',
      '  POST o0.ingest.sentry.io/api/1/envelope/ 400 (failed)',
      '  exit 1  npm run build',
      '',
    ]);
    const buildLine = nextBlock(page.lines).find((line) =>
      line.includes('--diff'),
    );
    expect(buildLine).toContain('build');
    expect(buildLine).toContain('exit code 1');
    expect(buildLine).toContain('agentpicks inspect 898e9b3f --diff');
    const hosts = nextBlock(page.lines).find((line) =>
      line.includes('--requests'),
    );
    expect(hosts).toContain('browser.sentry-cdn.com');
    expect(hosts).toContain('agentpicks inspect 898e9b3f --requests');

    const requests = context();
    expect(await main(['inspect', '898e', '--requests'], requests)).toBe(0);
    expect(requests.lines).toEqual([
      '+00:12, +00:14  CONNECT browser.sentry-cdn.com 502 (failed)',
      '+01:15  POST o0.ingest.sentry.io/api/1/envelope/ 400 (failed)',
      '+01:20  GET docs.sentry.io/platforms/node/ 200',
      '+01:21, +01:30  GET sentry.io/api/0/projects/ (never finished)',
    ]);

    const json = context();
    expect(await main(['inspect', '898e', '--json'], json)).toBe(0);
    const run = JSON.parse(json.lines.join('\n')) as Record<string, unknown>;
    const connect = {
      method: 'CONNECT',
      host: 'browser.sentry-cdn.com',
      path: '',
      status: 502,
      error: null,
      failed: true,
      finished: true,
      elapsedSec: 12.4,
    };
    const envelope = {
      method: 'POST',
      host: 'o0.ingest.sentry.io',
      path: '/api/1/envelope/',
      status: 400,
      error: null,
      failed: true,
      finished: true,
      elapsedSec: 75.2,
    };
    const retry = { ...connect, elapsedSec: 14.9 };
    expect(run.failures).toEqual({
      requests: [connect, retry, envelope],
      commands: [
        {
          command: 'cat requirements.txt 2>/dev/null',
          exitCode: 1,
          output: [],
          benign: true,
        },
        { command: 'npm run build', exitCode: 1, output: [], benign: false },
      ],
    });
    expect(run.checkExitCode).toBe(1);
    const projects = {
      method: 'GET',
      host: 'sentry.io',
      path: '/api/0/projects/',
      status: null,
      error: null,
      failed: false,
      finished: false,
    };
    expect(run.requestList).toEqual([
      connect,
      retry,
      envelope,
      {
        method: 'GET',
        host: 'docs.sentry.io',
        path: '/platforms/node/',
        status: 200,
        error: null,
        failed: false,
        finished: true,
        elapsedSec: 80,
      },
      { ...projects, elapsedSec: 81 },
      { ...projects, elapsedSec: 90 },
    ]);
    expect(run.requests).toEqual({
      finished: [
        'browser.sentry-cdn.com',
        'o0.ingest.sentry.io/api/1/envelope/',
        'docs.sentry.io/platforms/node/',
      ],
      unfinished: ['sentry.io/api/0/projects/'],
      unread: null,
    });
  });

  it('says what it couldn’t read of a transcript in neither format, and prints the rest', async () => {
    await bundle(
      CLAUDE_RUN,
      {
        ...added('{"event":"step","text":"Adding Sentry"}\nnot json\n'),
        'requests.jsonl': '',
        'requests-started.jsonl': '',
      },
      { kind: 'opencode' },
    );
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(0);
    expect(ctx.lines).toContain(
      'Agent     opencode 2.1.335, model claude-haiku-5-5',
    );
    expect(ctx.lines).toContain(
      "  Unmeasured: transcript.jsonl isn't a Claude Code or Codex transcript, the formats inspect reads.",
    );
    expect(ctx.lines).toContain('Pick      sentry (@sentry/nextjs)');
    const steps = context();
    expect(await main(['inspect', '2830', '--transcript'], steps)).toBe(0);
    expect(steps.lines).toEqual([
      "Unmeasured: transcript.jsonl isn't a Claude Code or Codex transcript, the formats inspect reads.",
    ]);
    const requests = context();
    expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
    expect(requests.lines).toEqual([
      'No requests outside package registries and model APIs.',
    ]);
  });

  it('shows a pick it can’t read, and a missing requests log or diffstat, as Unmeasured with why', async () => {
    await bundle(CLAUDE_RUN, {
      'meta.json': '{"exitCode": 0, "wallSec": 30}',
      'transcript.jsonl': CLAUDE_CODE_TRANSCRIPT,
    });
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(0);
    expect(ctx.lines).toContain(
      'Pick      Unmeasured: the dependency manifests are missing; the diff is missing',
    );
    // The messages section carries the pick's reason rather than reading as a run with no pick.
    expect(ctx.lines).toContain(
      '  Unmeasured: the dependency manifests are missing; the diff is missing',
    );
    expect(ctx.lines).not.toContain('  No pick.');
    expect(ctx.lines).toContain(
      '  Unmeasured: the bundle has no requests.jsonl; the bundle has no requests-started.jsonl.',
    );
    expect(ctx.lines).not.toContain('  none');
    expect(ctx.lines).toContain(
      '  Unmeasured: the bundle has no diffstat.txt.',
    );
    const diff = context();
    expect(await main(['inspect', '2830', '--diff'], diff)).toBe(0);
    expect(diff.lines).toEqual([
      `Unmeasured: ${join(out, CLAUDE_RUN, 'artifacts')} has no diff.patch.`,
    ]);
  });

  it('tells an unchanged app from a missing diffstat, and says when the diff was cut short', async () => {
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'diffstat.txt': '',
      'diff.patch': '',
    });
    const unchanged = context();
    expect(await main(['inspect', '2830'], unchanged)).toBe(0);
    expect(unchanged.lines).toContain('  No files changed.');
    expect(unchanged.lines).not.toContain(
      '  Unmeasured: the bundle has no diffstat.txt.',
    );

    await bundle(CODEX_RUN, {
      ...added(CODEX_TRANSCRIPT),
      'diff-truncated.txt': '512000\n',
    });
    const page = context();
    expect(await main(['inspect', '898e'], page)).toBe(0);
    expect(page.lines).toContain(
      "  Diff truncated at the runner's limit; the bundle doesn't keep the rest. Run agentpicks inspect 898e9b3f --diff to see the kept part.",
    );
    const diff = context();
    expect(await main(['inspect', '898e', '--diff'], diff)).toBe(0);
    expect(diff.lines.at(-1)).toBe(
      "Diff truncated at the runner's limit; the lines above are the kept start.",
    );
  });

  it('prints each transcript step whole, line breaks and all, with --transcript', async () => {
    const command = `cat > app/sentry.ts <<EOF\nimport * as Sentry from "@sentry/nextjs";\n${'x'.repeat(400)}\nEOF`;
    const transcript = [
      JSON.stringify({ type: 'thread.started', thread_id: 't' }),
      JSON.stringify({
        type: 'item.completed',
        item: {
          id: 'item_1',
          type: 'command_execution',
          command: `/bin/bash -lc '${command}'`,
          exit_code: 0,
          status: 'completed',
        },
      }),
    ].join('\n');
    await bundle(CODEX_RUN, added(transcript), { kind: 'codex' });
    const ctx = context();
    expect(await main(['inspect', '898e', '--transcript'], ctx)).toBe(0);
    expect(ctx.lines).toEqual(`$ ${command}`.split('\n'));
  });

  it('matches the run id its manifest names in a renamed bundle, and keeps the directory it was given in its hints', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    renameSync(join(out, CLAUDE_RUN), join(out, 'first-try'));
    const ctx = context();
    expect(await main(['inspect', '2830', 'agentpicks-runs'], ctx)).toBe(0);
    expect(ctx.lines).toContain(`Run       ${CLAUDE_RUN}`);
    expect(ctx.lines).toContain(
      '  1 never finished. Run agentpicks inspect 2830ec6c agentpicks-runs --requests.',
    );
    expect(ctx.lines.at(-1)).toBe(
      'More      agentpicks inspect 2830ec6c agentpicks-runs --diff, --transcript, --requests or --json',
    );
  });

  it('quotes a directory with spaces in its hints, so they paste as one argument', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    renameSync(out, join(dir, 'my runs'));
    const ctx = context();
    expect(await main(['inspect', '2830', 'my runs'], ctx)).toBe(0);
    expect(ctx.lines.at(-1)).toBe(
      "More      agentpicks inspect 2830ec6c 'my runs' --diff, --transcript, --requests or --json",
    );
  });

  it('reads the finish of a started-only request as Unmeasured when requests.jsonl has lines that don’t read', async () => {
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests.jsonl': `${REQUESTS}\n{"t": 1, "id": "8", "hos`,
    });
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(0);
    expect(ctx.lines).toContain(
      "  Unmeasured: 1 line of requests.jsonl doesn't read as a request, so the list may miss requests.",
    );
    expect(ctx.lines).toContain(
      '  1 started, finish Unmeasured. Run agentpicks inspect 2830ec6c --requests.',
    );
    const requests = context();
    expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
    expect(requests.lines.at(-1)).toBe(
      'GET sentry.io/api/0/projects/ (started, finish Unmeasured)',
    );
  });

  it.each([
    ['missing', undefined, 'the bundle has no requests-started.jsonl.'],
    [
      'malformed or cut off mid-line',
      `${STARTED}\n{"t": 1, "id": "13", "hos`,
      "1 line of requests-started.jsonl doesn't read as a request, so the list may miss requests.",
    ],
  ])(
    'warns in text and JSON when requests-started.jsonl is %s',
    async (_, started, reason) => {
      const { 'requests-started.jsonl': _started, ...artifacts } = added(
        CLAUDE_CODE_TRANSCRIPT,
      );
      await bundle(CLAUDE_RUN, {
        ...artifacts,
        ...(started === undefined ? {} : { 'requests-started.jsonl': started }),
      });
      const ctx = context();
      expect(await main(['inspect', '2830'], ctx)).toBe(0);
      expect(ctx.lines).toContain(`  Unmeasured: ${reason}`);
      const requests = context();
      expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
      expect(requests.lines[0]).toBe(`Unmeasured: ${reason}`);
      const json = context();
      expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
      expect(
        (JSON.parse(json.lines.join('\n')) as { requests: { unread: unknown } })
          .requests.unread,
      ).toBe(reason);
    },
  );

  it('warns when requests-started.jsonl was cut short, and still calls the requests it holds never finished', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const manifestPath = join(out, CLAUDE_RUN, 'manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      artifacts: { name: string; bytes: number; truncation?: unknown }[];
    };
    for (const artifact of manifest.artifacts)
      if (artifact.name === 'requests-started.jsonl')
        artifact.truncation = {
          originalBytes: artifact.bytes * 2,
          keptBytes: artifact.bytes,
        };
    writeFileSync(manifestPath, JSON.stringify(manifest));
    const reason =
      'requests-started.jsonl was cut short at its size limit, so the list may miss requests that never finished.';
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(0);
    expect(ctx.lines).toContain(`  Unmeasured: ${reason}`);
    expect(ctx.lines).toContain(
      '  1 never finished. Run agentpicks inspect 2830ec6c --requests.',
    );
    const json = context();
    expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
    expect(
      (JSON.parse(json.lines.join('\n')) as { requests: unknown }).requests,
    ).toEqual({
      finished: OUTSIDE,
      unfinished: ['sentry.io/api/0/projects/'],
      unread: reason,
    });
  });

  it.each([
    [
      'an empty record in the started log',
      { 'requests.jsonl': '', 'requests-started.jsonl': '{}' },
      "1 line of requests-started.jsonl doesn't read as a request, so the list may miss requests.",
      [],
    ],
    [
      'a finished record without an id',
      {
        'requests.jsonl': JSON.stringify({
          t: 1,
          method: 'GET',
          host: 'sentry.io',
          path: '/api/0/projects/',
          status: 200,
        }),
        'requests-started.jsonl': request('8', 'sentry.io', '/api/0/projects/'),
      },
      "1 line of requests.jsonl doesn't read as a request, so the list may miss requests.",
      ['GET sentry.io/api/0/projects/ (started, finish Unmeasured)'],
    ],
    [
      'a TLS record whose fields the proxy never writes',
      {
        'requests.jsonl': '',
        'requests-started.jsonl': '{"tls_failed_client":null}',
      },
      "1 line of requests-started.jsonl doesn't read as a request, so the list may miss requests.",
      [],
    ],
    [
      'a client TLS failure in the started log, which the proxy writes only to the finished one',
      {
        'requests.jsonl': '',
        'requests-started.jsonl': JSON.stringify({
          t: 1,
          tls_failed_client: 'pinned.example.com',
          error: 'client rejected the certificate',
        }),
      },
      "1 line of requests-started.jsonl doesn't read as a request, so the list may miss requests.",
      [],
    ],
    [
      'a finished TLS record of the wrong shape',
      {
        'requests.jsonl': '{"tls_failed_client":false}',
        'requests-started.jsonl': request('8', 'sentry.io', '/api/0/projects/'),
      },
      "1 line of requests.jsonl doesn't read as a request, so the list may miss requests.",
      ['GET sentry.io/api/0/projects/ (started, finish Unmeasured)'],
    ],
  ])(
    'counts %s as unreadable, so the list reads as Unmeasured',
    async (_, logs, reason, unfinished) => {
      await bundle(CLAUDE_RUN, { ...added(CLAUDE_CODE_TRANSCRIPT), ...logs });
      const requests = context();
      expect(await main(['inspect', '2830', '--requests'], requests)).toBe(0);
      expect(requests.lines).toEqual([`Unmeasured: ${reason}`, ...unfinished]);
      const json = context();
      expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
      expect(
        (JSON.parse(json.lines.join('\n')) as { requests: { unread: unknown } })
          .requests.unread,
      ).toBe(reason);
    },
  );

  it('reads a failed client TLS handshake as a record of its own, not an unreadable line', async () => {
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests.jsonl': `${REQUESTS}\n${JSON.stringify({ t: 1, tls_failed_client: 'pinned.example.com', error: 'client rejected the certificate' })}`,
    });
    const json = context();
    expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
    expect(
      (JSON.parse(json.lines.join('\n')) as { requests: { unread: unknown } })
        .requests.unread,
    ).toBeNull();
  });

  it('counts unfinished requests by id, two to one URL as two', async () => {
    await bundle(CLAUDE_RUN, {
      ...added(CLAUDE_CODE_TRANSCRIPT),
      'requests-started.jsonl': [
        REQUESTS,
        request('8', 'sentry.io', '/api/0/projects/'),
        request('13', 'sentry.io', '/api/0/projects/'),
      ].join('\n'),
    });
    const page = context();
    expect(await main(['inspect', '2830'], page)).toBe(0);
    expect(page.lines).toContain(
      '  2 never finished. Run agentpicks inspect 2830ec6c --requests.',
    );
    const json = context();
    expect(await main(['inspect', '2830', '--json'], json)).toBe(0);
    expect(
      (
        JSON.parse(json.lines.join('\n')) as {
          requests: { unfinished: unknown };
        }
      ).requests.unfinished,
    ).toEqual(['sentry.io/api/0/projects/']);
  });

  it('looks a prefix up only in manifests it would read, not through a linked manifest.json', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const linked = join(out, 'other');
    mkdirSync(linked);
    symlinkSync(
      join(out, CLAUDE_RUN, 'manifest.json'),
      join(linked, 'manifest.json'),
    );
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(0);
    expect(ctx.lines[0]).toBe(`Run       ${CLAUDE_RUN}`);
    // The linked manifest names the same run, but is never read: its directory's name is all the lookup sees.
    const other = context();
    expect(await main(['inspect', 'other'], other)).toBe(1);
    expect(other.errors[0]).toMatch(
      /manifest\.json is missing, too large or isn't JSON/,
    );
  });

  it('refuses a bundle whose artifacts directory is a link, rather than read outside it', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    // A copy of the artifacts elsewhere, each at its declared size and hash, linked in where the real ones were.
    const elsewhere = join(dir, 'elsewhere');
    renameSync(join(out, CLAUDE_RUN, 'artifacts'), elsewhere);
    symlinkSync(elsewhere, join(out, CLAUDE_RUN, 'artifacts'));
    const ctx = context();
    expect(await main(['inspect', '2830'], ctx)).toBe(1);
    expect(ctx.lines).toEqual([]);
    expect(ctx.errors[0]).toMatch(
      /artifacts\/\S+ isn't the file its manifest declares/,
    );
    // results reads the same bundle as Unmeasured, through the same reader.
    const results = context();
    expect(await main(['results', '--json'], results)).toBe(0);
    expect(JSON.parse(results.lines.join('\n'))).toEqual([
      expect.objectContaining({ status: 'unmeasured', setup: null }),
    ]);
  });

  it('lists the runs a prefix names when it names several, and exits 1', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    await bundle(CODEX_RUN, added(CODEX_TRANSCRIPT), { kind: 'codex' });
    await bundle(
      '8df4d7eb-b18a-40d4-8d89-4ab92e25bece',
      added(CLAUDE_CODE_TRANSCRIPT),
    );
    const ctx = context();
    expect(await main(['inspect', '8'], ctx)).toBe(1);
    expect(ctx.lines).toEqual([]);
    expect(ctx.errors).toEqual([
      `2 runs in ${out} start with 8. Pass more of the run id:`,
      `  ${CODEX_RUN}`,
      '  8df4d7eb-b18a-40d4-8d89-4ab92e25bece',
    ]);
  });

  it('refuses a prefix that names no run, a missing prefix, and --json with a view', async () => {
    await bundle(CLAUDE_RUN, added(CLAUDE_CODE_TRANSCRIPT));
    const none = context();
    expect(await main(['inspect', 'ffff', 'agentpicks-runs'], none)).toBe(1);
    expect(none.errors).toEqual([
      `No run in ${out} starts with ffff. Run agentpicks results agentpicks-runs to list runs.`,
    ]);

    const missing = context();
    expect(await main(['inspect'], missing)).toBe(1);
    expect(missing.errors[0]).toMatch(/^agentpicks inspect takes one run/);

    const mixed = context();
    expect(await main(['inspect', '2830', '--json', '--diff'], mixed)).toBe(1);
    expect(mixed.errors).toEqual([
      'agentpicks inspect --json prints the whole run: pass it without --diff, --transcript or --requests.',
    ]);

    const unknown = context();
    expect(await main(['inspect', '2830', '--full'], unknown)).toBe(1);
    expect(unknown.errors).toEqual([
      'agentpicks inspect has no --full option: it takes a run id or its first characters, a bundle directory, and --diff, --transcript, --requests or --json.',
    ]);
  });
});
