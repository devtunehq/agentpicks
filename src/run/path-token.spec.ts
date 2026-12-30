/** ABOUTME: Holds the path rule to hiding made-up keys while docs pages, packages and versions stay readable. */
import { expect, it } from 'vitest';

import { isPathToken } from './path-token';

it.each([
  'q7Rk2mX9vLp4Tz8WcN3d',
  'qhwzkfemvtybxnrpajduwkcz',
  'QwErTyUiOpAsDfGhJk',
  '9f86d081884c7d659a2feaa0c55ad015',
  '3f2b8c1e-5d4a-4c6b-9e7f-0a1b2c3d4e5f',
  'sk_test_madeup',
  'token=abc',
  'user:pass@host',
  'a%2Fq7Rk2mX9vLp4Tz8WcN3d',
])('takes %s for a key', (part) => {
  expect(isPathToken(part)).toBe(true);
});

it.each([
  'nextjs-app-router-authentication.md',
  'internationalization',
  'sk-learn-intro-to-machine-learning-part-2',
  're_usable_components',
  'npm_packages',
  'retrieveResultFormatter.ts',
  'claude-haiku-5-5-20261001',
  'sdk-2.0.41.tgz',
  'sdk@2.0.41',
  'aarch64-unknown-linux-gnu',
  '2026-12-24',
  '%E3%81%AF%E3%81%98%E3%82%81%E3%81%AB',
])('leaves %s', (part) => {
  expect(isPathToken(part)).toBe(false);
});
