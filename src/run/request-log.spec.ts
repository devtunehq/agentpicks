/** ABOUTME: Holds a run's request logs to keeping no query and no key in a path, in what the sandbox's own logger writes, while pages, packages and redirects still read. */
import { describe, expect, it } from 'vitest';

import { loggedRequests } from '../__fixtures__/logged-requests';
import {
  callPath,
  cleanRequestLog,
  loggedPath,
  queryHash,
} from './request-log';

/** Made up: a random key, letters alone, a short code, words and dashes, and base64. */
const VALUES = [
  'q7Rk2mX9vLp4Tz8WcN3d',
  'qhwzkfemvtybxnrpajdu',
  '482913',
  'blue-river-table-42',
  'c2VjcmV0L3ZhbHVl+mZg/x==',
];
const records = (log: string) =>
  log
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

describe('cleanRequestLog', () => {
  it('keeps no query, whatever its name or look, and tells the request a redirect led to', () => {
    const log = loggedRequests(
      VALUES.flatMap((value, i) => [
        {
          at: i,
          url: `https://acme.dev/${i}?${value}`,
          status: 302,
          location: `/callback?code=${value}`,
        },
        {
          at: i,
          url: `https://acme.dev/callback?code=${value}`,
          status: 200,
        },
      ]),
    );
    const clean = cleanRequestLog(log);
    for (const value of VALUES) expect(clean).not.toContain(value);
    const read = records(clean);
    read.forEach((record, i) => {
      if (i % 2) expect(record.query).toBe(read[i - 1].location_query);
      expect(record.path).toBe(i % 2 ? '/callback' : `/${i / 2}`);
    });
    expect(cleanRequestLog(clean)).toBe(clean);
  });

  it('leaves a line with nothing to hide as it was, and a broken one unreadable', () => {
    const line =
      '{"t": 1.5, "host": "acme.dev", "path": "/docs", "status": 200}';
    expect(
      cleanRequestLog(`${line}\n\n{"path": "/a?code=482913\n"482913"\n`),
    ).toBe(`${line}\n\n{\n{\n`);
  });

  it('drops the address from an error and from a path longer than the logger writes', () => {
    const clean = cleanRequestLog(
      JSON.stringify({
        host: 'acme.dev',
        path: `/${'a/'.repeat(400)}?code=482913`,
        error: 'no answer from https://acme.dev/a?code=482913',
      }),
    );
    expect(clean).not.toContain('482913');
    expect(JSON.parse(clean).path.length).toBeLessThanOrEqual(500);
  });
});

it('hashes a key in a path, and keeps pages and the files package versions are read from', () => {
  const key = 'q7Rk2mX9vLp4Tz8WcN3d';
  expect(loggedPath('acme.dev', `/hooks/${key}/start`)).toBe(
    `/hooks/[redacted-${queryHash(key)}]/start`,
  );
  // Some hashes look like a key themselves, and a hash can be longer than its part.
  for (const path of [
    ...Array.from({ length: 200 }, (_, i) => `/hooks/${key}${i}`),
    '/a=b'.repeat(200),
  ]) {
    const logged = loggedPath('acme.dev', path);
    expect(loggedPath('acme.dev', logged)).toBe(logged);
  }
  // Cut at the limit, by the logger or here, a key can be too short to look like one.
  const long = `/${'a/'.repeat(242)}${key}/send`;
  expect(loggedPath('acme.dev', long)).toBe(`/${'a/'.repeat(242)}`);
  expect(loggedPath('acme.dev', long.slice(0, 500))).toBe(
    loggedPath('acme.dev', long),
  );
  const digest =
    'ab/cd/9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f0';
  for (const [host, path] of [
    ['acme.dev', '/docs/get-started/nextjs-app-router-authentication.md'],
    ['registry.npmjs.org', '/@acme/sdk/-/sdk-2.0.41.tgz'],
    ['registry.npmjs.org', '/object.getownpropertydescriptors'],
    [
      'files.pythonhosted.org',
      `/packages/${digest}/acme-1.2.0-py3-none-any.whl`,
    ],
  ] as const)
    expect(loggedPath(host, path)).toBe(path);
  expect(loggedPath('acme.dev', `/${digest}/a.whl`)).not.toContain('9f86d0');
});

it('hides each key in a live call’s path, and never cuts the path to its folder or to the start of a key', () => {
  const key = 'q7Rk2mX9vLp4Tz8WcN3d';
  expect(callPath(`/hooks/${key}/start?code=1`)).toBe(
    `/hooks/[redacted-${queryHash(key)}]/start`,
  );
  // A package's own address is no exception: a live call names no package version.
  expect(callPath(`/${key}`)).not.toContain(key);

  const folder = `/${'a/'.repeat(1012)}`;
  const long = `${folder}${key}/send`;
  const paths = [
    long,
    `${long}x`,
    '/a=b'.repeat(600),
    `/${'word'.repeat(900)}`,
  ];
  const stored = paths.map(callPath);
  expect(new Set([...stored, callPath(folder)]).size).toBe(paths.length + 1);
  for (const path of stored) {
    expect(path.length).toBeLessThanOrEqual(2047);
    expect(path).toMatch(/\/\[redacted-[0-9a-f]{8}\]$/);
    expect(path).not.toContain(key.slice(0, 2));
    expect(callPath(path)).toBe(path);
  }
  // An older row ends wherever 2,048 characters did.
  expect(callPath(`/${'a/'.repeat(1019)}${key}`.slice(0, 2048))).not.toContain(
    key.slice(0, 2),
  );
});
