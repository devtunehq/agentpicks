/** ABOUTME: The texts a changed package adds are found in its code and docs. */
import { expect, it } from 'vitest';

import type { PackageArchive } from './package-archive';
import { changedText, codeText } from './package-text';

const archive = (files: Record<string, string>): PackageArchive => ({
  integrity: '',
  manifest: {},
  files: new Map(
    Object.entries(files).map(([path, text]) => [
      path,
      { data: Buffer.from(text), executable: false },
    ]),
  ),
});

const published = `
import { parse } from './chunk-OLD11111.js';
// Reads the saved key.
const quote = /['"\`]/.test(name) ? 1 / 2 : 0;
if (!key) throw new Error('Not signed in');
if (key.expired) throw new Error("The key has expired");
if (key.revoked) throw new Error("The key was revoked");
export { parse };`;
const changed = `
import { parse } from './chunk-NEW22222.js';
// Reads the saved key.
const quote = /['"\`]/.test(name) ? 1 / 2 : 0;
if (!key) throw new Error(\`You aren\\u2019t signed in to \${host}.\\nRun larkpost login to sign in\`);
if (key.expired) throw new Error("The key has expired");
if (key.revoked) throw new Error("The key was revoked");
export { parse };`;

it('lists new messages first', () => {
  expect(
    changedText(
      archive({ 'dist/index.js': changed, 'dist/index.js.map': changed }),
      archive({ 'dist/index.js': published }),
      'Use Larkpost',
    ).texts,
  ).toEqual([
    { text: 'You aren’t signed in to', file: 'dist/index.js' },
    { text: 'Run larkpost login to sign in', file: 'dist/index.js' },
    { text: './chunk-NEW22222.js', file: 'dist/index.js' },
  ]);
});

it('leaves out a message the published package adds together from strings, or holds in a source map', () => {
  const before = archive({
    'index.js': `log("Run login " + /* Explains it. */\n  ('to continue, ' + 'then try again'))`,
    'index.js.map': JSON.stringify({
      sourcesContent: [`// Set the "from" address first`],
    }),
  });
  const now = archive({
    'index.js': `log("Run login to continue, then try again"); log('Set the "from" address first'); log("Send again " + // Not at once.\n "after a minute"); log(quote("Try again later.") + ' Or not.'); log("Sign in again " + "NOW" /* Once. */ .toLowerCase() + ("dark" === mode ? 1 : 0)); log("Or log in " + "again" || rest); log("Try after " + "0.5" * 1000)`,
  });
  expect(changedText(now, before, '').texts.map(({ text }) => text)).toEqual([
    'Send again after a minute',
    'Try again later.',
    'Sign in again',
    'Or log in again',
    'Not at once.',
  ]);
});

it('finds a new message among hundreds of lines that only lost their heading marks', () => {
  const lines = Array.from({ length: 900 }, (_, i) => `How to send mail ${i}.`);
  expect(
    changedText(
      archive({ 'README.md': [...lines, 'Run login first.'].join('\n') }),
      archive({ 'README.md': lines.map((line) => `## ${line}`).join('\n') }),
      '',
    ),
  ).toEqual({
    texts: [{ text: 'Run login first.', file: 'README.md' }],
    complete: true,
  });
});

it('says when it lists only the first of the new messages', () => {
  const now = Array.from({ length: 201 }, (_, i) => `New message ${i}.`);
  const { texts, complete } = changedText(
    archive({ 'README.md': now.join('\n') }),
    archive({}),
    '',
  );
  expect([texts.length, complete]).toEqual([200, false]);
});

it('reads a command by its first line when its name has no extension', () => {
  const cli = (message: string) =>
    archive({ 'bin/cli': `#!/usr/bin/env node\nfail('${message}')` });
  expect(
    changedText(cli('Run larkpost login'), cli('Not signed in'), '').texts,
  ).toEqual([{ text: 'Run larkpost login', file: 'bin/cli' }]);
});

it('puts messages before docs, and docs before comments and types', () => {
  const now = archive({
    'CHANGELOG.md': 'Clearer sign-in errors',
    'index.d.ts': `type Reason = 'the key has expired' | 'Run larkpost login'`,
    'index.js': `// Explains what to do\nfail('E_NOT_SIGNED_IN', 'Run larkpost login')`,
  });
  expect(
    changedText(now, archive({}), '').texts.map(({ text }) => text),
  ).toEqual([
    'Run larkpost login',
    'E_NOT_SIGNED_IN',
    'Clearer sign-in errors',
    'the key has expired',
    'Explains what to do',
  ]);
});

it('leaves out text the published package or the request already holds, and text too short to tell apart', () => {
  const before = archive({
    'index.js': `log("Sign in with larkpost login, then try again")`,
    'README.md': 'Set LARKPOST_KEY before the first call.',
  });
  const now = archive({
    'index.js': `log('Sign in with larkpost login'); log('Set LARKPOST_KEY before'); log('Add Larkpost to this app'); log('Try again')`,
    'README.md': 'Set LARKPOST_KEY before the first call.',
  });
  expect(changedText(now, before, 'Add Larkpost to this app.')).toEqual({
    texts: [],
    complete: true,
  });
});

it.each([
  [`a = b / c; d = 'one'; e = f / g; h = "two"`, ['one', 'two']],
  [`return /'/.test(x) || 'one'`, ['one']],
  [`<><b>Oops</b><a title="one">Hi</a></>`, ['one']],
  [
    `\`one \${f({ a: \`two\` })} three\` + 'four'`,
    ['one ', 'two', ' threefour'],
  ],
  [`x = 'it\\'s \\x41\\u{1F600}'`, ["it's A😀"]],
  [`x = 'never closed\ny = 'one'`, ['one']],
  [`/** One.\n * Two. */ // three`, ['* One.\n * Two. ', ' three']],
])('reads the strings and comments of %s', (source, texts) => {
  expect([...codeText(source)].map(({ text }) => text)).toEqual(texts);
});
