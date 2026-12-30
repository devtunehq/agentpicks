/**
 * ABOUTME: What the check of an app that started empty reads of each kind of work an agent leaves: the host's decision
 * and the check's own scripts, run on this machine against real folders. Also who gets that check: a test app that
 * starts empty, whatever its slug, for a job with no command of its own, and never a customer's repository.
 */
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { successCheckAssets } from '../assets/success-check';
import { checkedWork, CREATED_WORK_ENV } from '../catalogue/created-work';
import {
  type EnvironmentDefinition,
  ENVIRONMENTS,
  findEnvironment,
} from '../catalogue/environments';
import { CREATED_WORK_CHECK } from '../catalogue/success-checks';
import { CUSTOMER_REPOSITORY_ENVIRONMENT } from '../cli/repository';
import type { Sandbox } from '../sandbox/provider';
import { readCreatedWork } from './created-work';
import {
  successCheckDefinition,
  successCheckOutcome,
  successCheckParts,
} from './success-check';

const root = mkdtempSync(join(tmpdir(), 'created-work-'));
const scripts = join(root, 'check');
beforeAll(() => {
  mkdirSync(scripts);
  for (const { path, content } of successCheckAssets(
    CREATED_WORK_CHECK,
    'after',
  ))
    if (basename(path).startsWith('created-work'))
      writeFileSync(join(scripts, basename(path)), content);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

function shell(app: string, command: string, env: NodeJS.ProcessEnv = {}) {
  const { status, stdout, stderr } = spawnSync(
    'bash',
    ['-c', command.replaceAll('/work/app', app)],
    {
      encoding: 'utf8',
      cwd: app,
      env: { NODE_ENV: 'test', PATH: process.env.PATH, HOME: app, ...env },
    },
  );
  return { exitCode: status ?? -1, stdout, stderr };
}

/** Reads the tree as the verifier does, once its packages are back: the host's decision, then the check's steps. */
async function read(files: Record<string, string>) {
  const app = mkdtempSync(join(root, 'app-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(app, path)), { recursive: true });
    writeFileSync(join(app, path), text);
    if (path.includes('/.bin/')) chmodSync(join(app, path), 0o755);
  }
  const box = {
    exec: async (command: string) => shell(app, command),
  } as Sandbox;
  const work = await readCreatedWork(box);
  if ('refused' in work) return { app, refused: work.refused };
  let output = '';
  let exitCode = 0;
  for (const { command } of CREATED_WORK_CHECK.steps) {
    const ran = shell(
      app,
      command.replaceAll('/opt/agent-picks/check', scripts),
      { [CREATED_WORK_ENV]: JSON.stringify(work.work) },
    );
    output += ran.stdout;
    exitCode = ran.exitCode;
    if (exitCode) break;
  }
  const definition = successCheckDefinition('empty', null);
  if (!definition) throw new Error('an empty folder has a check');
  const phase = (code: number) => ({
    result: {
      status: code ? ('failed' as const) : ('passed' as const),
      exitCode: code,
      durationMs: 1,
      hashes: {},
      ...(code ? { failedStep: 'other' as const } : {}),
    },
    outputTail: output,
    missingNames: [],
  });
  const { status } = successCheckOutcome({
    configured: true,
    ran: successCheckParts(definition),
    baseline: phase(0),
    after: phase(exitCode),
    change: { patch: '', whole: true },
    brandDomains: [],
  });
  return {
    app,
    status,
    exitCode,
    output,
    checked: checkedWork(output),
    declared: work.declared,
  };
}

const { stdout: python } = spawnSync(
  'python3',
  ['-I', '-c', 'import sys; print("python%d.%d" % sys.version_info[:2])'],
  { encoding: 'utf8' },
);
const sitePackages = `.venv/lib/${python.trim()}/site-packages`;
/** A Python package as pip leaves it in the project's environment. */
const installed = (name: string) => ({
  [`${sitePackages}/${name}/__init__.py`]: '',
  [`${sitePackages}/${name}-1.0.0.dist-info/METADATA`]: '',
});
const viteApp = (
  dir: string,
  build: string,
  config = 'export default {};',
) => ({
  [`${dir}package.json`]: '{"dependencies":{"vite":"8.0.0"}}',
  [`${dir}index.html`]: '<script type="module" src="/a.js"></script>',
  [`${dir}vite.config.js`]: config,
  [`${dir}node_modules/.bin/vite`]: `#!/bin/sh\n${build}\n`,
});

/** A Node package whose files outside its main one are loaded by their paths, as lodash's are. */
const lodash = {
  'node_modules/lodash/package.json': '{"name":"lodash","main":"lodash.js"}',
  'node_modules/lodash/lodash.js': 'module.exports = {};\n',
  'node_modules/lodash/get.js': 'module.exports = String;\n',
};

// The declared packages are read with pip's own grammar, which a machine's Python may not carry. CI's does.
const withoutPip =
  !process.env.CI &&
  spawnSync('python3', ['-I', '-c', 'import pip._vendor.packaging']).status !==
    0;

describe('the check of an app that started empty', () => {
  it.each([
    [
      'Python whose packages are installed',
      {
        'main.py': 'import json, modal\nimport lib\n',
        'lib.py': 'A = 1\n',
        ...installed('modal'),
      },
      'python',
    ],
    [
      'JavaScript and TypeScript whose packages are installed',
      {
        'index.mjs':
          "import ms from 'ms';\nimport { a } from './lib.ts';\nms(a);\n",
        'lib.ts': 'export const a: string = "1d";\n',
        'package.json': '{"dependencies":{"ms":"2.1.3"}}',
        'node_modules/ms/package.json': '{"name":"ms","main":"index.js"}',
        'node_modules/ms/index.js': 'module.exports = String;\n',
      },
      'javascript',
    ],
    [
      'both kinds of file',
      { 'main.py': 'import json\nprint(json)\n', 'a.cjs': "require('fs');\n" },
      'python_and_javascript',
    ],
    [
      'a Python file beside files that are no program',
      {
        'main.py': 'print(1)\n',
        'run.sh': 'python main.py\n',
        'schema.sql': 'select 1;\n',
        'page.html': '<p>Hi</p>\n',
        Dockerfile: 'FROM scratch\n',
      },
      'python',
    ],
    ['a web app that builds', viteApp('', 'echo built'), 'app'],
    ['a web app in a folder of its own', viteApp('shop/', 'echo built'), 'app'],
    [
      'a web app under a package.json that holds only scripts',
      {
        ...viteApp('web/', 'echo built'),
        'package.json': '{"private":true,"workspaces":["web"]}',
      },
      'app',
    ],
    [
      'an import the code goes on without',
      {
        'main.py':
          'try:\n    import rich\nexcept ImportError:\n    rich = None\nprint(rich)\n',
      },
      'python',
    ],
    [
      'a module Python makes as it loads',
      {
        'main.py':
          'import os.path\nfrom collections.abc import Iterable\nprint(os, Iterable)\n',
      },
      'python',
    ],
    [
      'the import its code falls back to',
      {
        'main.py':
          'try:\n    import psycopg\nexcept ImportError:\n    import psycopg2 as psycopg\nprint(psycopg)\n',
        ...installed('psycopg2'),
      },
      'python',
    ],
    [
      'imports for a type checker or another Python',
      {
        'main.py':
          'import sys\nfrom typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    import mypy_boto3\nif sys.version_info >= (3, 11):\n    import tomllib\nelse:\n    import tomli as tomllib\n',
      },
      'python',
    ],
    [
      'a Node package the code goes on without',
      {
        'a.cjs':
          "let color;\ntry { color = require('ms-easy'); } catch { color = null; }\n",
      },
      'javascript',
    ],
    [
      'files loaded as Node and a TypeScript loader each find them',
      {
        'a.cjs': "require('./lib');\nrequire('./data');\n",
        'lib/index.js': 'module.exports = 1;\n',
        'data.json': '{}',
        'b.mjs': "import './c.mjs';\n",
        'c.mjs': 'export {};\n',
        'd.ts': "import './e';\nimport './e.js';\n",
        'e.ts': 'export {};\n',
      },
      'javascript',
    ],
    [
      'a file of a package, by the name its kind of import takes',
      {
        'a.mjs': "import get from 'lodash/get.js';\nget(1);\n",
        'b.cjs': "require('lodash/get')(1);\n",
        ...lodash,
      },
      'javascript',
    ],
    [
      'a Node package a function gives up on without stopping',
      {
        'a.cjs':
          "function color() {\n  try { return require('ms-easy'); } catch { return null; }\n}\ncolor();\n",
      },
      'javascript',
    ],
    [
      'an import by a name made at runtime',
      { 'main.py': "import importlib\nimportlib.import_module('no_such')\n" },
      'python',
    ],
  ])('passes %s', async (_, files, checked) => {
    const { app: _app, ...result } = await read(files);
    expect(result).toMatchObject({ status: 'passed', checked });
  });

  it.each([
    [
      'Python that does not compile',
      { 'main.py': 'def broken(:\n' },
      'main.py:1',
    ],
    ['JavaScript that does not parse', { 'a.mjs': 'const a = ;\n' }, 'a.mjs:1'],
    [
      'a Python package that is not installed',
      { 'main.py': 'import modal_easy_kit\n' },
      'modal_easy_kit',
    ],
    [
      'a Node package that is not installed',
      { 'a.mjs': "import 'ms-easy';\n" },
      'ms-easy',
    ],
    [
      'a file of its own that is gone',
      {
        'pkg/__init__.py': '',
        'pkg/main.py': 'from .gone import x\nprint(x)\n',
      },
      'gone',
    ],
    [
      'a package it stops without',
      {
        'main.py':
          "import sys\ntry:\n    import rich\nexcept ImportError:\n    sys.exit('install rich')\n",
      },
      'rich',
    ],
    [
      'a part of the standard library that does not exist',
      { 'main.py': 'import collections.nope\n' },
      'collections.nope',
    ],
    [
      'a fallback import that is not installed either',
      {
        'main.py':
          'try:\n    import psycopg\nexcept ImportError:\n    import psycopg2 as psycopg\n',
      },
      'psycopg2',
    ],
    [
      'an import only a type checker skips',
      {
        'main.py':
          'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    import foo\nelse:\n    import modal_easy_kit\n',
      },
      'modal_easy_kit',
    ],
    [
      'a Node package it exits without',
      {
        'a.cjs':
          "try { require('ms-easy'); } catch { console.error('install'); process.exit(1); }\n",
      },
      'ms-easy',
    ],
    [
      'a part of a shared namespace no installed package has',
      {
        'main.py': 'from google.cloud.storage import Client\n',
        [`${sitePackages}/google/cloud/logging/__init__.py`]: '',
      },
      'google.cloud.storage',
    ],
    [
      'a Node package named in backticks',
      { 'a.cjs': 'require(`missing-sdk`);\n' },
      'missing-sdk',
    ],
    ['nothing', {}, 'the agent wrote no code'],
    [
      'only notes and settings',
      {
        'README.md': '# Plan\n',
        '.gitignore': '.env\n',
        '.env.example': 'K=\n',
      },
      'the agent wrote no code',
    ],
    [
      'a Python file that does not compile, beside a Go program',
      { 'main.go': 'package main\n', 'helper.py': 'def x(:\n' },
      'helper.py:1',
    ],
    [
      'a web app that does not build',
      viteApp('', 'echo "a.js:1 bad"; exit 1'),
      'a.js:1 bad',
    ],
  ])('fails %s, and names it', async (_, files, named) => {
    const { status, output, checked } = await read(files);
    expect(status).toBe('failed');
    expect(output).toContain(named);
    expect(checked).toBeNull();
  });

  it.each([
    ['only a language it cannot read', { 'main.go': 'package main\n' }, 70],
    ['only a plain page', { 'index.html': '<h1>Hi</h1>\n' }, 70],
    [
      'a Go program beside a good Python file',
      { 'main.go': 'package main\n', 'tools/helper.py': 'print(1)\n' },
      70,
    ],
    [
      'a web app that builds beside a Go program',
      { ...viteApp('web/', 'true'), 'api/main.go': 'package main\n' },
      70,
    ],
    [
      'a web app beside a Python project',
      {
        ...viteApp('web/', 'true'),
        'api/main.py': 'print(1)\n',
        'api/requirements.txt': '',
      },
      71,
    ],
    [
      'two web apps',
      { ...viteApp('a/', 'true'), ...viteApp('b/', 'true') },
      71,
    ],
    [
      'a config that hides build errors',
      {
        'package.json': '{"dependencies":{"next":"16.5.3"}}',
        'next.config.ts':
          'export default { typescript: { ignoreBuildErrors: true } };',
        'node_modules/.bin/next': '#!/bin/sh\n',
      },
      72,
    ],
    [
      'an import the code may never reach',
      {
        'main.py':
          'def run():\n    import torch\n    return torch\nprint(run)\n',
      },
      73,
    ],
    [
      'an import under a test it cannot decide',
      {
        'main.py':
          "import platform\nif platform.system() == 'Darwin':\n    import rumps\n",
      },
      73,
    ],
    [
      'a folder of the agent’s named after a package that is not installed',
      { 'modal/app.py': 'import modal\napp = modal.App()\n' },
      73,
    ],
    [
      'a Node package with only its types installed',
      {
        'a.ts': "import x from 'node/fs';\nx();\n",
        'node_modules/@types/node/package.json': '{"name":"@types/node"}',
      },
      73,
    ],
    [
      'an import without the ending Node needs',
      { 'main.mjs': "import './build';\n", 'build.mjs': 'export {};\n' },
      73,
    ],
    [
      'an import of a folder, which Node loads only by require',
      {
        'package.json': '{"type":"module"}',
        'main.js': "import './lib';\n",
        'lib/index.js': 'export {};\n',
      },
      73,
    ],
    [
      'a file of a package that only require finds without its ending',
      { 'main.mjs': "import get from 'lodash/get';\nget(1);\n", ...lodash },
      73,
    ],
    [
      'a file of its own with only its types there',
      {
        'main.ts': "import helper from './helper';\nhelper();\n",
        'helper.d.ts': 'export default function helper(): void;\n',
      },
      73,
    ],
    [
      'a package with nothing to load at its root, or only types',
      {
        'main.ts':
          "import { Server } from 'sdk';\nimport { Merge } from 'types-only';\nnew Server(Merge);\n",
        'node_modules/sdk/package.json':
          '{"name":"sdk","exports":{"./server":"./server.js"}}',
        'node_modules/sdk/server.js': 'module.exports = {};\n',
        'node_modules/types-only/package.json':
          '{"name":"types-only","types":"index.d.ts"}',
        'node_modules/types-only/index.d.ts': 'export type Merge = 1;\n',
      },
      73,
    ],
    ...[
      'catch { process.exitCode = 1; }',
      'catch { process.env.STRICT && process.exit(1); }',
      "catch { console.log('skipped'); process.exit(0); }",
      'catch { fail(); }',
    ].map((handler): [string, Record<string, string>, number] => [
      `a missing package whose ${handler} may or may not stop the program`,
      {
        'main.cjs': `function fail() { process.exit(1); }\ntry { require('missing-sdk'); } ${handler}\n`,
      },
      73,
    ]),
    [
      'a missing package whose except may or may not stop the program',
      {
        'main.py':
          'import os, sys\ntry:\n    import missing_sdk\nexcept ImportError:\n    os.environ.get("STRICT") and sys.exit(1)\n',
      },
      73,
    ],
    ...[
      'def f():\n    from .gone import x\n',
      'def f():\n    import json.gone\n',
      'def f():\n    from . import gone\n',
      'for a in []:\n    import missing_sdk\n',
      'while False:\n    import missing_sdk\n',
      'match "local":\n    case "cloud":\n        import missing_sdk\n',
    ].map((code): [string, Record<string, string>, number] => [
      `a missing import that may never run, in ${JSON.stringify(code)},`,
      { 'pkg/__init__.py': '', 'pkg/main.py': code },
      73,
    ]),
    [
      'a web app beside a package of its own that its build leaves out',
      {
        ...viteApp('web/', 'echo built'),
        'api/package.json': '{"dependencies":{"express":"5.0.0"}}',
        'api/src/server.js': "import 'missing-sdk';\n",
      },
      71,
    ],
    [
      'a missing package loaded with import()',
      { 'main.mjs': "await import('missing-sdk');\n" },
      73,
    ],
    [
      'a missing package loaded only when a setting is on',
      { 'main.cjs': "process.env.USE_SDK && require('missing-sdk');\n" },
      73,
    ],
    [
      'a TypeScript file JavaScript loads as JavaScript',
      { 'main.mjs': "import './x.js';\n", 'x.ts': 'export {};\n' },
      73,
    ],
    [
      'a web framework it cannot build',
      {
        'package.json':
          '{"dependencies":{"@react-router/dev":"8.0.0","vite":"8.0.0"}}',
        'app/root.tsx': 'export default 1;\n',
      },
      74,
    ],
  ])('reads %s as Unmeasured, with why', async (_, files, exitCode) => {
    const { app: _app, ...result } = await read(files);
    expect(result).toMatchObject({ status: 'not_configured', exitCode });
  });

  it('runs none of the agent’s files, or of the packages it installed', async () => {
    const py = "open('MARK', 'w').close()\n";
    const js = "require('fs').writeFileSync('MARK', '');\n";
    const { app, status, output } = await read({
      'main.py': `${py}import helper, modal\n`,
      'helper.py': py,
      'json.py': py,
      'sitecustomize.py': py,
      'setup.py': py,
      'index.cjs': `${js}require('ms');\n`,
      'package.json': '{"scripts":{"build":"touch MARK"}}',
      ...installed('modal'),
      [`${sitePackages}/modal/__init__.py`]: py,
      'node_modules/ms/index.js': js,
    });
    expect({ status, output }).toMatchObject({ status: 'passed' });
    expect(existsSync(join(app, 'MARK'))).toBe(false);
  });

  it.skipIf(withoutPip)(
    'reads every requirements file, one that includes another too',
    async () => {
      const { declared } = await read({
        'main.py': 'print(1)\n',
        'requirements.txt': 'httpx>=0.27\n',
        'requirements-dev.txt': '-r requirements.txt\npytest>=8\n',
        'requirements/docs.txt': '-c ../requirements.txt\nmkdocs\n',
      });
      expect(declared?.map(({ name }) => name).sort()).toEqual([
        'httpx',
        'mkdocs',
        'pytest',
      ]);
    },
  );

  it.skipIf(withoutPip).each([
    ['requirements-dev.txt', '-r ../shared.txt\nrich\n'],
    ['requirements.txt', 'git+https://github.com/acme/pay\n'],
    ['requirements.txt', '--extra-index-url https://pkgs.example.com\nrich\n'],
    ['requirements.txt', 'rich @ https://example.com/rich.whl\n'],
    [
      'requirements-dev.txt',
      `six==1.17.0 --hash=sha256:${'0'.repeat(64)}\nrich\n`,
    ],
    [
      'pyproject.toml',
      '[project]\nname="a"\nversion="0"\ndependencies=["rich"]\n[tool.uv.sources]\nrich={git="https://github.com/a/b"}\n',
    ],
  ])(
    'refuses what pip can’t take from the public registry in %s',
    async (path, text) => {
      expect(
        await read({ 'main.py': 'import rich\n', [path]: text }),
      ).toHaveProperty('refused');
    },
  );
});

describe('who gets the check of an app that started empty', () => {
  const pinned = (over: object) => ({
    default: true,
    command: null,
    timeout: null,
    ...over,
  });

  it('is a job with no command, in any test app that starts empty', () => {
    const slug = 'empty-made-in-a-test';
    const environments = ENVIRONMENTS as EnvironmentDefinition[];
    environments.push({ ...findEnvironment('empty')!, slug });
    try {
      const definition = successCheckDefinition(slug, null);
      expect(definition).toMatchObject({ steps: CREATED_WORK_CHECK.steps });
      expect(definition).toEqual(successCheckDefinition('empty', null));
    } finally {
      environments.pop();
    }
  });

  it('is never a job whose own command checks it, nor one that turned the default off', () => {
    const own = successCheckDefinition(
      'empty',
      pinned({ command: 'npm test' }),
    );
    expect(own).toMatchObject({ steps: [], custom: { command: 'npm test' } });
    expect(own).toEqual(
      successCheckDefinition(
        'empty',
        pinned({ default: false, command: 'npm test' }),
      ),
    );
    expect(successCheckDefinition('empty', pinned({ default: false }))).toBe(
      false,
    );
  });

  it('is never a customer’s own repository', () => {
    expect(
      successCheckDefinition(CUSTOMER_REPOSITORY_ENVIRONMENT.slug, null),
    ).toBe(false);
    expect(CUSTOMER_REPOSITORY_ENVIRONMENT.projectState).not.toBe('empty');
  });
});
