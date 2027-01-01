/**
 * ABOUTME: Checks that a run's page keeps a sentence after `Auth:` or `Token:`, and still hides whatever there could be
 * a value: after a label, inside a sentence, in a field or an option the sentence holds, and on the lines below.
 */
import { expect, it } from 'vitest';

import { createTraceRedactor, redactTrace } from './trace-redaction';

const shown = (text: string) => redactTrace(text, {});

it.each([
  'Added auth: sign up and log in.',
  'Add authentication to this app with Better Auth: sign up, log in, log out, and a page for members.',
  '- **Auth:** email/password sign-in, with the session kept in Postgres.',
  'The endpoint rejected the token: it had expired (as expected).',
])('keeps the sentence in %j', (text) => {
  expect(shown(text)).toBe(text);
  const event = JSON.stringify({ type: 'assistant', text: `Done.\n${text}` });
  expect(shown(event)).toBe(event);
});

it.each([
  ['a single word', 'Token: swordfish'],
  ['two words', 'Token: pick one'],
  ['a passphrase', 'Token: correct horse battery staple'],
  [
    'a recovery phrase',
    'Token: the phrase is horse ability able about above absent absorb abstract absurd abuse access acid',
  ],
  ['a scheme', 'Auth: Bearer swordfish is the one in use'],
  ['a scheme later on', 'Auth: it is sent as Bearer swordfish'],
  ['a header', 'Authorization: swordfish is the one in the vault'],
  ['a header with a label in its name', 'X-Auth: swordfish is the one'],
  ['another name', 'password: swordfish is the one in the vault'],
  ['an assignment', 'TOKEN=swordfish is the one in the vault'],
  ['a name in capitals', 'TOKEN: swordfish is the one in the vault'],
  ['a quoted value', 'token: "swordfish is the one in the vault"'],
  ['a quoted header', "curl -H 'Token: swordfish is the one'"],
  ['a value on deeper lines', 'token: it is in the\n  swordfish'],
  [
    'a value two lines on',
    'Auth: it is set by the password:\n- token:\n  swordfish',
  ],
  ['a quoted value that goes on', 'Token:` it is the one\nswordfish\n`'],
  [
    'a value after a quote that is masked',
    'secret: "\nToken: it is the key: "abc for you\ntoken: "sword2fish"',
  ],
  [
    'a value after a quote that an earlier one pairs with',
    'Token:"token:p"\nToken: it is the one"\nswordfish',
  ],
  ['a list that goes on', 'Tokens: [ the list is for the api\nswordfish ]'],
  ['a scheme joined to it', 'Auth:Bearer swordfish is the one in use'],
  ['a carriage return', 'Token: it is the one for you\rsword2fish'],
])('hides %s after the name', (_what, text) => {
  expect(shown(text)).not.toMatch(/sword2?fish|pick|horse/);
});

it.each([
  ['a digit', 'hunter2'],
  ['an underscore', 'sword_fish'],
  ['a capital inside', 'swordFish'],
  ['a symbol', 'sword$fish'],
  ['a dot', 'sword.fish'],
  ['many letters', 'swordfishswordfish'],
  ['many letters with hyphens', 'sword-fish-sword-fish'],
])('hides a word with %s inside the sentence', (_what, word) => {
  expect(shown(`Token: use ${word} for the admin page.`)).toBe(
    'Token: use [redacted] for the admin page.',
  );
});

it.each([
  ['a field', 'Auth: the app reads password: swordfish'],
  ['an assignment', 'Auth: the app reads password = swordfish in tests'],
  ['an option', 'Auth: it is run with --token swordfish in tests'],
])('hides %s the sentence holds', (_what, text) => {
  expect(shown(text)).toMatch(/^Auth: (?:the app reads|it is)/);
  expect(shown(text)).not.toContain('swordfish');
});

it('hides the word joined to a label, and keeps the sentence after it', () => {
  expect(shown('Run `npm run auth:setup` and then start the app.')).toBe(
    'Run `npm run auth:[redacted]` and then start the app.',
  );
  expect(shown('Added `sf:auth:login` to the scripts.\r\nDone.')).toBe(
    'Added `sf:auth:[redacted]` to the scripts.\r\nDone.',
  );
  expect(shown('token:swordfish is the one for the admin page')).toBe(
    'token:[redacted] is the one for the admin page',
  );
  expect(shown('Run `npm run auth:setup` first')).not.toContain('first');
});

it('reads a long run of labels or of a word in time proportional to its length', () => {
  const labels = 'auth:'.repeat(100_000);
  expect(shown(labels)).toBe('auth:[redacted]');
  expect(shown(`Token: it is the 9${'!'.repeat(200_000)}9 for you`)).toBe(
    'Token: it is the [redacted] for you',
  );
  const word = `${'ab-'.repeat(100_000)}_`;
  expect(shown(`Token: it is the ${word} for you`)).toBe(
    'Token: it is the [redacted] for you',
  );
});

it('hides the whole line that starts a private key', () => {
  expect(shown('Token: it is the -----BEGIN PRIVATE KEY-----')).toBe(
    'Token: [redacted]',
  );
});

it("hides the run's own secret whole, where it reads as words or holds a label", () => {
  for (const key of [
    'blue swordfish',
    'my token: swordfish',
    'swordfish is the one\n  and its second line',
  ]) {
    const redact = createTraceRedactor({ key });
    const text = redact(`Token: it is ${key} for the admin page`);
    expect(text).toMatch(/^Token: \[redacted\]/);
    expect(text).not.toContain('swordfish');
  }
});

it('leaves text that is read for a grade as it was', () => {
  expect(
    redactTrace('Added auth: sign up and log in.', {}, { shown: false }),
  ).toBe('Added auth: [redacted]');
});
