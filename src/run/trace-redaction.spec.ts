/**
 * ABOUTME: Checks real pinned provider signatures independently of supplied-secret and structural rules, and that a
 * transcript at the size the hosted worker reads is masked in bounded time.
 */
import { createCipheriv } from 'node:crypto';

import { expect, it } from 'vitest';

import { createTraceRedactor, redactTrace } from './trace-redaction';

it.each([
  ['github', 'ghp_' + 'a'.repeat(36)],
  ['anthropic', 'sk-ant-api03-' + 'a'.repeat(93) + 'AA'],
  ['openai', 'sk-' + 'a'.repeat(20) + 'T3BlbkFJ' + 'b'.repeat(20)],
  ['aws', 'AKIA' + 'A'.repeat(16)],
  ['stripe', 'sk_live_' + 'a'.repeat(24)],
  ['slack', 'xoxb-' + '123456789012-'.repeat(2) + 'abcdefghijklmnopqrstuvwx'],
])(
  'uses the pinned %s signature without a name or supplied secret',
  (_name, value) => {
    expect(redactTrace('before ' + value + ' after', {})).toBe(
      'before [redacted] after',
    );
  },
);

it('masks an Atlassian token with no field name before it, in a trace and in an artifact', () => {
  const text = `before ATATT3${'xY-_9='.repeat(31)} after`;
  expect(redactTrace(text, {})).toBe('before [redacted] after');
  expect(createTraceRedactor({}, { names: false })(text)).toBe(
    'before [redacted] after',
  );
});

it('masks a web token inside a URL path', () => {
  const token = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJl';
  expect(redactTrace(`curl https://a.test/r/${token}/guide`, {})).toBe(
    'curl https://a.test/r/[redacted]/guide',
  );
});

it(
  'masks a 16 MiB transcript line around one unbroken base64 string in under 30 seconds',
  { timeout: 300_000 },
  () => {
    // The same bytes every run, as varied as a file an agent printed; `eyJ` is how encoded JSON starts.
    const noise = createCipheriv(
      'aes-128-ctr',
      Buffer.alloc(16),
      Buffer.alloc(16),
    )
      .update(Buffer.alloc(12 * 1024 * 1024))
      .toString('base64');
    // A key cut short masks to the line's end, so the line is masked again string by string.
    const line = (key: string, blob: string) =>
      `{"key":"${key}","blob":"${blob}"}`;
    const key = '-----BEGIN PRIVATE KEY-----';
    const blob = `eyJ${noise}`.slice(
      0,
      16 * 1024 * 1024 - line(key, '').length,
    );
    const redact = createTraceRedactor(
      { ANTHROPIC_API_KEY: 'sk-ant-synthetic-key-0000' },
      { names: false },
    );
    const started = performance.now();
    const masked = redact(line(key, blob));
    const ms = performance.now() - started;
    // Compared as a boolean, so a failure doesn't print 16 MiB.
    expect(masked === line('[redacted]', blob)).toBe(true);
    expect(ms).toBeLessThan(30_000);
  },
);

it(
  'reads 16 MiB that repeats the start of a web token or a URL scheme in under 30 seconds',
  { timeout: 300_000 },
  () => {
    const text = 'eyJ-'.repeat(4 * 1024 * 1024);
    const started = performance.now();
    expect(redactTrace(text, {}) === text).toBe(true);
    expect(performance.now() - started).toBeLessThan(30_000);
  },
);

it(
  'masks 100,000 provider keys in under 30 seconds',
  { timeout: 300_000 },
  () => {
    const text = `ghp_${'a'.repeat(36)}\n`.repeat(100_000);
    const started = performance.now();
    const masked = createTraceRedactor({}, { names: false })(text);
    expect(performance.now() - started).toBeLessThan(30_000);
    expect(masked === '[redacted]\n'.repeat(100_000)).toBe(true);
  },
);

it('masks a provider key beside deeply nested JSON', () => {
  const line = (key: string) =>
    `{"key":"${key}","nested":${'['.repeat(10_000)}${']'.repeat(10_000)}}`;
  expect(
    createTraceRedactor({}, { names: false })(line('ghp_' + 'a'.repeat(36))),
  ).toBe(line('[redacted]'));
});

const BODY = 'bWFkZS11cC1rZXktYm9keQ';
const key = (kind: string, headers = '') =>
  `-----BEGIN ${kind}-----\n${headers}${BODY}\n${BODY}\n-----END ${kind}-----`;

it.each([
  ['on the line of its name', `private_key: ${key('PRIVATE KEY')}`],
  ['on the lines below its name', `private_key:\n${key('EC PRIVATE KEY')}`],
  ['with its first line indented', `key:\n ${key('OPENSSH PRIVATE KEY')}`],
  [
    'after a time on each line',
    `key: ${key('PRIVATE KEY')}`.replace(/^/gm, '[12:00:01] '),
  ],
  ['on the line of a quoted name', `"private_key": ${key('PRIVATE KEY')}`],
  ['on the lines below a quoted name', `"key":\n${key('PRIVATE KEY')}`],
  ['after an indented name', `tls:\n  key: ${key('RSA PRIVATE KEY')}`],
  [
    'with headers and a blank line',
    `key: ${key('RSA PRIVATE KEY', 'Proc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,AB12\n\n')}`,
  ],
  ['of PGP', `secret: ${key('PGP PRIVATE KEY BLOCK', '\n')}`],
  ['of PGP with no name', key('PGP PRIVATE KEY BLOCK', '\n')],
])('hides a whole private key %s, and nothing after it', (_where, block) => {
  for (const text of [block, block.replaceAll('\n', '\r\n')]) {
    const printed = `${text}\nafter it`;
    const lines = redactTrace(printed, {}).split('\n');
    expect(lines).toHaveLength(printed.split('\n').length);
    expect(lines.at(-1)).toBe('after it');
    expect(lines.join()).not.toMatch(/bWFk|PRIVATE|AB12/);
    const event = redactTrace(JSON.stringify({ text: printed }), {});
    expect(event).toMatch(/after it"}$/);
    expect(event).not.toMatch(/bWFk|PRIVATE|AB12/);
  }
});

it('hides a private key cut short up to the next paragraph or transcript record', () => {
  const record = JSON.stringify({ type: 'x', text: 'kept' });
  const start = '-----BEGIN PRIVATE KEY-----';
  expect(redactTrace(`key: ${start}\n${BODY}\n${record}`, {})).toBe(
    `key: [redacted]\n[redacted]\n${record}`,
  );
  expect(redactTrace(`key: ${start}\n\n${BODY}\n\nafter it`, {})).toBe(
    'key: [redacted]\n\n[redacted]\n\nafter it',
  );
  expect(redactTrace(`key: ${start}\n${record}`, {})).toBe(
    `key: [redacted]\n${record}`,
  );
});
