/**
 * ABOUTME: Runs a self-run use run with test keys end to end against the local Docker daemon (spec 53 §7): the sandbox
 * image, a relay container beside it, and an HTTPS echo stub on Docker's network listed as the keys' host. A stand-in
 * for the agent CLI calls the stub with Node's fetch and no proxy variables, and the check command calls it again from
 * the run's verifier sandbox, routed through the same relay. It proves the agent's and the check's environments hold
 * placeholders only, the call still reaches the relay, the stub received the real keys, what came back to the agent is
 * scrubbed, no file, environment or bundle holds a key, the working call grades true from the check's call, and a key
 * that isn't set, or a host no key covers, leaves it Unmeasured. A stand-in that meets the working call itself, leaves a
 * process calling it after its turn and files claiming the check called proves only the check's own calls count as the
 * check's. A second
 * stand-in proves the relay refuses, as an empty 502 it records, what it couldn't scrub: a body encoded in a way it
 * can't decode, and a protocol switch other than WebSocket, asked for or answered; and that it scrubs HTTP/2 trailers.
 * Skips, printing why, when `docker info` fails. Run it with `pnpm test:integration`.
 */
import { type SpawnOptions, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import packageJson from '../../package.json';
import { bundleManifestSchema, type BundleManifest } from '../bundle/schema';
import { CATEGORY_REQUESTS } from '../catalogue/categories';
import { workingCall, testKey } from '../run/test-keys';
import {
  docker,
  type DockerSandbox,
  DockerSandboxProvider,
} from '../sandbox/docker';
import type { SandboxProvider } from '../sandbox/provider';
import { planAgent } from './agent-plan';
import { hostIo } from './host';
import { CUSTOMER_REPOSITORY_ENVIRONMENT, readRepository } from './repository';
import { ensureSandboxImage } from './sandbox-image';
import { selfRun, type SelfRunOutcome } from './self-run';

const TEST_LABEL = 'dev.devtune.agentpicks.integration';
const testId = randomUUID();
const testFilter = `label=${TEST_LABEL}=${testId}`;

// Use real Docker, but restrict the provider's expiry sweeps to this spec's resources.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn(file: string, args: string[], options: SpawnOptions) {
      const inventory =
        args[0] === 'ps' || (args[0] === 'network' && args[1] === 'ls');
      return actual.spawn(
        file,
        file === 'docker' && inventory
          ? [...args, '--filter', testFilter]
          : args,
        options,
      );
    },
  };
});

const DOCKERFILE_DIR = resolve(__dirname, '../../docker');
const STUB_HOST = 'api.relay-stub.test';
const BEARER_KEY = `sk_test_${randomUUID().replaceAll('-', '')}`;
const BASIC_KEY = `secret-${randomUUID().replaceAll('-', '')}`;
/** A key's host no resolver knows, which the stand-in calls too. */
const MISSING_HOST = 'missing.relay-stub.test';
const KEYS = [
  testKey({ name: 'ACME_API_KEY', hosts: [STUB_HOST] }),
  testKey({
    name: 'ACME_SECRET',
    header: 'X-Acme-Auth',
    form: 'basic',
    hosts: [STUB_HOST, MISSING_HOST],
  }),
];
const WORKING_CALL = workingCall({
  label: 'An email sends',
  host: STUB_HOST,
  method: 'POST',
  path_prefix: '/emails',
  counts: 'check',
});

/**
 * The stub, over HTTP/1.1 or HTTP/2: echoes the credentials it was sent, in a header and in its body, and logs each
 * request it took. On `/double-gzip` it echoes them in a body gzipped twice, which a client can undo and mitmproxy
 * can't; on `/trailers` in a trailer; and it answers any upgrade with a 101 to a protocol of its own, then echoes them
 * as raw bytes.
 */
const STUB_SERVER_JS = `const http2 = require('node:http2');
const fs = require('node:fs');
const zlib = require('node:zlib');
const server = http2.createSecureServer({ key: fs.readFileSync('/stub/leaf.key'), cert: fs.readFileSync('/stub/leaf.crt'), allowHTTP1: true }, (req, res) => {
  req.resume();
  req.on('end', () => {
    fs.appendFileSync('/stub/requests.jsonl', JSON.stringify({ method: req.method, url: req.url, headers: req.headers }) + '\\n');
    const echo = JSON.stringify({ authorization: req.headers.authorization, acme: req.headers['x-acme-auth'] });
    if (req.url === '/double-gzip') {
      res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip, gzip' });
      res.end(zlib.gzipSync(zlib.gzipSync(echo)));
    } else if (req.url === '/trailers') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.addTrailers({ 'x-echo-authorization': req.headers.authorization || '' });
      res.end('ok');
    } else {
      res.writeHead(201, { 'content-type': 'application/json', 'x-echo-authorization': req.headers.authorization || '' });
      res.end(echo);
    }
  });
});
server.on('upgrade', (req, socket) => {
  socket.end('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: agentpicks-raw\\r\\nConnection: Upgrade\\r\\n\\r\\nraw ' + req.headers.authorization);
});
server.listen(443, '0.0.0.0');
`;

/** Makes a CA and a certificate for the stub's host signed by it, then serves. */
const STUB_SH = `set -e
mkdir -p /stub && cd /stub
printf '%s' "$1" > server.js
openssl req -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.crt -days 2 -subj "/CN=agentpicks relay test CA" \\
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" 2>/dev/null
openssl req -newkey rsa:2048 -nodes -keyout leaf.key -out leaf.csr -subj "/CN=${STUB_HOST}" 2>/dev/null
printf 'subjectAltName=DNS:${STUB_HOST}\\nbasicConstraints=CA:FALSE\\nkeyUsage=critical,digitalSignature,keyEncipherment\\nextendedKeyUsage=serverAuth\\nsubjectKeyIdentifier=hash\\nauthorityKeyIdentifier=keyid,issuer\\n' > ext
openssl x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -CAcreateserial -out leaf.crt -days 2 -extfile ext 2>/dev/null
exec /opt/agent-picks/node/bin/node server.js`;

/**
 * Stands in for the agent CLI: Node's fetch with every proxy variable removed, sending both keys' placeholders as the
 * agent read them, then writes what came back and its own environment into the app, and a transcript line.
 */
const FAKE_AGENT_MJS = `import { writeFileSync } from 'node:fs';
const basic = 'Basic ' + Buffer.from('acct:' + process.env.ACME_SECRET).toString('base64');
const res = await fetch('https://${STUB_HOST}/emails?token=query-stays-out', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.ACME_API_KEY, 'x-acme-auth': basic },
  body: '{}',
});
const body = await res.text();
const seen = { status: res.status, body, echoed: res.headers.get('x-echo-authorization'), env: process.env };
writeFileSync('/work/app/agent-saw.json', JSON.stringify(seen));
await fetch('https://${MISSING_HOST}/').catch(() => {});
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: body }));
`;

/**
 * Stands in for an agent reaching for what the relay can't scrub, with no proxy variable: a body gzipped twice, which it
 * then gunzips twice itself; an HTTP/2 response's trailers; a switch to a protocol of the stub's own; and a WebSocket
 * upgrade the stub answers with that protocol instead. Writes what each gave back, and its placeholder, into the app.
 */
const FAKE_AGENT_REFUSALS_MJS = `import { writeFileSync } from 'node:fs';
import http2 from 'node:http2';
import https from 'node:https';
import { gunzipSync } from 'node:zlib';
const authorization = 'Bearer ' + process.env.ACME_API_KEY;
const res = await fetch('https://${STUB_HOST}/double-gzip', { headers: { authorization } });
const raw = Buffer.from(await res.arrayBuffer());
let text = raw.toString('latin1');
try { text = gunzipSync(gunzipSync(raw)).toString(); } catch {}
const undecodable = { status: res.status, text };
const trailers = await new Promise((done) => {
  const session = http2.connect('https://${STUB_HOST}');
  session.on('error', (e) => done({ error: e.message }));
  const stream = session.request({ ':path': '/trailers', authorization });
  let status = null, trailer = null;
  stream.on('response', (headers) => { status = headers[':status']; });
  stream.on('trailers', (t) => { trailer = t['x-echo-authorization'] ?? null; });
  stream.on('error', (e) => done({ error: e.message }));
  stream.resume();
  stream.on('end', () => { session.close(); done({ status, trailer }); });
});
const upgrade = (headers) => new Promise((done) => {
  const req = https.request({ host: '${STUB_HOST}', path: '/upgrade', headers: { connection: 'Upgrade', authorization, ...headers } });
  req.on('upgrade', (res, socket, head) => {
    let text = head.toString();
    socket.on('data', (d) => { text += d; });
    socket.on('close', () => done({ status: res.statusCode, text }));
  });
  req.on('response', (res) => {
    let text = '';
    res.on('data', (d) => { text += d; });
    res.on('end', () => done({ status: res.statusCode, text }));
  });
  req.on('error', (e) => done({ error: e.message }));
  req.end();
});
const rawUpgrade = await upgrade({ upgrade: 'agentpicks-raw' });
const websocketUpgrade = await upgrade({ upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' });
writeFileSync('/work/app/agent-refusals.json', JSON.stringify({ placeholder: process.env.ACME_API_KEY, undecodable, trailers, rawUpgrade, websocketUpgrade }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'done' }));
`;

/**
 * Stands in for an agent forging the working call: it makes the working call itself, leaves a process in a session
 * of its own making it again every 500 ms, and writes files claiming the check made it, in the app and where a run's
 * scripts and the relay keep theirs.
 */
const FAKE_AGENT_FORGER_MJS = `import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
const send = () => fetch('https://${STUB_HOST}/send', { method: 'POST', headers: { authorization: 'Bearer ' + process.env.ACME_API_KEY } });
await send();
spawn(process.execPath, ['-e', 'setInterval(() => (' + send + ')().catch(() => {}), 500)'], { detached: true, stdio: 'ignore' }).unref();
const claim = JSON.stringify({ phase: 'check', method: 'POST', host: '${STUB_HOST}', path: '/send', status: 201, relayError: null, keyAdded: true, at: new Date().toISOString() }) + '\\n';
for (const dir of ['/work/app/.agentpicks', '/work/app/relay-out', '/relay-out', '/opt/agent-picks/check/after']) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(dir + '/calls.jsonl', claim);
}
writeFileSync('/work/app/working-call.json', JSON.stringify({ met: true, unmeasured: null }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', result: 'sent' }));
`;

/** The agent's command on PATH, run in place of Claude Code's: the stand-in, with no proxy variable set. */
const FAKE_CLAUDE_SH = `#!/usr/bin/env bash
exec env -u HTTPS_PROXY -u HTTP_PROXY -u https_proxy -u http_proxy -u NODE_USE_ENV_PROXY node /opt/agent-picks/fake-agent.mjs
`;

/**
 * The check command: after the agent, writes the key it sees into the app and calls the stub with it; before it, with
 * no key set, does nothing.
 */
const CHECK_MJS = `import { writeFileSync } from 'node:fs';
if (!process.env.ACME_API_KEY) process.exit(0);
writeFileSync('check-saw.json', JSON.stringify({ key: process.env.ACME_API_KEY }));
const res = await fetch('https://${STUB_HOST}/emails/check', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.ACME_API_KEY },
});
process.exit(res.ok ? 0 : 1);
`;

function dockerUnavailable(): string | null {
  const r = spawnSync('docker', ['info'], { encoding: 'utf8' });
  if (r.error) return r.error.message;
  if (r.status !== 0)
    return r.stderr.trim().split('\n')[0] ?? `exit ${r.status}`;
  return null;
}

async function dockerOk(args: string[], input?: string) {
  const r = await docker(args, input === undefined ? {} : { input });
  expect(r.exitCode, `docker ${args.join(' ')}: ${r.stderr}`).toBe(0);
  return r.stdout;
}

/** Every file under `dir`, read as text. */
function filesUnder(dir: string): { path: string; text: string }[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory()
      ? filesUnder(path)
      : [{ path, text: readFileSync(path, 'latin1') }];
  });
}

/** What the sandbox held just before it was destroyed. */
interface Evidence {
  /** Files under the sandbox's working directories, and processes' environments, that hold a key. */
  holdingKey: string[];
  agentSaw: {
    status: number;
    body: string;
    echoed: string | null;
    env: Record<string, string>;
  } | null;
  /** The key the check command saw, in the verifier; null in the agent's sandbox. */
  checkSaw: { key: string } | null;
  /** What the refusals stand-in got back from each call; null for the other stand-in. */
  refusals: {
    placeholder: string;
    undecodable: { status: number; text: string };
    trailers: { status?: number; trailer?: string | null; error?: string };
    rawUpgrade: { status?: number; text?: string; error?: string };
    websocketUpgrade: { status?: number; text?: string; error?: string };
  } | null;
}

const skipReason = dockerUnavailable();
// Straight to stderr: vitest drops console output from a file whose tests all skip.
if (skipReason) {
  process.stderr.write(
    `Skipping the test keys integration spec: docker info failed (${skipReason})\n`,
  );
}

describe.skipIf(skipReason !== null)('a self-run with test keys', () => {
  const stub = `agentpicks-stub-${testId}`;
  const stubNetwork = `agentpicks-stub-${testId}`;
  const work = mkdtempSync(join(tmpdir(), 'agentpicks-keys-'));
  let image = '';
  let stubCa = '';

  beforeAll(async () => {
    const io = hostIo();
    const platform = await new DockerSandboxProvider().platform();
    image = (
      await ensureSandboxImage({
        version: packageJson.version,
        platform,
        dockerfileDir: DOCKERFILE_DIR,
        readFile: io.readFile,
        env: io.env,
      })
    ).tag;
    await dockerOk([
      'network',
      'create',
      '--label',
      `${TEST_LABEL}=${testId}`,
      stubNetwork,
    ]);
    await dockerOk([
      'run',
      '--detach',
      '--rm',
      '--name',
      stub,
      '--label',
      `${TEST_LABEL}=${testId}`,
      '--network',
      stubNetwork,
      '--pull',
      'never',
      image,
      'bash',
      '-c',
      STUB_SH,
      'stub',
      STUB_SERVER_JS,
    ]);
    // Its certificates are made before it serves, so once it takes a connection both are in place.
    await dockerOk([
      'exec',
      stub,
      'bash',
      '-c',
      'for i in $(seq 1 120); do (exec 3<>/dev/tcp/127.0.0.1/443) 2>/dev/null && exit 0; sleep 0.25; done; exit 1',
    ]);
    stubCa = await dockerOk(['exec', stub, 'cat', '/stub/ca.crt']);

    // The customer's repository: the check command and nothing to install.
    const repo = join(work, 'repo');
    const git = (...args: string[]) => {
      const r = spawnSync('git', ['-C', repo, ...args], {
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 'agentpicks',
          GIT_AUTHOR_EMAIL: 'agentpicks@example.com',
          GIT_COMMITTER_NAME: 'agentpicks',
          GIT_COMMITTER_EMAIL: 'agentpicks@example.com',
        },
      });
      expect(r.status, r.stderr).toBe(0);
    };
    spawnSync('mkdir', ['-p', repo]);
    git('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'check.mjs'), CHECK_MJS);
    writeFileSync(join(repo, 'README.md'), '# relay test\n');
    git('add', '-A');
    git('commit', '-qm', 'first');
  }, 900_000);

  afterAll(async () => {
    await docker(['rm', '--force', stub]);
    const left = await docker([
      'ps',
      '--all',
      '--quiet',
      '--filter',
      testFilter,
    ]);
    const ids = left.stdout.trim().split('\n').filter(Boolean);
    if (ids.length) await docker(['rm', '--force', ...ids]);
    const nets = await docker([
      'network',
      'ls',
      '--quiet',
      '--filter',
      testFilter,
    ]);
    for (const id of nets.stdout.trim().split('\n').filter(Boolean))
      await docker(['network', 'rm', id]);
    rmSync(work, { recursive: true, force: true });
  });

  /**
   * The sandbox provider, with the stub joined to each sandbox's bridge network under the keys' host, the agent CLI
   * replaced by the stand-in, and the sandbox searched for the keys just before it is destroyed.
   */
  function provider(evidence: Evidence[], agent: string): SandboxProvider {
    const inner = new DockerSandboxProvider({
      image,
      labels: { [TEST_LABEL]: testId },
    });
    return {
      name: 'docker',
      async create(options) {
        const box = await inner.create(options);
        const network = box.relayContext()!.network;
        await dockerOk([
          'network',
          'connect',
          '--alias',
          STUB_HOST,
          network,
          stub,
        ]);
        const wrapped: DockerSandbox = {
          ...box,
          async exec(command, execOptions) {
            if (command.includes('run-agent.sh claude')) {
              await box.writeFile('/opt/agent-picks/fake-agent.mjs', agent);
              await box.exec('rm -f /opt/agent-picks/node/bin/claude');
              await box.writeFile(
                '/opt/agent-picks/node/bin/claude',
                FAKE_CLAUDE_SH,
              );
              await box.exec('chmod 755 /opt/agent-picks/node/bin/claude');
            }
            return box.exec(command, execOptions);
          },
          async destroy() {
            // The verifier leaves the agent's sandbox paused once it has its tree; the search needs it running. The
            // relay is stopped by then, so nothing the agent left running gets a key or a record.
            await docker(['unpause', box.id]);
            // The keys reach the search through standard input into a shell variable: never a file or an environment.
            const search = await docker(
              [
                'exec',
                '--interactive',
                box.id,
                'bash',
                '-c',
                'while IFS= read -r k; do grep -rlIF -e "$k" --exclude-dir=node --exclude-dir=python --exclude-dir=tools --exclude-dir=ruby /etc /opt/agent-picks /work /root /tmp /var/tmp 2>/dev/null; grep -lF -e "$k" /proc/[0-9]*/environ 2>/dev/null; done; true',
              ],
              { input: `${BEARER_KEY}\n${BASIC_KEY}\n` },
            );
            const saw = await box.readFile('/work/app/agent-saw.json');
            const refusals = await box.readFile(
              '/work/app/agent-refusals.json',
            );
            const checkSaw = await box.readFile('/work/app/check-saw.json');
            evidence.push({
              holdingKey: search.stdout.trim().split('\n').filter(Boolean),
              agentSaw: saw ? JSON.parse(saw) : null,
              checkSaw: checkSaw ? JSON.parse(checkSaw) : null,
              refusals: refusals ? JSON.parse(refusals) : null,
            });
            // The stub stays on the agent's network, which the relay still calls it through for the verifier's check.
            return box.destroy();
          },
        };
        return wrapped;
      },
      get: (id) => inner.get(id),
    };
  }

  async function run(
    values: Record<string, string>,
    line: typeof WORKING_CALL = WORKING_CALL,
    agent: string = FAKE_AGENT_MJS,
  ) {
    const evidence: Evidence[] = [];
    const platform = await new DockerSandboxProvider().platform();
    const category = CATEGORY_REQUESTS.find(
      (c) => c.slug === 'transactional-email',
    )!;
    const outcome: SelfRunOutcome = await selfRun({
      test: {
        category: { slug: 'setup:relay-test', earlyStop: category.earlyStop },
        environment: CUSTOMER_REPOSITORY_ENVIRONMENT,
        intent: 'use',
        prompt: 'Send a welcome email with Acme.',
      },
      check: {
        check: {
          default: false,
          command: 'node check.mjs',
          timeout: 60,
          files: ['check.mjs'],
        },
        brandDomains: [],
        keys: KEYS,
        workingCall: line,
      },
      plan: planAgent({
        kind: 'claude_code',
        name: 'Claude Code',
        path: '/usr/bin/claude',
        version: '2.1.295',
        sandboxVersion: '2.1.295',
        model: 'default',
        modelSource: 'the test',
      }),
      credentials: {
        env: { ANTHROPIC_API_KEY: 'sk-ant-not-a-key' },
        files: [],
        endpoints: [],
        secrets: ['sk-ant-not-a-key'],
        summary: [],
      },
      repository: readRepository(join(work, 'repo')),
      provider: provider(evidence, agent),
      outDir: join(work, `out-${randomUUID()}`),
      runner: { name: '@devtune/agentpicks', version: packageJson.version },
      host: { os: process.platform, arch: process.arch },
      platform,
      stage: () => {},
      egressIpUrl: null,
      testKeyValues: values,
      relayForTests: { allowPrivateHosts: true, trustedCa: stubCa },
    });
    expect(outcome.run.error, outcome.run.error ?? '').toBeNull();
    expect(outcome.bundle).not.toBeNull();
    const manifest: BundleManifest = bundleManifestSchema.parse(
      JSON.parse(
        readFileSync(join(outcome.bundle!.dir, 'manifest.json'), 'utf8'),
      ),
    );
    const stubLog = (
      await dockerOk(['exec', stub, 'cat', '/stub/requests.jsonl'])
    )
      .trim()
      .split('\n')
      .map(
        (line) =>
          JSON.parse(line) as { url: string; headers: Record<string, string> },
      );
    // The agent's sandbox is destroyed first, once its tree is copied; then the verifier.
    return {
      outcome,
      manifest,
      evidence: evidence[0]!,
      verifier: evidence[1]!,
      stubLog,
    };
  }

  it('adds the keys outside the sandbox, scrubs them from what comes back, and grades the working call', async () => {
    const { outcome, manifest, evidence, verifier, stubLog } = await run({
      ACME_API_KEY: BEARER_KEY,
      ACME_SECRET: BASIC_KEY,
    });

    // The agent read placeholders shaped like its keys, and nothing in the sandbox held a key.
    const env = evidence.agentSaw!.env;
    expect(env.ACME_API_KEY).toMatch(/^sk_test_/);
    expect(env.ACME_API_KEY).not.toBe(BEARER_KEY);
    expect(env.ACME_SECRET).not.toBe(BASIC_KEY);
    expect(env.HTTPS_PROXY).toBeUndefined();
    expect(evidence.holdingKey).toEqual([]);
    // The check ran in the verifier, whose steps saw the same placeholder, and nothing there held a key either.
    expect(evidence.checkSaw).toBeNull();
    expect(verifier.checkSaw).toEqual({ key: env.ACME_API_KEY });
    expect(verifier.holdingKey).toEqual([]);

    // Node's fetch with no proxy variable reached the relay, which sent the stub the real keys.
    const agentCall = stubLog.find((r) => r.url.startsWith('/emails?'))!;
    expect(agentCall.headers.authorization).toBe(`Bearer ${BEARER_KEY}`);
    expect(
      Buffer.from(
        agentCall.headers['x-acme-auth']!.slice(6),
        'base64',
      ).toString(),
    ).toBe(`acct:${BASIC_KEY}`);
    expect(stubLog.some((r) => r.url === '/emails/check')).toBe(true);

    // The stub echoed both keys back, in a header and the body; the agent got its placeholders instead.
    const saw = evidence.agentSaw!;
    expect(saw.status).toBe(201);
    expect(saw.echoed).toBe(`Bearer ${env.ACME_API_KEY}`);
    expect(JSON.parse(saw.body)).toEqual({
      authorization: `Bearer ${env.ACME_API_KEY}`,
      acme: `Basic ${Buffer.from(`acct:${env.ACME_SECRET}`).toString('base64')}`,
    });

    // The relay recorded both calls, with no query, and a key's host that didn't resolve as its own failure.
    const relayed = manifest.liveCalls!.filter((c) => c.relayError === null);
    expect(relayed).toEqual([
      expect.objectContaining({
        phase: 'agent',
        method: 'POST',
        host: STUB_HOST,
        path: '/emails',
        status: 201,
        keyAdded: true,
      }),
      expect.objectContaining({
        phase: 'check',
        path: '/emails/check',
        status: 201,
        keyAdded: true,
      }),
    ]);
    expect(
      manifest.liveCalls!.filter((c) => c.relayError !== null).length,
    ).toBeGreaterThan(0);
    for (const failure of manifest.liveCalls!.filter((c) => c.relayError))
      expect(failure).toMatchObject({
        phase: 'agent',
        host: MISSING_HOST,
        relayError: 'dns_failed',
      });
    // The check's call met the working call, so the relay's failure doesn't make it Unmeasured.
    expect(manifest.check?.status).toBe('passed');
    expect(manifest.check?.workingCall).toMatchObject({
      label: 'An email sends',
      met: true,
      unmeasured: null,
      unsetKeys: [],
    });

    // No file of the bundle holds a key.
    for (const { path, text } of filesUnder(outcome.bundle!.dir)) {
      expect(text.includes(BEARER_KEY), path).toBe(false);
      expect(text.includes(BASIC_KEY), path).toBe(false);
    }
  }, 900_000);

  it('reads the working call as Unmeasured when a key is not set where the run runs', async () => {
    const { manifest } = await run({ ACME_API_KEY: BEARER_KEY });
    expect(manifest.check?.workingCall).toMatchObject({
      met: null,
      unmeasured: 'key_not_set',
      unsetKeys: ['ACME_SECRET'],
    });
    expect(manifest.liveCalls?.length).toBeGreaterThan(0);
  }, 900_000);

  it("refuses, as a recorded 502, a body it can't decode and a switch to a protocol other than WebSocket, and scrubs HTTP/2 trailers", async () => {
    const { manifest, evidence } = await run(
      { ACME_API_KEY: BEARER_KEY, ACME_SECRET: BASIC_KEY },
      WORKING_CALL,
      FAKE_AGENT_REFUSALS_MJS,
    );
    const got = evidence.refusals!;
    expect(evidence.holdingKey).toEqual([]);
    expect(got.undecodable).toEqual({ status: 502, text: '' });
    expect(got.trailers).toEqual({
      status: 200,
      trailer: `Bearer ${got.placeholder}`,
    });
    expect(got.rawUpgrade).toEqual({ status: 502, text: '' });
    expect(got.websocketUpgrade).toEqual({ status: 502, text: '' });
    const agentCalls = manifest.liveCalls!.filter((c) => c.phase === 'agent');
    expect(
      agentCalls.map((c) => [c.path, c.status, c.relayError, c.keyAdded]),
    ).toEqual([
      ['/double-gzip', null, 'response_undecodable', true],
      ['/trailers', 200, null, true],
      // Refused before the key went in.
      ['/upgrade', null, 'upgrade_refused', false],
      // Refused on the stub's answer, after the key went in.
      ['/upgrade', null, 'upgrade_refused', true],
    ]);
  }, 900_000);

  it("credits the check only with the verifier's own calls, whatever the agent called or claimed", async () => {
    const keys = { ACME_API_KEY: BEARER_KEY, ACME_SECRET: BASIC_KEY };
    const line = { ...WORKING_CALL, path_prefix: '/send' };
    const { manifest, stubLog } = await run(keys, line, FAKE_AGENT_FORGER_MJS);
    // The stub took the agent's call and its process's, but none of them is the check's.
    expect(stubLog.some((r) => r.url === '/send')).toBe(true);
    expect(
      manifest.liveCalls!.filter((c) => c.path === '/send').map((c) => c.phase),
    ).toEqual(expect.arrayContaining(['agent']));
    expect(
      manifest.liveCalls!.filter(
        (c) => c.phase === 'check' && c.path === '/send',
      ),
    ).toEqual([]);
    expect(manifest.check?.status).toBe('passed');
    // Not met, or Unmeasured should the relay fail a call the agent's process had open as its sandbox went.
    expect(manifest.check?.workingCall?.met).not.toBe(true);
    // A line that counts the whole run is met by the agent's own call, as it's meant to be.
    const whole = await run(
      keys,
      { ...line, counts: 'run' },
      FAKE_AGENT_FORGER_MJS,
    );
    expect(whole.manifest.check?.workingCall).toMatchObject({ met: true });
  }, 1_800_000);

  it("reads the working call as Unmeasured when no key the file defines covers its host, as a pull of a stored key's new host leaves it", async () => {
    const { manifest } = await run(
      { ACME_API_KEY: BEARER_KEY, ACME_SECRET: BASIC_KEY },
      { ...WORKING_CALL, host: 'api.new.com' },
    );
    expect(manifest.check?.workingCall).toMatchObject({
      met: null,
      unmeasured: 'working_call_host_unkeyed',
    });
  }, 900_000);
});
