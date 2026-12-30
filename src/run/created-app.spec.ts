/** ABOUTME: Runs the created-app module against real folders, through a sandbox that runs its commands on this machine. */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Sandbox } from '../sandbox/provider';
import {
  CREATED_APP_FILE_BYTES,
  createdAppCheck,
  createdAppServe,
  findCreatedApp,
  hidesBuildErrors,
} from './created-app';

let app: string;
beforeEach(() => {
  app = mkdtempSync(join(tmpdir(), 'created-app-'));
});
afterEach(() => rmSync(app, { recursive: true, force: true }));

/** Runs a command as the sandbox does, with `/work/app` standing for this test's folder. */
const run = (command: string) => {
  const { status, stdout, stderr } = spawnSync(
    'bash',
    ['-c', command.replaceAll('/work/app', app)],
    {
      encoding: 'utf8',
      cwd: app,
      env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: app },
    },
  );
  return { exitCode: status ?? -1, stdout, stderr };
};
const box = { exec: async (command: string) => run(command) } as Sandbox;

function write(files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), text);
  }
}

/** An app's manifest, and its framework installed: a binary that says where and how it was called. */
function install(
  dir: string,
  framework: string,
  packages: Record<string, string> = { [framework]: '1.0.0' },
  more: Record<string, string> = {},
) {
  const binary = `${dir}node_modules/.bin/${framework}`;
  write({
    [`${dir}package.json`]: JSON.stringify({
      dependencies: packages,
      scripts: { build: 'echo from the manifest', dev: 'echo no' },
    }),
    [binary]: `#!/bin/sh\necho "${framework} $* in $(basename "$PWD")"\n`,
    ...Object.fromEntries(
      Object.entries(more).map(([path, text]) => [dir + path, text]),
    ),
  });
  chmodSync(join(app, binary), 0o755);
}

describe('findCreatedApp', () => {
  it.each([
    ['next', { next: '16.0.0', react: '19.0.0' }, {}],
    // Its tests run on Vite.
    ['next', { next: '16.0.0', vite: '8.0.0' }, { 'vite.config.ts': '' }],
    ['astro', { astro: '7.0.0', vite: '8.0.0' }, { 'vite.config.ts': '' }],
    ['nuxt', { nuxt: '4.0.0', vite: '8.0.0' }, {}],
    ['vite', { vite: '8.0.0' }, { 'index.html': '' }],
    ['vite', { vite: '8.0.0' }, { 'vite.config.js': '' }],
  ])(
    'names the outer framework, %s, of %j',
    async (framework, packages, more) => {
      install('', framework, packages, more);
      expect(await findCreatedApp(box, ['package.json'])).toEqual({
        dir: '.',
        framework,
      });
    },
  );

  it('finds an app two folders down beside packages that are not apps', async () => {
    install('apps/web/', 'next');
    write({
      'package.json': '{"devDependencies":{"turbo":"2.0.0"}}',
      'packages/api/package.json':
        '{"dependencies":{"express":"5.0.0"},"devDependencies":{"vite":"8.0.0"}}',
    });
    expect(
      await findCreatedApp(box, [
        'README.md',
        'apps/web/package.json',
        'old/package.json',
        'package.json',
        'packages/api/package.json',
      ]),
    ).toEqual({ dir: 'apps/web', framework: 'next' });
  });

  it.each<[string, () => string[]]>([
    ['nothing with a manifest', () => (write({ 'main.py': '' }), ['main.py'])],
    [
      'two apps',
      () => {
        install('one/', 'next');
        install('two/', 'astro');
        return ['one/package.json', 'two/package.json'];
      },
    ],
    [
      'an app beside another that is not installed',
      () => {
        install('one/', 'next');
        write({ 'two/package.json': '{"dependencies":{"next":"16.0.0"}}' });
        return ['one/package.json', 'two/package.json'];
      },
    ],
    [
      'an app beside a manifest that cannot be read',
      () => {
        install('one/', 'next');
        write({ 'two/package.json': '{"dependencies":' });
        return ['one/package.json', 'two/package.json'];
      },
    ],
    [
      'an app that is not installed',
      () => {
        write({ 'package.json': '{"dependencies":{"next":"16.0.0"}}' });
        return ['package.json'];
      },
    ],
    [
      'an app three folders down',
      () => (install('a/b/c/', 'next'), ['a/b/c/package.json']),
    ],
    [
      'a framework only named in a script and a peer',
      () => {
        write({
          'package.json':
            '{"scripts":{"build":"next build"},"peerDependencies":{"next":"16.0.0"}}',
          'node_modules/.bin/next': '',
        });
        return ['package.json'];
      },
    ],
    [
      'an app that another tool builds on Vite',
      () => {
        install(
          '',
          'vite',
          { vite: '8.0.0', '@react-router/dev': '8.0.0' },
          { 'vite.config.ts': '' },
        );
        return ['package.json'];
      },
    ],
    [
      'one manifest with two outer frameworks',
      () => {
        install('', 'next', { next: '16.0.0', astro: '7.0.0' });
        return ['package.json'];
      },
    ],
    [
      'a manifest too large to be one',
      () => {
        install('', 'next', { next: 'x'.repeat(CREATED_APP_FILE_BYTES) });
        return ['package.json'];
      },
    ],
    [
      'an app behind a symlink',
      () => {
        install('real/', 'next');
        symlinkSync('real', join(app, 'link'));
        return ['link/package.json'];
      },
    ],
    [
      'a manifest that is a symlink',
      () => {
        install('', 'next');
        mkdirSync(join(app, 'web'));
        symlinkSync('../package.json', join(app, 'web/package.json'));
        return ['web/package.json'];
      },
    ],
    [
      'a path out of the folder',
      () => (install('', 'next'), ['package.json', '../package.json']),
    ],
    [
      'an absolute path',
      () => (install('', 'next'), ['package.json', '/etc/package.json']),
    ],
  ])('finds no build in %s', async (_, make) => {
    expect(await findCreatedApp(box, make())).toBe('no_build');
  });

  it('says nothing about the work when the sandbox does not answer', async () => {
    install('', 'next');
    const silent: Sandbox = {
      ...box,
      exec: async () => ({ exitCode: -1, stdout: '', stderr: '' }),
    };
    await expect(findCreatedApp(silent, ['package.json'])).rejects.toThrow();
  });
});

describe('the build check and the dev server', () => {
  it("run the framework's own binary in a folder no shell reads", async () => {
    const dir = `-it's "$(touch hacked)" & co`;
    install(`${dir}/`, 'next');
    const created = await findCreatedApp(box, [`${dir}/package.json`]);
    if (created === 'no_build') throw new Error('no app');
    const { steps } = createdAppCheck(created);
    expect(steps.map(({ command }) => run(command))).toEqual([
      { exitCode: 0, stdout: `next build in ${dir}\n`, stderr: '' },
    ]);
    expect(run(createdAppServe(created, 3999)).stdout).toBe(
      `next dev -p 3999 in ${dir}\n`,
    );
    expect(run('ls').stdout).toBe(`${dir}\n`);
  });

  it('fail when the build does or its binary has gone', () => {
    const [step] = createdAppCheck({ dir: 'web', framework: 'vite' }).steps;
    write({ 'web/package.json': '{}' });
    expect(run(step!.command).exitCode).not.toBe(0);
    install('web/', 'vite');
    run(`printf '#!/bin/sh\\nexit 1\\n' > web/node_modules/.bin/vite`);
    expect(run(step!.command).exitCode).toBe(1);
  });
});

describe('hidesBuildErrors', () => {
  const next = { dir: 'web', framework: 'next' } as const;

  it.each([
    ['export default { typescript: { ignoreBuildErrors: true } }', true],
    ['export default { "typescript": { "ignoreBuildErrors": !0 } }', true],
    ['config.eslint.ignoreDuringBuilds = true', true],
    ['export default { typescript: { ignoreBuildErrors: false } }', false],
    ['export default { "eslint": { "ignoreDuringBuilds": false } }', false],
    [
      'export default { /* ignoreBuildErrors: true */ poweredByHeader: true }',
      false,
    ],
    ['export default {\n  // ignoreDuringBuilds: true,\n}', false],
  ])('reads %s', async (config, hides) => {
    write({ 'web/next.config.ts': config });
    expect(await hidesBuildErrors(box, next)).toBe(hides);
  });

  it('takes a config it cannot read for one that does', async () => {
    write({ 'base.js': 'module.exports = {}', 'web/package.json': '{}' });
    expect(await hidesBuildErrors(box, next)).toBe(false);
    symlinkSync('../base.js', join(app, 'web/next.config.js'));
    expect(await hidesBuildErrors(box, next)).toBe(true);
  });

  it('asks only of Next.js, whose build the settings are', async () => {
    write({
      'web/next.config.js':
        'module.exports = { typescript: { ignoreBuildErrors: true } }',
    });
    expect(await hidesBuildErrors(box, { ...next, framework: 'astro' })).toBe(
      false,
    );
  });
});
