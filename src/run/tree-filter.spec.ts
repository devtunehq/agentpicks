/**
 * ABOUTME: The host-side filter of the agent's tree against archives the host's tar writes in each format Docker's
 * copy can use (ustar, PAX and GNU, long names included): ignored files pass byte for byte, dependency, build and
 * cache directories don't, a file the check hashes passes from under one, the .venv's packages and their sources are
 * listed, a source larger than the filter reads is listed unread and the check reads Unmeasured, and a truncated or
 * corrupt stream fails.
 */
import { spawnSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

import { afterAll, describe, expect, it } from 'vitest';

import { reinstallPlan } from './dependency-sources';
import { DIRECT_URL_CAP, TreeFilter } from './tree-filter';

const parent = mkdtempSync(join(tmpdir(), 'tree-filter-'));
afterAll(() => rmSync(parent, { recursive: true, force: true }));

const LONG = `${'d'.repeat(120)}/${'e'.repeat(120)}`;
const SITE = '.venv/lib/python3.12/site-packages';
/**
 * What passes: source, an ignored file, a folder only named like one left out at the root, Yarn's release beside its
 * left-out install output, and a hashed file under one.
 */
const PASSED: Record<string, string> = {
  'app.js': 'console.log(1)\n',
  '.env.local': 'SECRET=1\n',
  'vendor/assets/app.css': 'css\n',
  '.yarn/releases/yarn-4.9.2.cjs': 'yarn\n',
  'dist/hashed.json': '{}\n',
};
/** What doesn't: dependencies, build output, vendored gems, Yarn's install output, caches and the .venv. */
const LEFT_OUT: Record<string, string> = {
  'node_modules/x/index.js': 'x\n',
  'lib/node_modules/y/y.js': 'y\n',
  'dist/out.js': 'built\n',
  'vendor/cache/pay-1.0.0.gem': 'gem\n',
  '.yarn/cache/semver-npm-7.7.2-aca305edfb.zip': 'zip\n',
  '.yarn/unplugged/esbuild-npm-0.25.5-1/node_modules/esbuild/bin': 'bin\n',
  '.yarn/install-state.gz': 'state\n',
  'src/__pycache__/m.pyc': 'pyc\n',
  [`${SITE}/fastapi-0.143.0.dist-info/METADATA`]: 'Name: fastapi\n',
  [`${SITE}/pay-1.0.0.dist-info/direct_url.json`]:
    '{"url": "https://example.com/pay.whl",\n "archive_info": {}}\n',
};
/** Names only PAX and GNU archives hold, past ustar's length or not ASCII, that pass. */
const LONG_NAMES: Record<string, string> = {
  [`${LONG}/kept.txt`]: 'long\n',
  'é.txt': 'accent\n',
};
/** A long name that doesn't, its dependency folder past the header's own name field. */
const LONG_LEFT_OUT: Record<string, string> = {
  [`${LONG}/node_modules/z.js`]: 'z\n',
};

/** The archive the host's tar writes in `format` of an `app` folder holding `tree`. */
function archive(format: string, tree: Record<string, string>): Buffer {
  const dir = mkdtempSync(join(parent, 'in-'));
  for (const [path, text] of Object.entries(tree)) {
    mkdirSync(dirname(join(dir, 'app', path)), { recursive: true });
    writeFileSync(join(dir, 'app', path), text);
  }
  const r = spawnSync(
    'tar',
    ['-C', dir, `--format=${format}`, '-cf', '-', 'app'],
    {
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  if (r.status !== 0) throw new Error(r.stderr.toString());
  return r.stdout;
}

async function filtered(input: Buffer, keep: string[] = []) {
  const filter = new TreeFilter('app', keep);
  const out: Buffer[] = [];
  // Small chunks, so headers and data arrive split across them.
  const chunks = Array.from({ length: Math.ceil(input.length / 700) }, (_, i) =>
    input.subarray(i * 700, (i + 1) * 700),
  );
  filter.on('data', (chunk: Buffer) => out.push(chunk));
  await pipeline(Readable.from(chunks), filter);
  return { tar: Buffer.concat(out), filter };
}

/** The files in an archive, with their text, as the host's tar reads them. */
function files(tar: Buffer): Record<string, string> {
  const dir = mkdtempSync(join(parent, 'out-'));
  const r = spawnSync('tar', ['-C', dir, '-xf', '-'], { input: tar });
  if (r.status !== 0) throw new Error(r.stderr.toString());
  const found = spawnSync('find', ['app', '-type', 'f'], {
    cwd: dir,
    encoding: 'utf8',
  });
  return Object.fromEntries(
    found.stdout
      .split('\n')
      .filter(Boolean)
      .map((path) => [
        path.slice('app/'.length),
        readFileSync(join(dir, path), 'utf8'),
      ]),
  );
}

describe('TreeFilter', () => {
  it.each([
    ['ustar', {}, {}],
    ['pax', LONG_NAMES, LONG_LEFT_OUT],
    ['gnu', LONG_NAMES, LONG_LEFT_OUT],
  ])(
    'passes the source and ignored files of a %s archive byte for byte, leaves out dependency, build and cache folders, and keeps a hashed file from under one',
    async (format, long, longLeftOut) => {
      const { tar, filter } = await filtered(
        archive(format, { ...PASSED, ...LEFT_OUT, ...long, ...longLeftOut }),
        ['dist/hashed.json'],
      );
      expect(files(tar)).toEqual({ ...PASSED, ...long });
      expect(filter.pythonPackages()?.split('\n').sort()).toEqual([
        'fastapi-0.143.0.dist-info\t',
        'pay-1.0.0.dist-info\t{"url": "https://example.com/pay.whl", "archive_info": {}}',
      ]);
    },
  );

  it('lists a direct_url.json larger than the cap unread, from its header, so the check reads Unmeasured', async () => {
    // Valid JSON within the cap, padded past it: a filter that read up to the cap would list a source.
    const big = `{"url": "https://example.com/big.whl"}${' '.repeat(DIRECT_URL_CAP)}`;
    const { filter } = await filtered(
      archive('pax', { [`${SITE}/big-1.0.0.dist-info/direct_url.json`]: big }),
    );
    const pythonPackages = filter.pythonPackages();
    expect(pythonPackages).toBe('big-1.0.0.dist-info\t?');
    expect(
      reinstallPlan({
        packageJson: null,
        npmLock: null,
        npmrc: null,
        pnpmLock: null,
        pnpmWorkspace: null,
        yarnLock: null,
        yarnrc: null,
        yarnrcYml: null,
        bunLock: null,
        gemfile: false,
        gemfileLock: null,
        bundleConfig: null,
        uvLock: null,
        requirements: null,
        pythonPackages,
        linked: [],
      }),
    ).toEqual({ refused: "big's direct_url.json can't be read." });
  });

  it('lists no Python packages for a tree with no .venv', async () => {
    const { filter } = await filtered(archive('pax', { 'main.py': 'x = 1\n' }));
    expect(filter.pythonPackages()).toBeNull();
  });

  it.each([
    ['cut short', (tar: Buffer) => tar.subarray(0, 1024 + 100)],
    [
      'with a corrupt header',
      (tar: Buffer) => {
        const bad = Buffer.from(tar);
        bad[10] = bad[10]! ^ 0xff;
        return bad;
      },
    ],
  ])('fails a stream %s', async (_case, spoil) => {
    await expect(filtered(spoil(archive('pax', PASSED)))).rejects.toThrow();
  });
});
