/** ABOUTME: Strix #9690 proof: a tiny, highly compressible package can't hold the credential scan for tens of seconds. */
import { expect, it } from 'vitest';

import { type PackageArchive, PackageArchiveError } from './package-archive';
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

/** How long the scan takes to finish, or to refuse the package as too large. Any other error is thrown. */
function timeScan(candidate: PackageArchive, published: PackageArchive) {
  const started = performance.now();
  try {
    packageSecrets(candidate, published);
  } catch (error) {
    if (!(error instanceof PackageArchiveError) || error.reason !== 'too_large')
      throw error;
  }
  return performance.now() - started;
}

// Gitleaks keywords before each long value, so every signature's matcher reads every value's window.
const KEYWORDS =
  'cloudflare twitter discord dropbox mailgun plaid yandex asana bitbucket bittrex confluent finicity glpat- live_ jfrog kucoin'.slice(
    0,
    110,
  );
const LINE = `${KEYWORDS} tok=${'A'.repeat(800)};\n`;

it('refuses or finishes a 1 MB crafted file within a few seconds (a 3 KB upload compresses to it)', () => {
  const text = LINE.repeat(Math.floor(1_048_576 / LINE.length));
  expect(timeScan(archive({ 'lib/index.js': text }), archive({}))).toBeLessThan(
    3000,
  );
}, 120_000);

it.each([
  ['near web tokens', `${`ey${'a'.repeat(17)}.`.repeat(200)}!`],
  [
    'near Kubernetes secrets',
    `${`kind: secret ${'data: '.repeat(15)}${'a'.repeat(14)}!`.repeat(30)} `,
  ],
  ['short values with no keyword', 'ABCDEFGHIJLMN0 '],
])(
  'refuses or finishes 50 MB of %s within a few seconds',
  (_name, unit) => {
    const text = unit.repeat(Math.floor(50_000_000 / unit.length));
    expect(
      timeScan(archive({ 'lib/index.js': text }), archive({})),
    ).toBeLessThan(3000);
  },
  120_000,
);

it('refuses or finishes values that are slow to look for in the published package within a few seconds', () => {
  const half = 'A'.repeat(3000);
  const values = Array.from(
    { length: 10 },
    (_, n) => `"${half}/ghp_${String(n).padStart(36, '0')}/${half}";`,
  );
  expect(
    timeScan(
      archive({ 'lib/index.js': values.join('') }),
      archive({ 'lib/index.js': 'A'.repeat(5_000_000) }),
    ),
  ).toBeLessThan(3000);
}, 120_000);
