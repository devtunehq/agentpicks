/** ABOUTME: A credential a changed package adds is found by its file and line, and one npm already shows is not. */
import { expect, it } from 'vitest';

import type { PackageArchive } from './package-archive';
import { packageSecrets } from './package-secrets';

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

// Joined here, so no scanner reads this file as holding one.
const stripe = `sk_live_${'4eC39HqLyjWDarjtT1zdp7dc'}`;
const github = `ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`;
const privateKey = `-----BEGIN PRIVATE KEY-----\n${'MIIEvQIBADANBgkqhkiG9w0BAQ'}`;

it('names the file and line of each new credential, in minified code too', () => {
  const minified = `var a=1;${'b(a);'.repeat(50_000)}`;
  const places = packageSecrets(
    archive({
      'dist/config.js': `const url = 'https://api.larkpost.dev';\nconst key = '${stripe}';`,
      'dist/min.js': `${minified}c="${github}";${minified}`,
      'certs/dev.txt': `# dev\n${privateKey}`,
    }),
    archive({ 'dist/config.js': "const url = 'https://api.larkpost.dev';" }),
  );
  expect(places).toEqual([
    { file: 'dist/config.js', line: 2 },
    { file: 'dist/min.js', line: 1 },
    { file: 'certs/dev.txt', line: 2 },
  ]);
  expect(JSON.stringify(places)).not.toContain(stripe);
});

it('finds a key of letters alone, by its own prefix or its field, and passes the name of one', () => {
  const letters = 'aBcDeFgHiJkLmNoPqRsTuVwXyZaBcDeFgHiJ';
  const places = packageSecrets(
    archive({
      'dist/config.js': `const apiKey = 'larkpost-publishable-key-name';\nrun('ghp_${letters}');\nconst alibaba_secret = '${letters.slice(0, 30)}';`,
    }),
    archive({}),
  );
  expect(places).toEqual([
    { file: 'dist/config.js', line: 2 },
    { file: 'dist/config.js', line: 3 },
  ]);
});

it('passes a credential npm already shows, wherever the change moved it', () => {
  expect(
    packageSecrets(
      archive({ 'dist/new.js': `const demo = '${stripe}'; run(demo);` }),
      archive({ 'dist/old.js': `const demo = '${stripe}';` }),
    ),
  ).toEqual([]);
});

const mixed = 'a1B2c3D4e5F6g7H8i9J0'.repeat(5);
const hex = '0a1b2c3d4e5f6789'.repeat(2);
// Its dashes keep it from also reading as an older token.
const dashed = 'a1B2c3D-'.repeat(12);
const webToken = (header: number) =>
  ['ey' + mixed.slice(0, header), 'ey' + mixed.slice(0, 17), hex].join('.');
const kubernetes = (kind: string) =>
  `kind: ${kind}\ndata:\n  password: ${mixed.slice(0, 24)}\n`;
it.each([
  {
    kind: 'a web token',
    holds: `\n'${webToken(17)}'`,
    line: 2,
    misses: `\n'${webToken(16)}'`,
  },
  {
    kind: 'a Kubernetes secret',
    holds: kubernetes('Secret'),
    line: 3,
    misses: kubernetes('SealedSecret'),
  },
  {
    kind: 'a Twilio key',
    holds: `\n'SK${hex}'`,
    line: 2,
    misses: `\n'SK${hex.slice(1)}'`,
  },
  {
    kind: 'a Vault service token',
    holds: `\n'hvs.${dashed.slice(0, 90)}'`,
    line: 2,
    misses: `\n'hvs.${dashed.slice(0, 89)}'`,
  },
  {
    kind: 'an older Vault service token',
    holds: `\n's.${mixed.slice(0, 24)}'`,
    line: 2,
    misses: `\n's.${mixed.slice(0, 23)}'`,
  },
  {
    kind: 'a key known by its field',
    holds: `\nadafruit_key = '${hex}'`,
    line: 2,
    misses: `\nadafruit_key '${hex}'`,
  },
])('finds $kind, and passes a near miss', ({ holds, line, misses }) => {
  const scan = (text: string) =>
    packageSecrets(archive({ 'dist/config.txt': text }), archive({}));
  expect(scan(holds)).toEqual([{ file: 'dist/config.txt', line }]);
  expect(scan(misses)).toEqual([]);
});
