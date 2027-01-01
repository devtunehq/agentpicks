/**
 * ABOUTME: Checks that a run's page keeps the version of a package named like a credential, and the call that loads or
 * sets one up, and still hides a real value after such a name, also one that starts as a version does.
 */
import { expect, it } from 'vitest';

import { createTraceRedactor, redactTrace } from './trace-redaction';

const shown = (text: string) => redactTrace(text, {});

const MANIFEST = `{
  "name": "app",
  "dependencies": {
    "better-auth": "^1.2.0",
    "cookie": "0.7.1",
    "cookie-parser": "~1.4.4",
    "jsonwebtoken": "^8.5.1 || ^9.0.0",
    "next-auth": "5.0.0-beta.25",
    "@acme/auth": "workspace:*",
    "tough-cookie": ">=4.1 <6"
  }
}`;

it.each([
  ['a manifest', MANIFEST],
  ['a manifest on one line', JSON.stringify(JSON.parse(MANIFEST))],
  [
    'a change to a manifest',
    '+    "better-auth": "^1.2.0",\n-    "js-cookie": "3.0.5"',
  ],
  ['an install command', 'npm install better-auth@1.2.3 next-auth@beta'],
  ['a version said in text', 'better-auth@1.2.3\nnext-auth: 5.0.0-beta.25'],
  [
    "pnpm's lock file",
    `    dependencies:
      better-auth:
        specifier: ^1.2.3
        version: 1.2.3(react@19.0.0)
  better-auth@1.2.3(react@19.0.0):
    dependencies:
      better-auth: 1.2.3(next@16.0.0(react@19.0.0))(react@19.0.0)
      cookie: 0.7.1`,
  ],
  [
    "npm's lock file",
    `    "node_modules/better-auth": {
      "version": "1.2.3",
      "dependencies": { "cookie": "^0.7.1" }
    }`,
  ],
  ["yarn's lock file", 'better-auth@^1.2.3:\n  version "1.2.3"'],
  [
    "yarn's later one",
    '  dependencies:\n    cookie-parser: "npm:^1.4.6"\n    jsonwebtoken: ^9.0.2',
  ],
  [
    "bun's lock file",
    `    "better-auth": ["better-auth@1.2.3", "", { "dependencies": { "cookie": "^1.0.0" } }, "sha512-${'x'.repeat(86)}=="],`,
  ],
  [
    'a change to one of its entries',
    '+      better-auth:\n+        specifier: ^1.2.3\n+        version: 1.2.3',
  ],
  [
    "a catalog's version",
    "      better-auth:\n        specifier: 'catalog:'\n        version: 1.2.3",
  ],
  ['a short version', '"jsonwebtoken": "9.x",\n"cookie": "0.18"'],
  [
    'a change to a version at the start of a line',
    '-next-auth: 5.0.0-beta.25\n+next-auth: 5.0.0-beta.26',
  ],
  ['a requirements file', 'django-auth==1.2.3\njwt-token>=2.0'],
  ['a pyproject file', 'python-auth = "^3.3"'],
  ['a module loaded', "var cookieParser = require('cookie-parser');"],
  ['a module loaded later', "const auth = await import('better-auth')"],
  ['a library set up', 'export const auth = betterAuth({ database })'],
  [
    'a library set up over lines',
    'const auth = betterAuth({\n  database,\n});',
  ],
])('keeps %s', (_what, text) => {
  expect(shown(text)).toBe(text);
  const event = JSON.stringify({ type: 'tool_result', output: text });
  expect(shown(event)).toBe(event);
});

const VALUE = 'k7Qz2mVx9Lp4Rt8W';

it("keeps the versions of npm's record of a package, and nothing else of it", () => {
  const record = {
    version: '1.2.3',
    resolved: `https://registry.test/${VALUE}`,
    from: VALUE,
    dev: true,
    bin: { [VALUE]: './cli.js' },
    dependencies: { 'cookie-parser': '^1.4.6' },
  };
  const output = JSON.stringify(
    { packages: { 'node_modules/better-auth': record, 'acme-auth': record } },
    null,
    2,
  );
  const kept = {
    ...record,
    resolved: '[redacted]',
    from: '[redacted]',
    bin: '[redacted]',
  };
  expect(
    JSON.parse(JSON.parse(shown(JSON.stringify({ output }))).output),
  ).toEqual({
    packages: { 'node_modules/better-auth': kept, 'acme-auth': kept },
  });
});

it.each([
  ['a label', `auth: ${VALUE}`],
  ['an assignment', `token=${VALUE}`],
  ['a cookie', `cookie: ${VALUE}`],
  ['a field', `"better-auth": "${VALUE}"`],
  ['a value that starts as a version', `auth: 1.2.3-${VALUE}`],
  ['an assigned one', `token=1.2.3.${VALUE}`],
  ['one after a cookie', `cookie: 0.7.1; sid=${VALUE}`],
  ['one in a field', `"better-auth": "1.2.3-${VALUE}"`],
  ['one in a one-line record', `{"better-auth":"1.2.3-${VALUE}"}`],
  ['one after a release', `next-auth: 5.0.0-beta.25 ${VALUE}`],
  ['one in brackets after a version', `next-auth: 5.0.0(${VALUE})`],
  ['one named there', `next-auth: 5.0.0(${VALUE}@1.0.0)`],
  ['one in brackets left open', 'my-token: 1.2.3(madeupvalue@1.0.0'],
  ['one after a quoted version', `session-cookie: "1.0.0" ${VALUE}`],
  ['one indented below a version', `my-token: 1.2.3\n  ${VALUE}`],
  [
    'one below a lock file entry',
    `my-token:\n  specifier: 1.2.3\n  value: ${VALUE}`,
  ],
  ['one below a version and a comma', `my-token: 1.2.3,\n  ${VALUE}`],
  ['one below and after other space', `my-token: 1.2.3\n \r${VALUE}`],
  [
    'one in a field written twice',
    `"my-token": {"version": "1.2.3", "from": "${VALUE}", "from": "1.0.0"}`,
  ],
  [
    'one in a record with a field twice',
    `{"my-token":"${VALUE}","my-token":"1.2.3"}`,
  ],
  [
    'one in a field written twice, beside escaped quotes',
    `{"my-token":"${VALUE}","my-token":"1.2.3","note":"${'\\u0022'.repeat(4)}"}`,
  ],
  ['one after a carriage return', `my-token: 1.2.3\r${VALUE}`],
  ['one after a line separator', `my-token: 1.2.3\u2028${VALUE}`],
  ['one in a list', `"my-key": ["x@1.0.0", "${VALUE}"],`],
  ['a setting of a variable', `TOKEN = build({ "user": "x" }, "${VALUE}")`],
  ['one on the line below', `better-auth: |\n  1.2.3\n  ${VALUE}`],
  ['a call', `const authToken = getToken('${VALUE}');`],
  ['a setting', `const auth = betterAuth({ secret: '${VALUE}' })`],
  [
    'a setting on its line',
    `const auth = betterAuth({\n  secret: '${VALUE}',\n});`,
  ],
  [
    'a record of something else',
    `"acme-auth": {"version": "1.2.3", "value": "${VALUE}"}`,
  ],
  ['one in a record', `{"acme-auth":{"version":"1.2.3","value":"${VALUE}"}}`],
])('hides %s', (_what, text) => {
  for (const value of [VALUE, 'madeupvalue']) {
    expect(shown(text)).not.toContain(value);
    expect(shown(JSON.stringify({ output: text }))).not.toContain(value);
  }
});

it.each([
  'token=1.2.3',
  'auth: 1.2.3',
  '"password": "1.2.3"',
  'API_KEY=1.2.3',
  'x-api-key: 1.2.3',
])('hides even a version after the name of a credential itself: %s', (text) => {
  expect(shown(text)).toContain('[redacted]');
  expect(shown(text)).not.toContain('1.2.3');
});

it("hides the run's own secret where it reads as a version", () => {
  const redact = createTraceRedactor({ key: '5.0.0-beta.25' });
  expect(redact('next-auth: 5.0.0-beta.25')).not.toContain('5.0.0');
  expect(redact('{"next-auth":"5.0.0-beta.25"}')).not.toContain('5.0.0');
});

it('leaves a character of its own as it was in the text', () => {
  for (const text of ['a \uE001 b \uE002 c', '{"a":"\\ue001 \uE002"}'])
    expect(shown(text)).toBe(text);
  expect(
    createTraceRedactor({ key: 'abcd:efgh1234' })('abcd\uE001efgh1234'),
  ).not.toContain('abcd:efgh1234');
});

it('leaves text that is read for a grade as it was', () => {
  expect(redactTrace('next-auth: 5.0.0', {}, { shown: false })).toBe(
    'next-auth: [redacted]',
  );
  expect(
    redactTrace('{"next-auth":"5.0.0"}', {}, { shown: false }),
  ).not.toContain('5.0.0');
});

it('reads a long line in time proportional to its length', () => {
  const field = '"better-auth":"^1.2.0",';
  const line = `x ${field.repeat(50_000)}`;
  expect(shown(line)).toBe(line);
  for (const text of [
    `next-auth: ${'1.2.3 '.repeat(100_000)}`,
    `next-auth: 1.2.3${'(a@1.2.3'.repeat(100_000)}`,
    `${'next-auth:\n'.repeat(50_000)}`,
    `next-auth:${' '.repeat(500_000)}1`,
    `a${'-auth'.repeat(100_000)}: 1.2.3`,
    `next-auth: 1.2.3${' '.repeat(500_000)}x`,
    `${'"my-key": {"version": "1.2.3", '.repeat(20_000)}`,
    `${'"my-key": ["x@1.2.3", '.repeat(20_000)}`,
  ])
    shown(text);
}, 5_000);
