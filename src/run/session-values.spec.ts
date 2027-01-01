/** ABOUTME: Checks that a run's text keeps the name of a session and loses its value, however the agent printed it. */
import { expect, it } from 'vitest';

import { createTraceRedactor, redactTrace } from './trace-redaction';

const V = 'mB3xQ9dK2vT7rLpZ8sWn4cYh6uJf1aGe';
const MARK = '[redacted]';

it.each([
  [
    'a cookie file curl wrote',
    `#HttpOnly_localhost\tFALSE\t/\tFALSE\t1798791021\tid\t${V}\n`,
  ],
  [
    'a cookie file with spaces for tabs',
    `localhost   FALSE   /   FALSE   0   id   ${V}`,
  ],
  [
    'a cookie file in a JSON log',
    JSON.stringify({ log: `localhost\tTRUE\t/\tFALSE\t0\tid\t${V}\n` }),
  ],
  [
    'a cookie file a program printed as a string',
    `stdout: ['localhost\\tTRUE\\t/app\\tFALSE\\t0\\tid\\t${V}\\n']`,
  ],
  [
    'a cookie file with its tabs shown',
    `localhost^IFALSE^I/^IFALSE^I0^Iid^I${V}$`,
  ],
  ['curl -b', `curl -sb 'id=${V}; theme=${V}' http://localhost:3000/me | jq .`],
  [
    'curl -b without quotes',
    `Run \`curl -b id=${V} http://localhost:3000/me\`. I picked Acme Auth.`,
  ],
  [
    'curl -b on a line of its own, after an address with a query',
    `curl -s "http://localhost:3000/me?a=1&b=2" \\\n  -b "id=${V}"`,
  ],
  [
    'a curl command as a list of arguments',
    JSON.stringify(['curl', '-sb', `id=${V}`, 'http://localhost:3000/me']),
  ],
  [
    'a curl command in a program',
    `subprocess.run(["curl", "-b", "id=${V}", "http://localhost:3000"])`,
  ],
  [
    'what curl -v says of a cookie',
    `* Added cookie id="${V}" for domain localhost, path /, expire 0`,
  ],
  ['a cookie with one attribute', `received id=${V}; Path=/`],
  ['a quoted cookie', `received id="${V}"; Max-Age=60`],
  [
    "a browser tool's saved storage",
    JSON.stringify({ localStorage: [{ name: 'session', value: V }] }),
  ],
  [
    'a list of cookies from source',
    `[ { name: 'id', value: '${V}', domain: 'localhost', path: '/' } ]`,
  ],
  [
    "a list of cookies from Selenium, whose value isn't beside its name",
    `[{'domain': 'localhost', 'httpOnly': True, 'name': 'id', 'path': '/', 'secure': False, 'value': '${V}'}]`,
  ],
  [
    'cookies with a name and a value alone',
    `[ { name: 'id', value: '${V}' }, { name: 'theme', value: 'dark' } ]`,
  ],
  [
    'a cookie with its address',
    `addCookies([{ name: 'id', value: '${V}', url: 'http://localhost:3000' }])`,
  ],
  [
    'a curl command as Node runs it',
    `execFile('curl', ['-H', headers['accept'], '-b', 'id=${V}', url])`,
  ],
  [
    'a cookie list quoted again in other text',
    `result: ${JSON.stringify(JSON.stringify([{ name: 'id', value: V, domain: 'localhost', path: '/' }]))}`,
  ],
  [
    'a cookie list cut short',
    `{"content":"[{\\"name\\":\\"id\\",\\"value\\":\\"${V}\\",\\"domain\\":\\"localhost\\",\\"path\\":\\"/\\",\\"httpOnly\\":tr`,
  ],
  [
    'a cookie as Python prints it',
    `[Cookie(version=0, name='id', value='${V}', port=None, domain='localhost.local', path='/', rest={})]`,
  ],
  [
    'a list of headers',
    `[ { name: 'accept', value: '*/*' }, { name: 'x-api-auth', value: '${V}' } ]`,
  ],
  [
    'a cookie as YAML',
    `- name: id\n  value: ${V}\n  domain: localhost\n  path: /`,
  ],
  ['a hidden form field', `<input name="csrf_token" value="${V}">`],
  ['a cookie string in a page', `document.cookie → "sid=${V}; theme=dark"`],
  ['a session header', `X-Session-Id: ${V}`],
  ['a session id in a JSON answer', `{"user":"u1","sessionId":"${V}"}`],
  ['a session object in a JSON answer', `{"session":{"id":"${V}"}}`],
  [
    'a session id in JSON an agent quoted',
    `got {\\"sessionId\\":\\"${V}\\"} back`,
  ],
  [
    'a session id over several lines of JSON',
    `{\n  "session": {\n    "id": "${V}"\n  }\n}`,
  ],
  ['a session id in an address', `GET /me?session_id=${V}&page=2`],
  ['a PHP or Java session', `PHPSESSID=${V} [JSESSIONID] => ${V}`],
  ['a session an agent names in a sentence', `Session ID: ${V}`],
  ['a Python dictionary', `{'connect.sid': '${V}'}`],
  ['a Python cookie jar', `<CookieJar[<Cookie id=${V} for localhost/>]>`],
])('masks the value of %s and keeps its name', (_name, text) => {
  const shown = redactTrace(text, {});
  expect(shown).toBe(text.replaceAll(V, MARK));
  // A run's page masks the stored text again.
  expect(redactTrace(shown, {})).toBe(shown);
});

it.each([
  ['a UUID', '3f2b8c1e-9a4d-4e7f-8b21-5c6d7e8f9a0b'],
  ['a hexadecimal id', '9a1f00c3d4e5b6a7'],
  ['an id of lower-case letters and digits', 'k3jx9q2m7vt4bz8w1nc6'],
  ['an id in base32', 'qhwzkfemvtybxnrpajdugcslto'],
  ['a signed cookie', `s%3A${V}.Qw7/xK2+pL9`],
  ['a sealed cookie', `Fe26.2*1*${V}*${V}`],
  ['a long value', V.repeat(300)],
])('masks a session that is %s', (_name, value) => {
  expect(redactTrace(`{"sessionId":"${value}","n":1}`, {})).toBe(
    `{"sessionId":"${MARK}","n":1}`,
  );
});

it('masks the whole of an Authorization header in a list', () => {
  for (const quote of ['', '"'])
    expect(
      redactTrace(
        `- name: Authorization\n  value: ${quote}Bearer ${V}${quote}\n- name: a`,
        {},
      ),
    ).toBe(
      `- name: Authorization\n  value: ${quote}${MARK}${quote}\n- name: a`,
    );
});

it('masks any value in a cookie file, a short one too', () => {
  const line = (value: string) => `localhost\tFALSE\t/\tFALSE\t0\tid\t${value}`;
  expect(redactTrace(line('abc1'), {})).toBe(line(MARK));
});

it.each([
  ['a variable', 'curl -b "sid=$SID" http://localhost:3000'],
  ["a cookie file's name", 'curl -c jar.txt -b jar.txt http://localhost:3000'],
  [
    'another command on the line',
    'curl -fsS https://a.test && git checkout -b fix/retry=3-times',
  ],
  ['a cookie written in source', 'return `id=${id}; Path=/; HttpOnly`;'],
  ['a cookie being cleared', 'id=; Path=/; Max-Age=0'],
  [
    'shell variables',
    'HOST=a1.test; PATH=/opt/bin:$PATH; base=http://localhost:3000; path=/api',
  ],
  ['a loop', 'for (let i=0; secure && i<n; i++)'],
  ['a type', 'type Row = { sessionId: string; sid: string | null };'],
  ['a member in source', 'const session = http2.connect(url, options2);'],
  ['a class', 'session = boto3.Session(region_name="eu-west-1")'],
  [
    'a function in source',
    'const sessionId = encodeBase32LowerCaseNoPadding(bytes);',
  ],
  ['a variable in source', 'const session = registrySnapshot;'],
  ['a made-up id in a test', "const sessionId = 'test-session-123';"],
  ['a test that passed', ' ✓ session: rotates-after-login-2fa (12 ms)'],
  [
    'a cookie set in source',
    "cookies().set({ name: 'session', value: signed, httpOnly: true });",
  ],
  [
    'a header set in source',
    "headers.push({ name: 'Authorization', value: authHeader }, { name: 'Cookie', value: `id=${id}` });",
  ],
  [
    'a call as a cookie value',
    "cookies().set({ name: 'session', value: sha256Hex2Base64Url(token), httpOnly: true });",
  ],
  [
    "another program's -b",
    `run(["curl", url]); git(["checkout", "-b", "fix/retry=3-times"])`,
  ],
  [
    'a schema',
    'z.object({ name: z.string(), value: z.string(), domain: z.string(), path: z.string() })',
  ],
  ['a call in source', 'session = s3fs.S3FileSystem2b(anon=True)'],
  ['an environment', `{"name":"GIT_SHA","value":"${'9f8e7d6c'.repeat(5)}"}`],
  [
    "a setting in YAML near another's path and domain",
    'domain: a.test\npath: /\nenv:\n  - name: NODE_ENV\n    value: production\n  - name: AUTH0_DOMAIN\n    value: dev-abc123.us.auth0.com',
  ],
  [
    'a field that is not a secret',
    '{"name":"AUTHOR","value":"octocat-user-42"}',
  ],
  ["another item's value", `[{ name: 'session' }, { value: '${V}' }]`],
  [
    'a DNS record',
    `{"name":"mail","type":"TXT","value":"p=${V}","domain":"a.test"}`,
  ],
  [
    'a file, an address and a date',
    'session: src/lib/auth2.ts, session: http://localhost:3000, session: 2027-01-01T08:00:00Z',
  ],
  ["a message's id at Twilio", `{"sid":"SM${'0123456789abcdef'.repeat(2)}"}`],
  ['a checkout at Stripe', 'session_id=cs_test_a1b2c3d4e5f6a7b8'],
  ['a package', 'express-session: 1.18.1, next-session: 4.0.5-canary.12'],
])('leaves %s as it is', (_name, text) => {
  expect(redactTrace(text, {})).toBe(text);
});

it('leaves a session in text that is read for a grade', () => {
  const text = `curl -b id=${V} http://localhost:3000, {"sessionId":"${V}"}`;
  expect(createTraceRedactor({}, { shown: false })(text)).toBe(text);
});

it(
  'reads 20 MiB that repeats the start of a cookie in under 30 seconds',
  { timeout: 300_000 },
  () => {
    const size = 2 * 1024 * 1024;
    const started = performance.now();
    for (const start of [
      `id="${'a'.repeat(4090)}"; Path=/`,
      'x; Secure ',
      '"-b", "a=b", ',
      'curl ',
      'curl -b a=b ',
      'TRUE\t/\tTRUE\t0\t',
      'a=',
      'name: session value ',
      'name: a value: "',
      'sid=',
      'session: { id',
      '<Cookie a=',
    ])
      redactTrace(start.repeat(size / start.length), {});
    expect(performance.now() - started).toBeLessThan(30_000);
  },
);
