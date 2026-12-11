/**
 * ABOUTME: The upload client against a stubbed `fetch`: create, PUT each artifact with a signed
 * address and complete; an artifact already stored (null address) skipped; a partial upload
 * resumed; a completed upload left alone; DevTune's named refusals shown with its message; and a
 * bundle that changed on disk refused before anything is sent. A bundle's setup file path is read, an older bundle
 * reads without one, and the path never reaches DevTune. A `--category` bundle uploads as its template beside a linked
 * setup file of that template, and a kept template setup bundle as its template where its file is not. Also `open`'s saved pages, and `upload --json`'s one
 * object listing each bundle uploaded or refused, alone on stdout.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { RunArtifacts } from '../run/sandbox-run';
import { writeBundle, type BundleSetup } from './bundle';
import { BundleError, UploadError } from './errors';
import {
  completed,
  created,
  refused,
  SETUPS,
  setupList,
  stubFetch,
  TARGET,
  UPLOADS,
} from './fake-devtune';
import { FAKE_NOW, fakeHost } from './fake-host';
import { main, type CliContext } from './main';
import { DEFAULT_RUNS_DIR } from './results';
import { expectNamesRun } from './suggested-command';
import {
  readBundle,
  UPLOAD_ARTIFACT_BYTE_LIMITS,
  uploadBundle,
} from './upload';

const RUN_ID = '0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a21';
const ARTIFACTS = {
  'meta.json': '{"exitCode":0}',
  'transcript.jsonl': '{"type":"result"}\n',
  'diff.patch': '+Sentry.init()\n',
};

/** Writes a bundle as `run` does, under `outDir/<runId>`. */
async function writeTestBundle(
  outDir: string,
  runId = RUN_ID,
  artifacts: RunArtifacts = ARTIFACTS,
  setup?: BundleSetup,
) {
  const written = await writeBundle({
    outDir,
    setup,
    manifest: {
      runId,
      runner: { name: '@devtune/agentpicks', version: '0.1.0' },
      agent: { kind: 'claude_code', version: '2.1.322', model: 'opus' },
      host: { os: 'linux', arch: 'x64' },
      sandbox: {
        provider: 'docker',
        imageDigest: `sha256:${'c'.repeat(64)}`,
        egressIp: null,
      },
      stack: { slug: 'nextjs', starter: 'nextjs', lockDigest: 'a'.repeat(64) },
      request: { category: 'error-tracking', intent: 'add', prompt: 'Add it' },
      startedAt: '2026-11-11T12:00:00Z',
      finishedAt: '2026-11-11T12:05:00Z',
    },
    artifacts,
    counts: new Map([['transcript.jsonl', 2]]),
  });
  return written.dir;
}

const NAMES = Object.keys(ARTIFACTS);
const signed = (name: string) =>
  `https://storage.test/object/upload/sign/self-run/${name}?token=t-${name}`;
const ALL_SIGNED = {
  'meta.json': signed('meta.json'),
  'transcript.jsonl': signed('transcript.jsonl'),
  'diff.patch': signed('diff.patch'),
};

let out: string;
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'agentpicks-upload-'));
});
afterEach(() => {
  vi.unstubAllGlobals();
  rmSync(out, { recursive: true, force: true });
});

/** The project's copy of error-tracking, which a run uploading as the category bypasses. */
const ERROR_TRACKING_COPY = {
  id: '1a000000-0000-4000-8000-000000000002',
  category_slug: 'error-tracking-copy',
  name: 'Error tracking',
  kind: 'copy',
  source_category_slug: 'error-tracking',
  snapshot_digest: 'b'.repeat(64),
  requests: {},
  tools: [],
  own_tool_key: null,
  competitor_tool_keys: [],
  environments: [],
  agent_models: [],
  building_blocks: null,
};

/** A run's page in DevTune, as complete names it. */
const PAGE = `https://devtune.test/home/team/projects/demo/agent-picks/runs/t/${RUN_ID}`;

describe('uploadBundle', () => {
  it('creates the upload with the manifest, PUTs every artifact to its address, then completes', async () => {
    const dir = await writeTestBundle(out);
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, ALL_SIGNED)],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    const bundle = readBundle(dir);
    await expect(uploadBundle(bundle, TARGET)).resolves.toEqual({
      runId: RUN_ID,
      statusUrl: `${UPLOADS}/${RUN_ID}`,
      // A deployment that doesn't name the run's page, as every one before it did.
      webUrl: null,
      sent: 3,
      analysis: 'pending',
    });

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `POST ${UPLOADS}`,
      `PUT ${ALL_SIGNED['meta.json']}`,
      `PUT ${ALL_SIGNED['transcript.jsonl']}`,
      `PUT ${ALL_SIGNED['diff.patch']}`,
      `POST ${UPLOADS}/${RUN_ID}/complete`,
    ]);
    expect(JSON.parse(calls[0]!.body!)).toEqual(bundle.manifest);
    expect(calls.slice(1, 4).map((c) => c.body)).toEqual(
      Object.values(ARTIFACTS),
    );
    // The key goes to DevTune only, never to Storage.
    for (const call of calls)
      expect(call.headers.Authorization).toBe(
        call.method === 'PUT' ? undefined : `Bearer ${TARGET.apiKey}`,
      );
  });

  it('resumes an upload that stopped partway, sending only what is not stored, and completes once', async () => {
    const dir = await writeTestBundle(out);
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [
        created(RUN_ID, NAMES, ALL_SIGNED),
        // The retry: meta.json was stored before the connection dropped.
        created(RUN_ID, NAMES, {
          'transcript.jsonl': ALL_SIGNED['transcript.jsonl'],
          'diff.patch': ALL_SIGNED['diff.patch'],
        }),
      ],
      [`PUT ${ALL_SIGNED['meta.json']}`]: [{ status: 200, body: {} }],
      [`PUT ${ALL_SIGNED['transcript.jsonl']}`]: [
        new TypeError('fetch failed', {
          cause: Object.assign(new Error('read ECONNRESET'), {
            code: 'ECONNRESET',
          }),
        }),
      ],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    await expect(uploadBundle(readBundle(dir), TARGET)).rejects.toThrow(
      new UploadError(
        'Uploading artifacts/transcript.jsonl to storage failed (ECONNRESET). Run agentpicks upload again to upload the remaining artifacts.',
      ),
    );
    expect(calls.some((c) => c.url.endsWith('/complete'))).toBe(false);

    await expect(uploadBundle(readBundle(dir), TARGET)).resolves.toMatchObject({
      runId: RUN_ID,
      sent: 2,
    });
    expect(calls.map((c) => `${c.method} ${c.url}`).slice(3)).toEqual([
      `POST ${UPLOADS}`,
      `PUT ${ALL_SIGNED['transcript.jsonl']}`,
      `PUT ${ALL_SIGNED['diff.patch']}`,
      `POST ${UPLOADS}/${RUN_ID}/complete`,
    ]);
  });

  it('counts an artifact another upload of the same bundle stored first as stored', async () => {
    const dir = await writeTestBundle(out);
    stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, ALL_SIGNED)],
      [`PUT ${ALL_SIGNED['meta.json']}`]: [
        {
          status: 400,
          body: { statusCode: '409', error: 'Duplicate', message: 'exists' },
        },
      ],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    await expect(uploadBundle(readBundle(dir), TARGET)).resolves.toMatchObject({
      sent: 2,
    });
  });

  it('leaves a completed upload alone: nothing is PUT and it is not completed again', async () => {
    const dir = await writeTestBundle(out);
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, {}, 'completed')],
    });
    await expect(uploadBundle(readBundle(dir), TARGET)).resolves.toEqual({
      runId: RUN_ID,
      statusUrl: `${UPLOADS}/${RUN_ID}`,
      webUrl: null,
      sent: 0,
      analysis: 'pending',
    });
    expect(calls).toHaveLength(1);
  });

  it('says how to log in when DevTune refuses the key', async () => {
    const dir = await writeTestBundle(out);
    stubFetch({
      [`POST ${UPLOADS}`]: [
        {
          status: 401,
          body: {
            error: 'unauthorized',
            message: 'Invalid or missing API key',
            status: 401,
          },
        },
      ],
    });
    await expect(uploadBundle(readBundle(dir), TARGET)).rejects.toThrow(
      new UploadError(
        'Invalid or missing API key. Run agentpicks login, or set DEVTUNE_API_KEY.',
        { status: 401 },
      ),
    );
  });

  it('names DevTune and the failure code when it cannot be reached, never the transport message, which can quote the key', async () => {
    const dir = await writeTestBundle(out);
    stubFetch({
      [`POST ${UPLOADS}`]: [
        new TypeError(`invalid header value Bearer ${TARGET.apiKey}`, {
          cause: Object.assign(new Error(`header ${TARGET.apiKey}`), {
            code: 'ENOTFOUND',
          }),
        }),
      ],
    });
    const error = await uploadBundle(readBundle(dir), TARGET).catch(
      (e: unknown) => e,
    );
    expect(error).toEqual(
      new UploadError(
        "Couldn't reach DevTune at https://devtune.test/api/v2 (ENOTFOUND). Check the connection and try again.",
        { transient: true },
      ),
    );
  });
});

describe('readBundle', () => {
  it('reads the setup file path a bundle records, and a bundle from before bundles recorded one, and sends DevTune neither', async () => {
    const setup = {
      name: 'errors',
      path: 'examples/errors.yaml',
      from: 'error-tracking',
      id: null,
      job: 'Add error tracking',
    };
    const recorded = await writeTestBundle(out, RUN_ID, ARTIFACTS, setup);
    const { path: _path, ...older } = setup;
    const old = await writeTestBundle(
      out,
      '0f9d5a8e-5d1c-4b8e-9a43-3c1f0e6b7a22',
      ARTIFACTS,
      older,
    );
    expect(readBundle(recorded).setup).toEqual(setup);
    expect(readBundle(old).setup).toEqual(older);

    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, ALL_SIGNED)],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    await uploadBundle(readBundle(recorded), TARGET);
    for (const call of calls)
      expect(call.body ?? '').not.toContain('examples/errors.yaml');
  });

  it('refuses an artifact that changed after the bundle was written', async () => {
    const dir = await writeTestBundle(out);
    writeFileSync(join(dir, 'artifacts/diff.patch'), '+changed\n');
    expect(() => readBundle(dir)).toThrow(BundleError);
    expect(() => readBundle(dir)).toThrow(
      /artifacts\/diff\.patch isn't the file its manifest declares/,
    );
  });

  it('refuses an artifact that is a symlink, even to a file with the declared bytes', async () => {
    const dir = await writeTestBundle(out);
    const target = join(out, 'elsewhere.patch');
    writeFileSync(target, ARTIFACTS['diff.patch']);
    rmSync(join(dir, 'artifacts/diff.patch'));
    symlinkSync(target, join(dir, 'artifacts/diff.patch'));
    expect(() => readBundle(dir)).toThrow(
      /artifacts\/diff\.patch isn't the file its manifest declares/,
    );
  });

  it('refuses an artifact over the size DevTune takes for it, before reading it', async () => {
    const dir = await writeTestBundle(out, RUN_ID, {
      ...ARTIFACTS,
      'diff.patch': '+'.repeat(UPLOAD_ARTIFACT_BYTE_LIMITS['diff.patch'] + 1),
    });
    expect(() => readBundle(dir)).toThrow(
      new BundleError(
        `${join(dir, 'artifacts/diff.patch')} is 800001 bytes; DevTune takes at most 800000 for diff.patch.`,
      ),
    );
  });
});

function cli(env: Record<string, string> = {}, now = FAKE_NOW) {
  const lines: string[] = [];
  const errors: string[] = [];
  const openBrowser = vi.fn(async (_url: string) => {});
  const ctx: CliContext = {
    io: { ...fakeHost({ env }), now: () => now },
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: out,
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
    openBrowser,
  };
  return { ctx, lines, errors, openBrowser };
}

const WEB_ENV = { DEVTUNE_API_BASE_URL: TARGET.baseUrl };
const DEV_ENV = { ...WEB_ENV, DEVTUNE_API_KEY: TARGET.apiKey };
const SECOND_RUN = 'ffffffff-5d1c-4b8e-9a43-3c1f0e6b7a21';
const SECOND_PAGE = PAGE.replace(RUN_ID, SECOND_RUN);

function completedWithPage(runId: string, web_url: string) {
  const reply = completed(runId);
  return {
    ...reply,
    body: {
      ...reply.body,
      data: { ...reply.body.data, web_url },
    },
  };
}

describe('agentpicks open', () => {
  it('opens pages uploaded to a custom API base from a shell using that base', async () => {
    const root = join(out, 'custom bundles');
    const one = await writeTestBundle(root);
    const two = await writeTestBundle(root, SECOND_RUN);
    await writeTestBundle(root, 'afffffff-5d1c-4b8e-9a43-3c1f0e6b7a21');
    const manifest = readFileSync(join(two, 'manifest.json'), 'utf8');
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [
        created(RUN_ID, NAMES, {}),
        created(SECOND_RUN, NAMES, {}),
      ],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completedWithPage(RUN_ID, PAGE)],
      [`POST ${UPLOADS}/${SECOND_RUN}/complete`]: [
        completedWithPage(SECOND_RUN, SECOND_PAGE),
      ],
    });
    expect(await main(['upload', one], cli(DEV_ENV).ctx)).toBe(0);
    expect(await main(['upload', two], cli(DEV_ENV, FAKE_NOW + 1).ctx)).toBe(0);
    expect(readFileSync(join(two, 'manifest.json'), 'utf8')).toBe(manifest);
    const beforeOpen = calls.length;

    const selected = cli(WEB_ENV);
    expect(
      await main(['open', RUN_ID.slice(0, 8), '--dir', root], selected.ctx),
    ).toBe(0);
    expect(selected.openBrowser).toHaveBeenCalledExactlyOnceWith(PAGE);
    expect(selected.lines).toEqual([`  View in DevTune: ${PAGE}`]);

    const latest = cli(WEB_ENV);
    latest.openBrowser.mockRejectedValueOnce(new Error('no browser'));
    expect(await main(['open', '--dir', root], latest.ctx)).toBe(0);
    expect(latest.openBrowser).toHaveBeenCalledExactlyOnceWith(SECOND_PAGE);
    expect(latest.lines).toEqual([`  View in DevTune: ${SECOND_PAGE}`]);
    expect(latest.errors).toEqual([]);
    expect(calls).toHaveLength(beforeOpen);
  });

  it('skips a page from a different upload origin and opens the older receipt', async () => {
    const root = join(out, DEFAULT_RUNS_DIR);
    const one = await writeTestBundle(root);
    const two = await writeTestBundle(root, SECOND_RUN);
    stubFetch({
      [`POST ${UPLOADS}`]: [
        created(RUN_ID, NAMES, {}),
        created(SECOND_RUN, NAMES, {}),
      ],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completedWithPage(RUN_ID, PAGE)],
      [`POST ${UPLOADS}/${SECOND_RUN}/complete`]: [
        completedWithPage(SECOND_RUN, 'https://other.test/run'),
      ],
    });
    expect(await main(['upload', one], cli(DEV_ENV).ctx)).toBe(0);
    expect(await main(['upload', two], cli(DEV_ENV, FAKE_NOW + 1).ctx)).toBe(0);
    expect(existsSync(join(two, '.devtune-upload.json'))).toBe(false);

    const { ctx, lines, openBrowser } = cli(WEB_ENV);
    expect(await main(['open'], ctx)).toBe(0);
    expect(lines).toEqual([`  View in DevTune: ${PAGE}`]);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(PAGE);
  });

  it('opens a saved page with another local-only run and an unusable DevTune key', async () => {
    const root = join(out, DEFAULT_RUNS_DIR);
    const one = await writeTestBundle(root);
    await writeTestBundle(root, SECOND_RUN);
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, {})],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completedWithPage(RUN_ID, PAGE)],
    });
    expect(await main(['upload', one], cli(DEV_ENV).ctx)).toBe(0);

    const beforeOpen = calls.length;
    for (const env of [DEV_ENV, { ...DEV_ENV, DEVTUNE_API_KEY: 'malformed' }]) {
      const { ctx, lines, openBrowser } = cli(env);
      expect(await main(['open'], ctx)).toBe(0);
      expect(openBrowser).toHaveBeenCalledExactlyOnceWith(PAGE);
      expect(lines).toEqual([`  View in DevTune: ${PAGE}`]);
    }
    expect(calls).toHaveLength(beforeOpen);
  });

  it('keeps a password in DEVTUNE_API_BASE_URL off standard error', async () => {
    const password = 'hunter2-secret-0007';
    const env = {
      DEVTUNE_API_BASE_URL: `https://dev:${password}@devtune.test/api/v2`,
    };
    const dir = await writeTestBundle(join(out, DEFAULT_RUNS_DIR));
    const unsaved = cli(env);
    expect(await main(['open'], unsaved.ctx)).toBe(1);
    expect(unsaved.errors).toEqual([
      `No saved DevTune page for run ${RUN_ID}. Run agentpicks upload ${dir} to upload it or print its page.`,
    ]);

    writeFileSync(
      join(dir, '.devtune-upload.json'),
      JSON.stringify({ runId: RUN_ID, uploadedAt: FAKE_NOW, webUrl: PAGE }),
    );
    const saved = cli(env);
    expect(await main(['open'], saved.ctx)).toBe(1);
    expect(saved.errors).toEqual([
      'DEVTUNE_API_BASE_URL must be an HTTPS address ending in /api/v2, with no user or password in it (HTTP only on this machine). Correct it, or unset it to use devtune.ai.',
    ]);
    expect(saved.openBrowser).not.toHaveBeenCalled();
    expect([...unsaved.errors, ...saved.errors].join('\n')).not.toContain(
      password,
    );
  });

  it('saves the page returned by retrying a completed upload without sending artifacts', async () => {
    const dir = await writeTestBundle(join(out, DEFAULT_RUNS_DIR));
    const existing = created(RUN_ID, NAMES, {}, 'completed');
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [
        {
          ...existing,
          body: {
            ...existing.body,
            data: { ...existing.body.data, web_url: PAGE },
          },
        },
      ],
    });
    expect(await main(['upload', dir], cli(DEV_ENV).ctx)).toBe(0);
    const { ctx, lines, openBrowser } = cli(WEB_ENV);
    expect(await main(['open'], ctx)).toBe(0);
    expect(lines).toEqual([`  View in DevTune: ${PAGE}`]);
    expect(openBrowser).toHaveBeenCalledExactlyOnceWith(PAGE);
    expect(calls.map(({ method, url }) => [method, url])).toEqual([
      ['POST', UPLOADS],
    ]);
  });

  it.each([
    [' HTTPS://DEVTUNE.AI:443/home/../run\n', 'https://devtune.ai/run'],
    ['blob:https://devtune.ai/run', null],
    ['not a url', null],
  ])(
    'normalises saved links and ignores unusable URLs (%s)',
    async (webUrl, page) => {
      const dir = await writeTestBundle(join(out, DEFAULT_RUNS_DIR));
      writeFileSync(
        join(dir, '.devtune-upload.json'),
        JSON.stringify({
          runId: RUN_ID,
          uploadedAt: FAKE_NOW,
          webUrl,
        }),
      );
      const { ctx, lines, errors, openBrowser } = cli();
      expect(await main(['open'], ctx)).toBe(page ? 0 : 1);
      if (page) {
        expect(lines).toEqual([`  View in DevTune: ${page}`]);
        expect(openBrowser).toHaveBeenCalledExactlyOnceWith(page);
      } else {
        expect(lines).toEqual([]);
        expect(errors).toEqual([
          `No saved DevTune page for run ${RUN_ID}. Run agentpicks upload ${dir} to upload it or print its page.`,
        ]);
        expect(openBrowser).not.toHaveBeenCalled();
      }
    },
  );
});

describe('agentpicks upload', () => {
  it('uploads a --category bundle as its template beside a setup file of that template linked to DevTune', async () => {
    mkdirSync(join(out, 'agentpicks'));
    writeFileSync(
      join(out, 'agentpicks', 'error-tracking.yaml'),
      `id: ${ERROR_TRACKING_COPY.id}\nfrom: error-tracking\ntools: {own: sentry}\nstacks: [nextjs]\n`,
    );
    const dir = await writeTestBundle(join(out, 'runs'));
    const calls = stubFetch({
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, {})],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    const { ctx, errors } = cli(DEV_ENV);
    expect(await main(['upload', dir], ctx)).toBe(0);
    expect(errors).toEqual([]);
    expect(calls.map((call) => call.method)).toEqual(['POST', 'POST']);
    expect(JSON.parse(calls[0]!.body!).request.category).toBe('error-tracking');
  });

  it('uploads a kept template setup bundle as its template where its setup file is not', async () => {
    const dir = await writeTestBundle(join(out, 'runs'), RUN_ID, ARTIFACTS, {
      name: 'error-tracking',
      path: 'agentpicks/error-tracking.yaml',
      from: 'error-tracking',
      id: null,
      job: 'Error tracking',
      asked: 'a'.repeat(64),
    });
    const calls = stubFetch({
      [`GET ${SETUPS}`]: [setupList([ERROR_TRACKING_COPY])],
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, {})],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    const { ctx, errors } = cli(DEV_ENV);
    expect(await main(['upload', dir], ctx)).toBe(0);
    expect(errors).toEqual([]);
    const sent = calls.find((call) => call.method === 'POST')!;
    expect(JSON.parse(sent.body!).request.category).toBe('error-tracking');
  });
});

describe('agentpicks upload --json', () => {
  it('lists each bundle uploaded with its run id and page, and each refused with why, exiting as upload does', async () => {
    const root = join(out, 'runs');
    const one = await writeTestBundle(root);
    const two = await writeTestBundle(root, SECOND_RUN);
    stubFetch({
      [`POST ${UPLOADS}`]: [
        created(RUN_ID, NAMES, {}),
        refused(409, 'run_exists', 'DevTune already holds this run.'),
      ],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completedWithPage(RUN_ID, PAGE)],
    });
    const { ctx, lines, errors } = cli(DEV_ENV);
    expect(await main(['upload', root, '--json'], ctx)).toBe(1);
    expect(errors).toEqual([]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0]!)).toEqual({
      bundles: [
        {
          dir: one,
          uploaded: true,
          runId: RUN_ID,
          webUrl: PAGE,
          statusUrl: `${UPLOADS}/${RUN_ID}`,
          analysis: 'pending',
          warning: null,
          reason: null,
        },
        {
          dir: two,
          uploaded: false,
          runId: null,
          webUrl: null,
          statusUrl: null,
          analysis: null,
          warning: null,
          reason: expect.stringContaining('DevTune already holds this run.'),
        },
      ],
    });
  });

  it('keeps stdout one object when a category bundle names the project setup it bypasses', async () => {
    const dir = await writeTestBundle(join(out, 'runs'), RUN_ID, ARTIFACTS, {
      name: 'error-tracking',
      from: 'error-tracking',
      id: null,
      job: 'Add error tracking',
    });
    stubFetch({
      [`GET ${SETUPS}`]: [setupList([ERROR_TRACKING_COPY])],
      [`POST ${UPLOADS}`]: [created(RUN_ID, NAMES, {})],
      [`POST ${UPLOADS}/${RUN_ID}/complete`]: [completed(RUN_ID)],
    });
    const { ctx, lines } = cli(DEV_ENV);
    expect(await main(['upload', dir, '--json'], ctx)).toBe(0);
    const printed = JSON.parse(lines.join('\n'));
    expect(printed).toEqual({
      bundles: [expect.objectContaining({ dir, uploaded: true, webUrl: null })],
    });
    expectNamesRun(printed.bundles[0].warning, dir);
    expect(printed.bundles[0].warning).toContain('error-tracking-setup');
  });

  it('refuses --json with --verbose', async () => {
    const { ctx, errors } = cli(DEV_ENV);
    expect(await main(['upload', out, '--json', '--verbose'], ctx)).toBe(1);
    expect(errors).toEqual([
      'agentpicks upload --json lists bundles without their files: pass it without --verbose.',
    ]);
  });
});
