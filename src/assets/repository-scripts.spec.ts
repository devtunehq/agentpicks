/** ABOUTME: Run a repository's make-env.sh in a temporary folder and capture what an agent then adds. */
import { execFileSync } from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expect, it } from 'vitest';

import { packEntries } from '../locks/locked-files';
import { CAPTURE_CHANGE_SH } from './capture-change';
import { buildRepositoryMakeEnvScript } from './repository-scripts';

it("captures packages an agent adds to a committed dependency folder, not the install's", () => {
  const root = mkdtempSync(join(tmpdir(), 'agentpicks-repository-'));
  const app = join(root, 'work/app');
  const assets = join(root, 'assets');
  const bin = join(root, 'bin');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    BASE: 'HEAD',
    OUT: join(assets, 'out'),
  };
  const bash = (command: string, cwd: string) =>
    execFileSync('bash', ['-c', command], { cwd, env, stdio: 'pipe' });
  try {
    mkdirSync(env.OUT, { recursive: true });
    mkdirSync(bin);
    // Installs packages whose own .gitignore keeps every file, as tailwindcss's stubs do, and a
    // linked one, as npm does for a workspace.
    writeFileSync(
      join(bin, 'npm'),
      `#!/bin/sh
cd 'action [v1]/node_modules' && mkdir -p dep @scope/dep && echo installed > café.js
ln -s ../dep @scope/linked
echo '!*' | tee dep/.gitignore > @scope/dep/.gitignore
`,
      { mode: 0o755 },
    );
    writeFileSync(
      join(assets, 'repository.tsv'),
      packEntries(
        [
          'action [v1]/node_modules/old/index.js',
          'tools/node_modules/.keep',
          'src/index.js',
        ].map((path) => ({
          path,
          kind: 'file',
          executable: false,
          text: 'old\n',
        })),
      ),
    );
    bash(
      buildRepositoryMakeEnvScript({ node: 'npm', python: null, ruby: null })
        .replaceAll('/work', join(root, 'work'))
        .replaceAll('/opt/agent-picks', assets),
      root,
    );
    for (const path of [
      'action [v1]/node_modules/new/index.js',
      'action [v1]/node_modules/new/node_modules/nested/index.js',
      'action [v1]/node_modules/@scope/new/index.js',
      'node_modules/installed/index.js',
      'tools/node_modules/installed/index.js',
      '.venv/lib/installed.py',
      'src/new.js',
    ]) {
      mkdirSync(dirname(join(app, path)), { recursive: true });
      writeFileSync(join(app, path), 'new\n');
    }
    bash(CAPTURE_CHANGE_SH, app);
    expect(
      [
        ...readFileSync(join(env.OUT, 'diff.patch'), 'utf8').matchAll(
          /^\+\+\+ (.*?)\t?$/gm,
        ),
      ].map((match) => match[1]),
    ).toEqual([
      'b/action [v1]/node_modules/@scope/new/index.js',
      'b/action [v1]/node_modules/new/index.js',
      'b/action [v1]/node_modules/new/node_modules/nested/index.js',
      'b/src/new.js',
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
