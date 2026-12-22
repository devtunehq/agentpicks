/** ABOUTME: Exercise the sandbox change capture with a real Git index and check the saved patch applies. */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

import { CAPTURE_CHANGE_SH, PATCH_BYTES } from './capture-change';

function project() {
  const root = mkdtempSync(join(tmpdir(), 'agentpicks-change-'));
  const cwd = join(root, 'app');
  mkdirSync(cwd);
  const env = {
    ...process.env,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    BASE: 'HEAD',
    OUT: root,
  };
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd, env, stdio: 'pipe' });
  git('init', '-q');
  return {
    cwd,
    git,
    write(path: string, body = 'content\n') {
      mkdirSync(dirname(join(cwd, path)), { recursive: true });
      writeFileSync(join(cwd, path), body);
    },
    baseline() {
      git('add', '.');
      git(
        '-c',
        'user.name=Test',
        '-c',
        'user.email=test@example.com',
        'commit',
        '--allow-empty',
        '-qm',
        'base',
      );
    },
    capture() {
      execFileSync('bash', ['-c', CAPTURE_CHANGE_SH], {
        cwd,
        env,
        stdio: 'pipe',
      });
      const patch = readFileSync(join(root, 'diff.patch'), 'utf8');
      const marker = join(root, 'diff-truncated.txt');
      git('read-tree', 'HEAD');
      // Git's binary notifications contain no payload to apply.
      const text = patch
        .split(/(?=^diff --git )/m)
        .filter((file) => !file.includes('\nBinary files '))
        .join('');
      if (text)
        execFileSync('git', ['apply', '--cached', '--check'], {
          cwd,
          env,
          input: text,
        });
      return {
        patch,
        stat: readFileSync(join(root, 'diffstat.txt'), 'utf8'),
        omitted: existsSync(marker)
          ? readFileSync(marker, 'utf8')
              .trim()
              .split('\n')
              .map(
                (line) => JSON.parse(line) as { path: string; bytes: number },
              )
          : [],
      };
    },
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}

it('keeps tracked dependency edits and similarly named source alongside staged installs and build outputs', () => {
  const app = project();
  try {
    app.write('vendor/bundle/tracked.rb');
    app.write('vendor/cache/.keep');
    app.write('tmp/cache/.gitkeep');
    app.write('vendor/pkg/old.go');
    app.write('changed');
    app.baseline();
    app.write('vendor/bundle/tracked.rb', 'new\n');
    rmSync(join(app.cwd, 'vendor/pkg/old.go'));
    rmSync(join(app.cwd, 'changed'));
    symlinkSync('Gemfile.lock', join(app.cwd, 'changed'));
    for (const path of [
      'vendor/cache/new.gem',
      'app/node_modules/pkg/index.js',
      'php/vendor/composer/installed.json',
      'php/vendor/acme/lib/composer.json',
      'php/vendor/acme/lib/src.php',
      '.next/cache/data',
      'tmp/cache/bootsnap/compile-cache-iseq/01/entry',
      '.yarn/cache/lib.zip',
      '.yarn/unplugged/lib/index.js',
      '.venv/bin/pip',
      'venv/lib/pkg.py',
      'target/.rustc_info.json',
      'target/release/lib.so',
      'nested/.svelte-kit/output/main.js',
      'package-lock.json',
      'pnpm-lock.yaml',
      'yarn.lock',
      'bun.lock',
      'bun.lockb',
    ])
      app.write(path, 'excluded\n');
    app.git('add', '-A');
    app.write(
      'dist/bundle.js',
      'var __commonJS = () => {};\n// node_modules/example/index.js\nexcluded\n',
    );
    app.write('node_modules/install.js', 'excluded\n');
    app.write('tmp/cache/bootsnap/another', 'excluded\n');
    app.write(
      'dist/handwritten.js',
      '// node_modules/example/index.js\nexport const mine = 1;\n',
    );
    const own = [
      'vendor/javascript/provider.js',
      'vendor/bundle/gems/pkg/lib.rb',
      'app/vendor/bundle_helper.rb',
      'Gemfile.lock',
      'requirements.txt',
      'package.json',
      'build/own.js',
      'dist/handwritten.js',
      'target/own.rs',
      'tmp/cache_helper.rb',
      '.yarn/plugins/own.js',
      'src/file with spaces.ts',
    ];
    for (const path of own) app.write(path);
    const { patch, stat, omitted } = app.capture();
    expect(omitted).toEqual([]);
    expect(patch).not.toContain('excluded');
    expect(stat).not.toMatch(
      /node_modules|composer|venv|bun\.lock|bootsnap|\.yarn\/(cache|unplugged)/,
    );
    for (const path of [
      ...own,
      'vendor/bundle/tracked.rb',
      'vendor/pkg/old.go',
      'changed',
    ])
      expect(patch).toContain(path);
  } finally {
    app.close();
  }
});

it('keeps a megabyte of work past a huge file and an unrelated mass addition, naming every omission with its size', () => {
  const app = project();
  try {
    app.baseline();
    const folder = `myapp/${randomUUID()}`;
    const large = 'a\tlarge\nfile';
    app.write(large, 'x'.repeat(PATCH_BYTES + 1));
    const generated = Array.from(
      { length: 3000 },
      (_, i) => `${folder}/d${i % 150}/${i}`,
    );
    for (const path of generated) app.write(path, 'x'.repeat(1000));
    for (let i = 0; i < 200; i++)
      app.write(`myapp/src/${i}.ts`, 'y'.repeat(5000));
    const { patch, omitted } = app.capture();
    expect(Buffer.byteLength(patch)).toBeLessThanOrEqual(PATCH_BYTES);
    expect(patch.match(/^\+\+\+ b\/myapp\/src\//gm)).toHaveLength(200);
    expect(omitted).toContainEqual({ path: large, bytes: PATCH_BYTES + 1 });
    expect(
      omitted
        .filter((f) => f.path !== large)
        .sort((a, b) => a.path.localeCompare(b.path)),
    ).toEqual(
      generated
        .filter((p) => !patch.includes(`+++ b/${p}\n`))
        .map((path) => ({ path, bytes: 1000 }))
        .sort((a, b) => a.path.localeCompare(b.path)),
    );
  } finally {
    app.close();
  }
});

it('keeps Git binary notifications alongside text without marking a cut', () => {
  const app = project();
  try {
    app.baseline();
    app.write('a.ts');
    for (let i = 0; i < 3; i++)
      app.write(`album${i}/photo.png`, '\0' + 'x'.repeat(650_000));
    for (let i = 0; i < 100; i++) app.write(`src/${i}.ts`, 'y'.repeat(8000));
    app.write('logo.png', '\x89PNG\0\xff');
    app.write('app/__pycache__/main.cpython-313.pyc', '\0bytecode');
    app.write('dev.db', 'SQLite format 3\0' + 'x'.repeat(PATCH_BYTES));
    const { patch, omitted } = app.capture();
    expect(omitted).toEqual([]);
    expect(patch).toContain('+++ b/a.ts');
    expect(patch.match(/^Binary files .*photo.png differ/gm)).toHaveLength(3);
    expect(patch.match(/^\+\+\+ b\/src\//gm)).toHaveLength(100);
    for (const file of [
      'logo.png',
      'app/__pycache__/main.cpython-313.pyc',
      'dev.db',
    ])
      expect(patch).toContain(`Binary files /dev/null and b/${file} differ`);
  } finally {
    app.close();
  }
});

it('fails with the Git reason when the index itself cannot be written', () => {
  const app = project();
  try {
    app.baseline();
    app.write('.git/index.lock');
    app.write('a.ts');
    expect(() => app.capture()).toThrow(/index\.lock/);
  } finally {
    app.close();
  }
});

it('captures new nested repositories, including staged gitlinks, without metadata or ignored output', () => {
  const app = project();
  try {
    app.baseline();
    app.write('types.py', 'raise RuntimeError("project types imported")\n');
    app.write('.gitignore', 'blog/private\n');
    app.git('init', '-q', 'blog');
    app.write('blog/private', 'ignored');
    app.write('blog/.gitignore', '.env\n');
    app.write('blog/.env', 'ignored');
    app.write('blog/app/mail.rb');
    app.write('blog/node_modules/library/index.js', 'installed');
    app.git('init', '-q', 'committed');
    app.write('committed/mail.ts');
    app.git('-C', 'committed', 'add', '.');
    app.git(
      '-C',
      'committed',
      '-c',
      'user.name=Test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '-qm',
      'nested',
    );
    app.git('add', 'committed');
    const { patch, omitted } = app.capture();
    expect(omitted).toEqual([]);
    expect(patch).toContain('+++ b/types.py');
    expect(patch).toContain('+++ b/blog/app/mail.rb');
    expect(patch).toContain('+++ b/committed/mail.ts');
    expect(patch).not.toMatch(/\.git\/|ignored|installed|Subproject commit/);
  } finally {
    app.close();
  }
});

it('keeps new packages in dependency folders committed by the project', () => {
  const app = project();
  try {
    app.write('go.mod');
    app.write('vendor/modules.txt');
    app.write('api/vendor/composer/installed.json');
    app.write('.yarn/cache/old.zip', 'PK\0old');
    app.write('.yarn/unplugged/old/node_modules/old/index.js');
    app.write('ruby/vendor/cache/old.gem');
    app.write('web/node_modules/old/index.js');
    app.baseline();
    const additions = [
      '.yarn/unplugged/new/node_modules/new/index.js',
      'ruby/vendor/cache/new.gem',
      'web/node_modules/new/index.js',
      'vendor/github.com/mail/client.go',
      'vendor/cache/client.go',
      'api/vendor/bundle/client/src/Email.php',
      'api/vendor/mail/client/composer.json',
      'api/vendor/mail/client/src/Email.php',
    ];
    for (const path of additions) app.write(path);
    app.write('.yarn/cache/new.zip', 'PK\0new');
    app.write('.pnp.cjs', 'module.exports = ".yarn/cache/new.zip";');
    app.write('other/node_modules/untracked/index.js');
    app.git('add', 'api', '.yarn/unplugged');
    const { patch, stat, omitted } = app.capture();
    expect(omitted).toEqual([]);
    expect(patch).toContain(
      'Binary files /dev/null and b/.yarn/cache/new.zip differ',
    );
    expect(stat).toContain('.yarn/cache/new.zip');
    expect(patch).not.toContain('other/node_modules');
    for (const path of additions) expect(patch).toContain(`+++ b/${path}`);
  } finally {
    app.close();
  }
});

it('keeps new source alongside a mass rewrite of tracked vendor files', () => {
  const app = project();
  try {
    const files = Array.from({ length: 300 }, (_, i) => `vendor/lib/${i}.go`);
    for (const path of files) app.write(path, 'x'.repeat(8000));
    app.baseline();
    for (const path of files) app.write(path, 'y'.repeat(8000));
    app.write('internal/mail/own.go', 'z'.repeat(20_000));
    const { patch, omitted } = app.capture();
    expect(patch).toContain('+++ b/internal/mail/own.go');
    expect(omitted).toEqual(
      files
        .filter((path) => !patch.includes(`+++ b/${path}\n`))
        .sort()
        .map((path) => ({ path, bytes: 8000 })),
    );
  } finally {
    app.close();
  }
});
