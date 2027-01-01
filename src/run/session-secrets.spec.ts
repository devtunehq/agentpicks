/** ABOUTME: Which values a run printed are session values to mask in its files, and which the files need as they are. */
import { expect, it } from 'vitest';

import {
  SESSION_SECRETS_LIMIT,
  maskSessionSecrets,
  sessionSecrets,
} from './session-secrets';

const VALUE = 'k7Qz2mVx9Lp4Rt8Wb3Nc';
const BODY = 'bWFkZS11cC1rZXktYm9keQ';

it.each([
  ['a cookie header', `Cookie: theme=dark; sid=${VALUE}`],
  ['a cookie an answer sets', `< set-cookie: sid=${VALUE}; Path=/; HttpOnly`],
  ['a login header', `authorization: Bearer ${VALUE}`],
  ['a login header in source', `{ 'Authorization': 'Bearer ${VALUE}' }`],
  [
    'a cookie file',
    `#HttpOnly_localhost\tFALSE\t/\tFALSE\t0\tsession\t${VALUE}`,
  ],
  ["curl's option", `curl -b 'sid=${VALUE}' https://app.test`],
  [
    "a browser tool's saved state",
    JSON.stringify({
      name: 'sid',
      value: VALUE,
      domain: 'localhost',
      path: '/',
    }),
  ],
  ['a session id', `"sessionId": "${VALUE}"`],
  ['a cookie curl keeps', `* Added cookie sid="${VALUE}" for domain app.test`],
  ['a cookie set in source', `store("sid=${VALUE}; path=/; secure")`],
])('finds the value of %s', (_what, text) => {
  expect(sessionSecrets([text])).toEqual([VALUE]);
  const record = JSON.stringify({ type: 'result', output: `ok\n${text}\nend` });
  expect(sessionSecrets([`${record}\n${record}`])).toEqual([VALUE]);
});

it('finds a cookie as it is encoded and as it reads', () => {
  expect(sessionSecrets([`Cookie: sid=s%3A${VALUE}.q%2F8`]).sort()).toEqual([
    `s%3A${VALUE}.q%2F8`,
    `s:${VALUE}.q/8`,
  ]);
});

it('finds the body of a private key that is cut short', () => {
  const key = `-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n${BODY}\n${BODY}A`;
  expect(sessionSecrets([key])).toEqual([BODY, `${BODY}A`]);
});

it.each([
  ['as its lines', '\n'],
  ['in a string, its breaks written as escapes', '\\n'],
])('finds a key that is cut short %s', (_what, end) => {
  const line = `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQ${BODY}`;
  const key = ['-----BEGIN PRIVATE KEY-----', line, BODY].join(end);
  expect(sessionSecrets([JSON.stringify({ output: key })])).toEqual([
    line,
    BODY,
  ]);
});

it.each([
  [
    'names in code after a key label',
    `if (!pem.startsWith('-----BEGIN PRIVATE KEY-----')) throw error;\n  createMadeUpServerClient\n;`,
  ],
  [
    'a name on the line below one',
    '-----BEGIN PRIVATE KEY-----\n  createMadeUpServerClient\n',
  ],
  [
    'a name after code on the line of a key label',
    `startsWith('-----BEGIN PRIVATE KEY-----') &&\n  ${VALUE}AbC\n`,
  ],
  [
    "a name after the lines of a key label's block",
    `-----BEGIN PRIVATE KEY-----\n} else {\n  ${VALUE}AbC\n`,
  ],
  ["the model proxy's token", `Authorization: Bearer apm1.${VALUE}.${VALUE}xY`],
  [
    'a digest in a login header',
    `Authorization: sha256:${'3f2a9c81b7d49e8d'.repeat(4)}`,
  ],
  ['a digest after a cookie', `cookie: nginx@sha256:${'3f2a9c81'.repeat(8)}`],
  [
    'a short or wordy cookie',
    'Cookie: theme=dark; locale=en; view=project-settings',
  ],
  ['a variable', 'Authorization: Bearer ${process.env.ACME_TOKEN_VALUE}'],
  ['a stand-in', 'Authorization: Bearer sk_test_4eC39HqLyjWDarjtT1zdp7dc'],
  [
    "the agent's own session",
    `{"type":"init","session_id":"${VALUE}"}\n{"text":"sessionId: ${VALUE}"}`,
  ],
  [
    'a package',
    `+    "next": "16.0.3", "integrity": "sha512-${VALUE}${VALUE}=="`,
  ],
  ['a commit', `index 3f2a9c81b7d4..9e8d7c6b5a43 100644`],
])('leaves %s', (_what, text) => {
  expect(sessionSecrets([text])).toEqual([]);
});

it('leaves a value the caller has to find again', () => {
  expect(sessionSecrets([`Authorization: Bearer ${VALUE}`], [VALUE])).toEqual(
    [],
  );
});

it('masks a value in every file of the run, where its name is not beside it too', () => {
  const transcript = JSON.stringify({
    output: `< set-cookie: sid=${VALUE}%3D; Path=/`,
    nested: JSON.stringify({ note: `the value is ${VALUE}=` }),
  });
  const { artifacts, found } = maskSessionSecrets({
    'transcript.jsonl': transcript,
    'diff.patch': `+const seen = '${VALUE}=';`,
    'package-json.txt': '{"dependencies":{"next":"16.0.3"}}',
  });
  expect(found).toBe(2);
  expect(JSON.stringify(artifacts)).not.toContain(VALUE);
  expect(Object.keys(JSON.parse(artifacts['transcript.jsonl']))).toEqual([
    'output',
    'nested',
  ]);
  expect(artifacts['diff.patch']).toBe("+const seen = '[redacted]';");
  expect(artifacts['package-json.txt']).toBe(
    '{"dependencies":{"next":"16.0.3"}}',
  );
});

it('masks a longer value before the one it starts with', () => {
  const { artifacts } = maskSessionSecrets({
    'transcript.jsonl': JSON.stringify({
      output: `Cookie: a=${VALUE}; b=${VALUE}.q8Zt`,
    }),
    'diff.patch': `+a('${VALUE}.q8Zt')`,
  });
  expect(artifacts['diff.patch']).toBe("+a('[redacted]')");
});

it('keeps the quotes around a value that a cookie holds with them, encoded', () => {
  const { artifacts } = maskSessionSecrets({
    'transcript.jsonl': JSON.stringify({
      output: `Cookie: sid=%22${VALUE}%22; b=%01${VALUE}Zt7%0A`,
    }),
    'notes.json': JSON.stringify({ token: VALUE, text: `"${VALUE}Zt7"` }),
  });
  expect(JSON.parse(artifacts['notes.json'])).toEqual({
    token: '[redacted]',
    text: '"[redacted]"',
  });
});

it('leaves an escape before what only ends as a value does', () => {
  const value = `n${VALUE}`;
  const output = `Cookie: sid=${value}\n${VALUE} and ${value}`;
  const { artifacts } = maskSessionSecrets({
    'transcript.jsonl': JSON.stringify({ output }),
  });
  expect(JSON.parse(artifacts['transcript.jsonl'])).toEqual({
    output: `Cookie: sid=[redacted]\n${VALUE} and [redacted]`,
  });
  // A backslash before a value is no escape where it is one itself, nor in a file that isn't JSON.
  const path = maskSessionSecrets({
    'transcript.jsonl': JSON.stringify({
      output: `Cookie: sid=${value}; C:\\${value}`,
    }),
    'agent.err': `Cookie: sid=${value}\nC:\\${value}`,
  }).artifacts;
  expect(JSON.stringify(path)).not.toContain(VALUE);
});

it('keeps the files as they are past the limit, in little time', () => {
  const cookies = Array.from(
    { length: 5000 },
    (_, i) => `set-cookie: sid=${VALUE}${i}; Path=/; HttpOnly`,
  ).join('\n');
  const artifacts = { 'transcript.jsonl': JSON.stringify({ output: cookies }) };
  const started = performance.now();
  const masked = maskSessionSecrets(artifacts);
  expect(performance.now() - started).toBeLessThan(10_000);
  expect(masked.found).toBe(5000);
  expect(masked.found).toBeGreaterThan(SESSION_SECRETS_LIMIT);
  expect(masked.artifacts).toBe(artifacts);
});
