/**
 * ABOUTME: Holds the shared test-key rules (spec 53, `test-keys.ts` and `test-key-swap.ts`) to what a relay and a setup depend on: the names and hosts a key
 * may use, the placeholder's shape, the swap in each header form (Basic with the key as the password included), the
 * scrub of a key in each encoding an API can echo it in, and the working call's grading. The relay's Python copy of the
 * swap and scrub runs the same cases under the host's python3.
 */
import { execFileSync, spawnSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { RELAY_KEYS_PY } from '../assets/relay-addon';
import { bundleLiveCalls } from '../cli/self-run';
import { newerFieldsNote, setupFileSchema } from '../setup/schema';
import {
  type CheckPhaseRead,
  successCheckOutcome,
  withRelayRefusals,
} from './success-check';
import {
  scrubTestKeys,
  swapTestKey,
  testKeyPlaceholder,
} from './test-key-swap';
import {
  workingCall,
  workingCallMet,
  workingCallPhases,
  gradeWorkingCall,
  type LiveCall,
  meetsWorkingCall,
  RESERVED_TEST_KEY_NAMES,
  RESERVED_TEST_KEY_PREFIXES,
  testKeyHostProblem,
  testKeyNameProblem,
} from './test-keys';

const KEY = 'sk_test_51HxYzAbCdEfGhIjKlMnOpQr';
const PLACEHOLDER = testKeyPlaceholder(KEY);
/** A key whose kept prefix holds `$&` and `$$`, which a string replacement would read as patterns. */
const DOLLAR_KEY = 'a$&b$$c_zYxWvUtSrQpOnMlKjIhG';
const DOLLAR_PLACEHOLDER = testKeyPlaceholder(DOLLAR_KEY);
/** A key an API can echo percent-encoded, in either case of hex. */
const ODD_KEY = 'fake/with+chars=';
const ODD_PLACEHOLDER = testKeyPlaceholder(ODD_KEY);
/** A key with a quote, a backslash and a slash, which a JSON encoder escapes, and its placeholder of the same length. */
const JSON_KEY = 'sk_test_q"w\\e/r&t+y=u12';
const JSON_PLACEHOLDER = 'sk_test_Pl4ceh0lderXyZ1';

const call = (over: Partial<LiveCall>): LiveCall => ({
  phase: 'agent',
  method: 'POST',
  host: 'api.acme.com',
  path: '/emails',
  status: 201,
  relayError: null,
  keyAdded: true,
  at: '2026-12-10T12:00:00.000Z',
  ...over,
});

const base64 = (text: string) => Buffer.from(text).toString('base64');
const base64url = (text: string) => Buffer.from(text).toString('base64url');

describe('test key names and hosts', () => {
  it("refuses every reserved name and prefix DevTune's key-name rule refuses, and takes the rest", () => {
    for (const name of [
      ...RESERVED_TEST_KEY_NAMES,
      ...RESERVED_TEST_KEY_PREFIXES.map((prefix) => `${prefix}KEY`),
    ])
      expect(testKeyNameProblem(name), name).toMatch(/runner or the agent/);
    for (const name of ['ACME_API_KEY', 'STRIPE_SECRET_KEY', 'WATCHER'])
      expect(testKeyNameProblem(name), name).toBeNull();
    expect(testKeyNameProblem(`A${'B'.repeat(63)}`)).toBeNull();
    for (const name of ['acme_key', '_ACME', `A${'B'.repeat(64)}`])
      expect(testKeyNameProblem(name), name).toMatch(/capitals/);
  });

  it('takes a public DNS name and refuses IP literals, localhost and internal names', () => {
    expect(testKeyHostProblem('api.acme.com')).toBeNull();
    for (const host of [
      '10.0.0.5',
      'localhost',
      'api.acme.internal',
      'printer.local',
      'https://api.acme.com',
      'api.acme.com:8443',
    ])
      expect(testKeyHostProblem(host), host).not.toBeNull();
  });

  it("refuses DevTune's own hosts and deployments, and takes a customer's API on Vercel", () => {
    for (const host of [
      'devtune.ai',
      'api.devtune.ai',
      'agentpicks.com',
      'www.agentpicks.com',
      'devtuneai.vercel.app',
      'devtuneai-a1b2c3d4e-plgeek.vercel.app',
      'devtuneai-git-feat-spec53-plgeek.vercel.app',
    ])
      expect(testKeyHostProblem(host), host).toMatch(/DevTune's own host/);
    for (const host of [
      'acme-api.vercel.app',
      'notdevtune.ai',
      'devtuneai-clone.vercel.app',
    ])
      expect(testKeyHostProblem(host), host).toBeNull();
  });

  it('refuses a job whose key names a reserved variable, and takes a working call host no key covers, which grades Unmeasured', () => {
    const file = (check: object) =>
      setupFileSchema.safeParse({
        job: 'Send email',
        requests: { add: 'Add email sending to this app' },
        check,
      });
    expect(
      file({
        keys: [{ name: 'ACME_API_KEY', hosts: ['api.acme.com'] }],
        working_call: { label: 'An email sends', host: 'api.acme.com' },
      }).success,
    ).toBe(true);
    expect(
      file({ keys: [{ name: 'OPENAI_API_KEY', hosts: ['api.acme.com'] }] })
        .success,
    ).toBe(false);
    expect(
      file({
        keys: [{ name: 'ACME_API_KEY', hosts: ['api.acme.com'] }],
        working_call: { label: 'An email sends', host: 'api.other.com' },
      }).success,
    ).toBe(true);
  });

  it('names 0.15.0 as the version a job with keys needs', () => {
    const parsed = setupFileSchema.parse({
      job: 'Send email',
      requests: { add: 'Add email sending to this app' },
      check: { keys: [{ name: 'ACME_API_KEY', hosts: ['api.acme.com'] }] },
    });
    expect(newerFieldsNote(parsed, '0.15.0')).toBe(
      'needs agentpicks 0.15.0 or later to run',
    );
  });

  it('names 0.16.0 for a working call, and 0.15.0 for one written as 0.15.0 wrote it, finish_line', () => {
    const keys = [{ name: 'ACME_API_KEY', hosts: ['api.acme.com'] }];
    const line = { label: 'An email sends', host: 'api.acme.com' };
    for (const [check, needs] of [
      [{ keys, working_call: line }, '0.16.0'],
      [{ keys, finish_line: line }, '0.15.0'],
    ] as const) {
      const written = {
        job: 'Send email',
        requests: { add: 'Add email sending to this app' },
        check,
      };
      expect(
        newerFieldsNote(setupFileSchema.parse(written), '0.15.0', written),
      ).toBe(`needs agentpicks ${needs} or later to run`);
    }
  });
});

describe('the placeholder', () => {
  it("keeps the key's prefix to its last _ or - in its first 12 characters, at the key's length", () => {
    expect(PLACEHOLDER).toMatch(/^sk_test_[A-Za-z0-9]{24}$/);
    expect(PLACEHOLDER).not.toBe(KEY);
    expect(testKeyPlaceholder('re_123456789abcdefgh')).toMatch(
      /^re_[A-Za-z0-9]{17}$/,
    );
    expect(testKeyPlaceholder('abcdefghijklmnop')).toHaveLength(16);
    expect(testKeyPlaceholder(null)).toMatch(/^[A-Za-z0-9]{32}$/);
  });

  it('keeps no prefix that would leave fewer than 8 random characters', () => {
    expect(testKeyPlaceholder('key_abc').startsWith('key_')).toBe(false);
  });
});

type Form = 'bearer' | 'basic' | 'bare';

/** Each swap case: the key and its placeholder, the key's form, the header value, and the value the relay sends. */
const SWAPS: [string, string, Form, string, string][] = [
  [KEY, PLACEHOLDER, 'bearer', `Bearer ${PLACEHOLDER}`, `Bearer ${KEY}`],
  [KEY, PLACEHOLDER, 'bearer', `bearer  ${PLACEHOLDER}`, `bearer  ${KEY}`],
  [KEY, PLACEHOLDER, 'bare', PLACEHOLDER, KEY],
  [
    KEY,
    PLACEHOLDER,
    'basic',
    `Basic ${base64(`${PLACEHOLDER}:`)}`,
    `Basic ${base64(`${KEY}:`)}`,
  ],
  [
    KEY,
    PLACEHOLDER,
    'basic',
    `Basic ${base64(`acct_123:${PLACEHOLDER}`)}`,
    `Basic ${base64(`acct_123:${KEY}`)}`,
  ],
  [
    KEY,
    PLACEHOLDER,
    'bearer',
    'Bearer something-else',
    'Bearer something-else',
  ],
  [KEY, PLACEHOLDER, 'bare', `Bearer ${PLACEHOLDER}`, `Bearer ${PLACEHOLDER}`],
  [KEY, PLACEHOLDER, 'basic', `Bearer ${PLACEHOLDER}`, `Bearer ${PLACEHOLDER}`],
  [DOLLAR_KEY, DOLLAR_PLACEHOLDER, 'bare', DOLLAR_PLACEHOLDER, DOLLAR_KEY],
  [
    DOLLAR_KEY,
    DOLLAR_PLACEHOLDER,
    'basic',
    `Basic ${base64(`u:${DOLLAR_PLACEHOLDER}`)}`,
    `Basic ${base64(`u:${DOLLAR_KEY}`)}`,
  ],
];

/** Each scrub case: the key and its placeholder, what the API sent back, and what reaches the agent. */
const SCRUBS: [string, string, string, string][] = [
  [KEY, PLACEHOLDER, `{"key":"${KEY}"}`, `{"key":"${PLACEHOLDER}"}`],
  [
    KEY,
    PLACEHOLDER,
    `{"auth":"Basic ${base64(`acct:${KEY}`)}"}`,
    `{"auth":"Basic ${base64(`acct:${PLACEHOLDER}`)}"}`,
  ],
  [
    KEY,
    PLACEHOLDER,
    `token=${base64url(`x${KEY}yz`)}`,
    `token=${base64url(`x${PLACEHOLDER}yz`)}`,
  ],
  [
    KEY,
    PLACEHOLDER,
    `blob ${base64(`${KEY}`).replace(/=+$/, '')} end`,
    `blob ${base64(`${PLACEHOLDER}`).replace(/=+$/, '')} end`,
  ],
  // An encoded key that starts mid-run, after other base64 characters.
  [
    KEY,
    PLACEHOLDER,
    `aaa${base64(`q${KEY}`)}`,
    `aaa${base64(`q${PLACEHOLDER}`)}`,
  ],
  [KEY, PLACEHOLDER, 'nothing here', 'nothing here'],
  // Percent escapes in upper, lower and mixed case, and one encoder's escape of a character another leaves alone.
  [
    ODD_KEY,
    ODD_PLACEHOLDER,
    'a=fake%2Fwith%2Bchars%3D&b=fake%2fwith%2bchars%3d&c=fake%2Fwith%2bchars%3D&d=fake/with%2Bchars%3d',
    `a=${ODD_PLACEHOLDER}&b=${ODD_PLACEHOLDER}&c=${ODD_PLACEHOLDER}&d=${ODD_PLACEHOLDER}`,
  ],
  // A `$&` or `$$` in the key's prefix is written as it is, never as a pattern that puts the key back.
  [
    DOLLAR_KEY,
    DOLLAR_PLACEHOLDER,
    `x ${DOLLAR_KEY} y`,
    `x ${DOLLAR_PLACEHOLDER} y`,
  ],
  [
    DOLLAR_KEY,
    DOLLAR_PLACEHOLDER,
    `Basic ${base64(`u:${DOLLAR_KEY}`)}`,
    `Basic ${base64(`u:${DOLLAR_PLACEHOLDER}`)}`,
  ],
  // An API that JSON-serializes the key or the header it was sent: quote and backslash escaped, a slash escaped as
  // some encoders do, characters escaped as \uXXXX as others do, and Basic credentials whose base64 holds an escaped
  // slash.
  [
    JSON_KEY,
    JSON_PLACEHOLDER,
    JSON.stringify({ key: JSON_KEY, authorization: `Bearer ${JSON_KEY}` }),
    JSON.stringify({
      key: JSON_PLACEHOLDER,
      authorization: `Bearer ${JSON_PLACEHOLDER}`,
    }),
  ],
  [
    JSON_KEY,
    JSON_PLACEHOLDER,
    JSON.stringify({ key: JSON_KEY }).replaceAll('/', '\\/'),
    JSON.stringify({ key: JSON_PLACEHOLDER }),
  ],
  [
    JSON_KEY,
    JSON_PLACEHOLDER,
    JSON.stringify({ key: JSON_KEY })
      .replace('&', '\\u0026')
      .replace('+', '\\u002B'),
    JSON.stringify({ key: JSON_PLACEHOLDER }),
  ],
  [
    JSON_KEY,
    JSON_PLACEHOLDER,
    JSON.stringify({
      authorization: `Basic ${base64(`u??:${JSON_KEY}`)}`,
    }).replaceAll('/', '\\/'),
    JSON.stringify({
      authorization: `Basic ${base64(`u??:${JSON_PLACEHOLDER}`)}`,
    }).replaceAll('/', '\\/'),
  ],
];

describe('the swap and the scrub', () => {
  it('swaps only an exact placeholder, in the form the key names', () => {
    expect(DOLLAR_PLACEHOLDER.startsWith('a$&b$$c_')).toBe(true);
    for (const [key, placeholder, form, value, sent] of SWAPS)
      expect(
        swapTestKey(value, { form, placeholder, key }).value,
        `${form} ${value}`,
      ).toBe(sent);
  });

  it('replaces the key as it is, percent-encoded in any case and inside base64 with its placeholder', () => {
    for (const [key, placeholder, sent, seen] of SCRUBS)
      expect(scrubTestKeys(sent, [{ key, placeholder }]), sent).toBe(seen);
  });

  const python = spawnSync('python3', ['--version']).status === 0;
  it.skipIf(!python)(
    "matches the relay's Python swap and scrub on every case",
    () => {
      const program = `${RELAY_KEYS_PY}
import json, sys
cases = json.load(sys.stdin)
swaps = [swap(value, {"placeholder": placeholder, "value": key, "form": form})[0] for key, placeholder, form, value, _ in cases["swaps"]]
scrubs = [scrub_with(sent.encode(), [(key, placeholder)]).decode() for key, placeholder, sent, _ in cases["scrubs"]]
print(json.dumps({"swaps": swaps, "scrubs": scrubs}))
`;
      const out = JSON.parse(
        execFileSync('python3', ['-I', '-c', program], {
          input: JSON.stringify({ swaps: SWAPS, scrubs: SCRUBS }),
          encoding: 'utf8',
        }),
      );
      expect(out.swaps).toEqual(SWAPS.map(([, , , , sent]) => sent));
      expect(out.scrubs).toEqual(SCRUBS.map(([, , , seen]) => seen));
    },
  );
});

describe('the working call', () => {
  const line = workingCall({
    label: 'An email sends',
    host: 'api.acme.com',
    method: 'POST',
    path_prefix: '/emails',
  });

  it('is met by a call in a phase it counts that matches every field', () => {
    expect(workingCallMet([call({})], line, ['agent', 'check'])).toBe(true);
    expect(workingCallMet([call({})], line, workingCallPhases('check'))).toBe(
      false,
    );
    expect(workingCallMet([call({ status: 401 })], line, ['agent'])).toBe(
      false,
    );
    expect(workingCallMet([call({ method: 'GET' })], line, ['agent'])).toBe(
      false,
    );
    expect(workingCallMet([call({ path: '/domains' })], line, ['agent'])).toBe(
      false,
    );
    expect(
      workingCallMet([call({ status: 202 })], { ...line, status: 201 }, [
        'agent',
      ]),
    ).toBe(false);
  });

  it('is never met by a call the relay added no key to, however well it matches', () => {
    const keyless = call({ keyAdded: false });
    expect(meetsWorkingCall(keyless, line)).toBe(false);
    expect(workingCallMet([keyless], line, ['agent', 'check'])).toBe(false);
  });

  it('grades Unmeasured, with why, when a key was not set, no key covers its host, the relay failed, or a counted check did not run', () => {
    const grade = (
      calls: LiveCall[],
      over: {
        counts?: 'run' | 'check';
        unsetKeys?: string[];
        keyHosts?: string[];
        checkRan?: boolean;
      } = {},
    ) =>
      gradeWorkingCall({
        calls,
        line: { ...line, counts: over.counts ?? 'run' },
        unsetKeys: over.unsetKeys ?? [],
        ...(over.keyHosts ? { keyHosts: over.keyHosts } : {}),
        checkRan: over.checkRan ?? true,
      });
    expect(grade([call({})])).toEqual({ met: true, unmeasured: null });
    expect(grade([call({})], { unsetKeys: ['ACME_API_KEY'] })).toEqual({
      met: null,
      unmeasured: 'key_not_set',
    });
    expect(grade([], { keyHosts: ['api.old.com'] })).toEqual({
      met: null,
      unmeasured: 'working_call_host_unkeyed',
    });
    expect(grade([call({})], { keyHosts: ['api.acme.com'] })).toEqual({
      met: true,
      unmeasured: null,
    });
    expect(grade([call({ status: null, relayError: 'dns_failed' })])).toEqual({
      met: null,
      unmeasured: 'relay_failed',
    });
    expect(grade([call({})], { counts: 'check', checkRan: false })).toEqual({
      met: null,
      unmeasured: 'check_not_run',
    });
    expect(grade([call({ status: 500 })], { checkRan: false })).toEqual({
      met: null,
      unmeasured: 'check_not_run',
    });
    // The agent's own call meets a working call that counts the run, whether or not the check ran.
    expect(grade([call({})], { checkRan: false })).toEqual({
      met: true,
      unmeasured: null,
    });
    expect(grade([call({ status: 500 })])).toEqual({
      met: false,
      unmeasured: null,
    });
  });

  it('reads null when nothing matched and the relay failed, never false', () => {
    const failed = call({ status: null, relayError: 'upstream_failed' });
    expect(workingCallMet([failed], line, ['agent'])).toBeNull();
    expect(workingCallMet([failed, call({})], line, ['agent'])).toBe(true);
    expect(workingCallMet([], line, ['agent'])).toBe(false);
  });

  it('keeps a later matching call and relay failure past the bundle cap, so it grades the same', () => {
    const many = Array.from({ length: 600 }, () => call({ status: 500 }));
    const late = [
      ...many,
      call({ status: null, relayError: 'timeout' }),
      call({}),
    ];
    const kept = bundleLiveCalls(late, line);
    expect(kept).toHaveLength(502);
    expect(workingCallMet(kept, line, ['agent'])).toBe(
      workingCallMet(late, line, ['agent']),
    );
    expect(
      workingCallMet(bundleLiveCalls(late.slice(0, 601), line), line, [
        'agent',
      ]),
    ).toBeNull();
  });
});

describe('the check after a keyed run', () => {
  const passed: CheckPhaseRead = {
    result: {
      status: 'passed',
      custom: { status: 'passed', exitCode: 0, durationMs: 10, outputStart: 0 },
      customRefused: [],
    },
    outputTail: '',
    missingNames: [],
  };
  // The command failed on a call that went around the check's own proxy, which saw no refusal.
  const failed: CheckPhaseRead = {
    result: {
      status: 'passed',
      custom: { status: 'failed', exitCode: 1, durationMs: 10, outputStart: 0 },
      customRefused: [],
    },
    outputTail: '',
    missingNames: [],
    customFailingStep: { missingNames: [], incomplete: false },
  };
  const outcome = (after: CheckPhaseRead | null, brandDomains: string[]) =>
    successCheckOutcome({
      configured: true,
      ran: { default: false, custom: true },
      baseline: passed,
      after,
      change: { patch: '', whole: true },
      brandDomains,
    }).status;
  const refusal = call({ phase: 'check', status: 401 });

  it("reads needs_key when the relay saw a key's host refuse the check, though the host isn't your tool's", () => {
    expect(
      outcome(withRelayRefusals(failed, [refusal]), ['api.acme.com']),
    ).toBe('needs_key');
    expect(outcome(failed, ['api.acme.com'])).toBe('failed');
    expect(outcome(withRelayRefusals(failed, [refusal]), ['acme.io'])).toBe(
      'failed',
    );
  });

  it("takes only the check's refusals, each once", () => {
    const merged = withRelayRefusals(failed, [
      refusal,
      refusal,
      call({ phase: 'agent', status: 403 }),
    ]);
    expect(merged?.result.customRefused).toEqual([
      { host: 'api.acme.com', status: 401 },
    ]);
  });

  it('gives each refusal to the part running when the relay recorded it, so default steps that failed on one read needs_key', () => {
    const startedAt = Date.parse('2026-12-10T12:00:05.000Z');
    // The default build failed on a key host's 401 its own proxy never saw; the command, which ran next, passed.
    const defaultFailed: CheckPhaseRead = {
      result: {
        status: 'failed',
        exitCode: 1,
        failedStep: 'build',
        failedOutputStart: 0,
        refused: [],
        custom: {
          status: 'passed',
          exitCode: 0,
          durationMs: 10,
          outputStart: 0,
        },
        customRefused: [],
        customStartedAt: startedAt,
      },
      outputTail: '',
      missingNames: [],
      failingStep: { missingNames: [], incomplete: false },
    };
    const before = call({
      phase: 'check',
      status: 401,
      at: '2026-12-10T12:00:01.000Z',
    });
    const after = call({
      phase: 'check',
      status: 403,
      host: 'eu.acme.com',
      at: '2026-12-10T12:00:09.000Z',
    });
    const merged = withRelayRefusals(defaultFailed, [before, after]);
    expect(merged?.result.refused).toEqual([
      { host: 'api.acme.com', status: 401 },
    ]);
    expect(merged?.result.customRefused).toEqual([
      { host: 'eu.acme.com', status: 403 },
    ]);
    expect(
      successCheckOutcome({
        configured: true,
        ran: { default: true, custom: true },
        baseline: passed,
        after: merged,
        change: { patch: '', whole: true },
        brandDomains: ['api.acme.com'],
      }).status,
    ).toBe('needs_key');
  });
});
