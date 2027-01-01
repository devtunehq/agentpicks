/**
 * ABOUTME: Success check outcome reading, credential wall matching, custom command transitions,
 * sandbox phase reads, check definition pinning/digests, check_edited reporting, and `runVerifiedCheck`.
 */
import { describe, expect, it } from 'vitest';

import { PHASE_0_FAILED_CHECKS } from '../__fixtures__/success-check-cases';
import { checkDir } from '../assets/success-check';
import {
  CHECK_USER,
  DEPS_USER,
  manifestsPresentCommand,
  PREPARE_VERIFIER_COMMAND,
  RESULT_IS_ROOTS_COMMAND,
  STAGED_APP,
  VERIFIED_CHECK_COMMAND,
  VERIFY_ROOT,
} from '../assets/verifier-scripts';
import type { CheckPartStatus } from '../bundle/check-parts';
import { bundleCheckSchema } from '../bundle/schema';
import { CATEGORY_EARLY_STOP } from '../catalogue/early-stop.generated';
import { findEnvironment } from '../catalogue/environments';
import {
  CUSTOM_CHECK_LIMIT_SEC,
  DEFAULT_SUCCESS_CHECKS,
  defaultSuccessCheck,
} from '../catalogue/success-checks';
import { trackSandboxes } from '../cli/tracked-sandboxes';
import type {
  Sandbox,
  SandboxExecResult,
  SandboxProvider,
} from '../sandbox/provider';
import { isCredentialWall } from './credential-wall';
import { missingEnvironmentNames, missingValues } from './missing-values';
import { setupCommand, type SandboxRunJob } from './sandbox-run';
import { confirmedOutcome } from './second-go';
import {
  CHECK_STEP_OUTPUT_BYTES,
  type CheckPhaseRead,
  type SuccessCheckOutcome,
  checkOutputTail,
  readSuccessCheck,
  successCheckOutcome,
  successCheckRecord,
} from './success-check';
import {
  runValuesDigest,
  successCheckDefinition,
  successCheckDigest,
  successCheckParts,
} from './success-check-definition';
import { runVerifiedCheck, VERIFIER_UNMEASURED } from './verified-check';

type CheckCommandResult = CheckPhaseRead['result']['custom'];

const passed = (
  hashes: Record<string, string | null> = {},
  overrides: Partial<CheckPhaseRead> = {},
): CheckPhaseRead => ({
  result: { status: 'passed', exitCode: 0, durationMs: 9_336, hashes },
  outputTail: '',
  missingNames: [],
  ...overrides,
});

const failed = (
  output: string,
  failedStep: 'build' | 'other',
  refused: { host: string; status: number }[] = [],
): CheckPhaseRead => ({
  result: {
    status: 'failed',
    exitCode: 1,
    durationMs: 731,
    failedStep,
    refused,
  },
  outputTail: output,
  missingNames: [],
  failingStep: {
    ...missingValues(output),
    incomplete: false,
  },
});

const nodeError = (source: string, before: string, property: string) =>
  `/work/app/app.js:4\n${source}\n${' '.repeat(source.indexOf(before) + before.length)}^\n\nTypeError: Cannot read properties of undefined (reading '${property}')\n    at Object.<anonymous> (/work/app/app.js:4:41)`;

const outcome = (
  after: CheckPhaseRead | null,
  options: {
    baseline?: CheckPhaseRead | null;
    change?: string;
    whole?: boolean;
    brandDomains?: string[];
  } = {},
) =>
  successCheckOutcome({
    configured: true,
    baseline: options.baseline === undefined ? passed() : options.baseline,
    after,
    change: { patch: options.change ?? '', whole: options.whole ?? true },
    brandDomains: options.brandDomains ?? ['clerk.com'],
  });

const diff = (path: string, hunk: string) =>
  `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk}`;
const added = (path: string, lines: string[]) =>
  `diff --git a/${path} b/${path}\nnew file mode 100644\n--- /dev/null\n+++ b/${path}\n@@ -0,0 +1,${lines.length} @@\n${lines.map((l) => `+${l}`).join('\n')}\n`;
const pyKeyErr = (variable: string) =>
  `Traceback (most recent call last):\n  File "/work/app/main.py", line 3, in <module>\n    KEY = os.environ["${variable}"]\n  File "<frozen os>", line 716, in __getitem__\nKeyError: '${variable}'`;

describe('phase 0 regression set, credential walls, and diff references', () => {
  it.each(PHASE_0_FAILED_CHECKS)(
    'reads run $run as $label',
    ({ output, change, label, failureKind }) => {
      expect(outcome(failed(output, failureKind), { change })).toMatchObject({
        status: label,
        failureKind,
      });
    },
  );

  // Printed by next build 16.5, node 26, python 3.14 and ruby 3.4 for each app with no variable set.
  const nextBuild = (error: string, line: number, file = 'lib/tool.ts') =>
    `Error: Failed to collect configuration for /\n    at ignore-listed frames {\n  [cause]: ${error}\n      at module evaluation (${file}:${line}:9)\n      at module evaluation (.next/server/chunks/ssr/_15y9.js:1:8541)\n    1 | import { Tool } from "tool";\n  > ${line} |   code\n      |         ^\n}\n\n> Build error occurred\nError: Failed to collect page data for /\n    at /work/app/node_modules/next/dist/build/utils.js:911:15 {\n  type: 'Error'\n}\n`;
  const node = (error: string, line: number) =>
    `/work/app/node_modules/tool/index.cjs:511\n\tif (!key) throw new Error("x");\n\t                ^\n\n${error}\n    at new Tool (/work/app/node_modules/tool/index.cjs:511:25)\n    at Object.<anonymous> (/work/app/app.js:${line}:12)\n    at Module._compile (node:internal/modules/cjs/loader:1968:14)\n\nNode.js v26.14.0\n`;
  const python = (error: string, line: number) =>
    `Traceback (most recent call last):\n  File "<string>", line 1, in <module>\n    import main\n  File "/work/app/main.py", line ${line}, in <module>\n    db = create_client(\n  File "/work/app/.venv/lib/python3.14/site-packages/tool/client.py", line 38, in __init__\n    raise ToolException(f"{name} is required")\n${error}\n`;
  const ruby = (message: string, line: number) =>
    `/work/app/config/initializers/tool.rb:${line}:in '<top (required)>': ${message} (RuntimeError)\n\tfrom <internal:/usr/lib/ruby/3.4.0/rubygems/core_ext/kernel_require.rb>:136:in 'Kernel#require'\n`;
  const guard = [
    'if (!process.env.TOOL_API_KEY) {',
    '  throw new Error("x");',
    '}',
  ];

  it.each([
    [
      'a guard behind Next.js’s own error',
      nextBuild(
        'Error: TOOL_API_KEY is not set. Copy .env.example to .env.local and fill it in.',
        2,
      ),
      added('lib/tool.ts', guard),
    ],
    [
      'a guard that says where it looked',
      nextBuild('Error: TOOL_API_KEY is missing from the environment', 2),
      added('lib/tool.ts', guard),
    ],
    [
      'a guard that says it must be provided',
      nextBuild('Error: TOOL_API_KEY must be provided', 2),
      added('lib/tool.ts', guard),
    ],
    [
      'a guard that says what it is for',
      nextBuild('Error: TOOL_API_KEY is required to send email', 2),
      added('lib/tool.ts', guard),
    ],
    [
      'a guard that names several, after a label',
      nextBuild('Error: [tool] TOOL_URL and TOOL_API_KEY are required', 2),
      added('lib/tool.ts', [...guard, 'process.env.TOOL_URL;']),
    ],
    [
      'a guard that ends on the name',
      nextBuild('Error: Environment variable not found: TOOL_API_KEY', 2),
      added('lib/tool.ts', guard),
    ],
    [
      'a guard that opens on Missing',
      nextBuild('Error: Missing TOOL_API_KEY environment variable', 2),
      added('lib/tool.ts', guard),
    ],
    [
      'a guard that says what to set',
      nextBuild('Error: Please set TOOL_API_KEY and restart the server', 2),
      added('lib/tool.ts', guard),
    ],
    [
      'a Ruby guard',
      ruby('Missing TOOL_API_KEY', 1),
      added('config/initializers/tool.rb', [
        'raise "Missing TOOL_API_KEY" unless ENV["TOOL_API_KEY"]',
      ]),
    ],
    [
      'a library that names several variables',
      nextBuild(
        'Error: Missing credentials. Please pass an `apiKey`, or set the `TOOL_API_KEY` or `TOOL_ADMIN_KEY` environment variable.',
        2,
      ),
      added('.env.example', ['TOOL_API_KEY=']),
    ],
    [
      'a library given the variable',
      nextBuild('Error: Missing API key. Pass it to the constructor', 2),
      added('lib/tool.ts', [
        'import { Tool } from "tool";',
        'export const tool = new Tool(process.env.TOOL_API_KEY);',
      ]),
    ],
    [
      'a library given it through a constant',
      nextBuild('Error: Neither apiKey nor config.authenticator provided', 3),
      added('lib/tool.ts', [
        'import { Tool } from "tool";',
        'const apiKey = process.env.TOOL_API_KEY?.trim();',
        'export const tool = new Tool(apiKey);',
      ]),
    ],
    [
      'a property read off it',
      nextBuild(
        "TypeError: Cannot read properties of undefined (reading 'trim')",
        1,
      ),
      added('lib/tool.ts', ['const key = process.env.TOOL_API_KEY!.trim();']),
    ],
    [
      'a Node library given it destructured',
      node('Error: Missing API key.', 2),
      added('app.js', [
        'const { TOOL_API_KEY } = process.env;',
        'const tool = new Tool(TOOL_API_KEY);',
      ]),
    ],
    [
      'a library given it under the name the app destructured it to',
      node('Error: Neither apiKey nor config.authenticator provided', 2),
      added('app.js', [
        'const { TOOL_API_KEY: apiKey } = process.env;',
        'const tool = new Tool(apiKey, { version: "1", retry: true });',
      ]),
    ],
    [
      'two pages that each lack one',
      `${nextBuild('Error: Missing API key.', 1).split('> Build')[0]}${nextBuild('Error: Missing TOOL_URL', 2)}`,
      added('lib/tool.ts', [
        'const tool = new Tool(process.env.TOOL_API_KEY);',
        'if (!process.env.TOOL_URL) throw new Error("Missing TOOL_URL");',
      ]),
    ],
    [
      'a library that wants two values and is given both',
      nextBuild('Error: Your project’s URL and API key are required!', 1),
      added('lib/tool.ts', [
        'const tool = new Tool(process.env.TOOL_URL, process.env.TOOL_API_KEY);',
      ]),
    ],
    [
      'a library that wants two values and is given each by its option',
      python('ValueError: URL and API key are required', 1),
      added('main.py', [
        'tool = Tool(url=os.getenv("TOOL_URL"), api_key=os.getenv("TOOL_TOKEN"))',
      ]),
    ],
    [
      'a library that wants two values and is given one of them written out',
      nextBuild('Error: Your project’s URL and API key are required!', 1),
      added('lib/tool.ts', [
        'const tool = new Tool("https://tool.dev", process.env.TOOL_API_KEY);',
      ]),
    ],
    [
      'a library given it destructured with an empty default',
      node('Error: Missing API key.', 2),
      added('app.js', [
        'const { TOOL_API_KEY = "" } = process.env;',
        'const tool = new Tool({ auth: { apiKey: TOOL_API_KEY } });',
      ]),
    ],
    [
      'a Python library given it on a later line',
      python('tool.client.ToolException: url is required', 2),
      added('main.py', [
        'import os',
        'db = create_client(',
        '    os.getenv("TOOL_URL"),',
        ')',
      ]),
    ],
  ])('reads %s as needs_key', (_, output, change) => {
    expect(outcome(failed(output, 'build'), { change }).status).toBe(
      'needs_key',
    );
  });

  it.each([
    [
      'a library given an empty literal beside the variable',
      nextBuild('Error: Missing API key.', 2),
      ['const key = process.env.TOOL_API_KEY;', 'const tool = new Tool("");'],
    ],
    [
      'a library given an empty literal and a use of the variable',
      nextBuild('Error: toolKey is required.', 1),
      ['const tool = new Tool("", { dev: process.env.TOOL_API_KEY !== "x" });'],
    ],
    [
      'a library given another object’s property of the variable’s name',
      nextBuild('Error: Neither apiKey nor config.authenticator provided', 3),
      [
        'const apiKey = process.env.TOOL_API_KEY;',
        'const config = {};',
        'const tool = new Tool(config.apiKey);',
      ],
    ],
    [
      'a library that lacks another option than the variable',
      nextBuild('Error: AppInfo.name is required', 1),
      [
        'const tool = new Tool(process.env.TOOL_API_KEY, { appInfo: { version: "1" } });',
      ],
    ],
    [
      'a library that lacks another argument than the variable',
      nextBuild('Error: toolUrl is required.', 2),
      [
        'const config = {};',
        'const tool = createTool(config.url, process.env.TOOL_API_KEY);',
      ],
    ],
    [
      'a library given another value of the same kind',
      nextBuild('Error: Missing API key.', 1),
      [
        'const tool = new Tool({ apiKey: config.key, adminKey: process.env.TOOL_API_KEY });',
      ],
    ],
    [
      'a property read off a parameter of the variable’s name',
      nextBuild(
        "TypeError: Cannot read properties of undefined (reading 'trim')",
        2,
      ),
      [
        'const key = process.env.TOOL_API_KEY;',
        'function normalize(key) { return key.trim(); }',
        'normalize({}.id);',
      ],
    ],
    [
      'a page that is broken beside one that lacks the variable',
      `${nextBuild("TypeError: Cannot read properties of undefined (reading 'map')", 1).split('> Build')[0]}${nextBuild('Error: Missing TOOL_API_KEY', 2)}`,
      ['const all = config.all.map(String);', 'process.env.TOOL_API_KEY;'],
    ],
    [
      'a page that lacks a value of its own beside one that lacks the variable',
      `${nextBuild('Error: Missing PRICE_ID', 1).split('> Build')[0]}${nextBuild('Error: Missing TOOL_API_KEY', 2)}`,
      ['if (!config.PRICE_ID) throw e;', 'process.env.TOOL_API_KEY;'],
    ],
    [
      'a library that wants two values and is given only one',
      nextBuild('Error: Your project’s URL and API key are required!', 1),
      [
        'const tool = new Tool(process.env.TOOL_URL, config.anon, { db: { schema: "public" } });',
      ],
    ],
    [
      'a library that wants two values and is given one that is called both',
      nextBuild('Error: API key and API secret are required', 1),
      ['const tool = new Tool(process.env.TOOL_API_KEY_SECRET);'],
    ],
    [
      'a library that wants two values and is given the other only for an option of an option',
      nextBuild('Error: Your project’s URL and API key are required!', 1),
      [
        'const tool = new Tool(process.env.TOOL_URL, config.anon, { auth: { storageKey: process.env.TOOL_STORAGE_KEY } });',
      ],
    ],
    [
      'a library that wants two values and is given another string by its name',
      nextBuild('Error: URL and API key are required', 1),
      [
        'const tool = new Tool(process.env.TOOL_URL, { "region": "us-east-1" });',
      ],
    ],
    [
      'a library that wants two values and is given one object instead',
      nextBuild('Error: Your project’s URL and API key are required!', 1),
      [
        'const tool = new Tool({ url: process.env.TOOL_URL, key: process.env.TOOL_API_KEY });',
      ],
    ],
    [
      'a guard that names the variable beside an option of the app’s own',
      nextBuild('Error: Missing TOOL_API_KEY, model', 1),
      ['if (!config.model || !process.env.TOOL_API_KEY) stop();'],
    ],
    [
      'a guard that says what the variable must be',
      nextBuild('Error: TOOL_PORT is required to be a number', 2),
      ['const port = Number(process.env.TOOL_PORT);', 'if (!port) stop();'],
    ],
    [
      'a guard that names the variable beside a value of the app’s own',
      nextBuild('Error: Missing PRICE_ID and TOOL_API_KEY', 1),
      ['if (!config.PRICE_ID || !process.env.TOOL_API_KEY) stop();'],
    ],
    [
      'a library given an option of the variable’s name',
      nextBuild('Error: Missing API key.', 4),
      [
        'const apiKey = process.env.TOOL_API_KEY;',
        'function make(options) {',
        '  const { apiKey } = options;',
        '  return new Tool(apiKey);',
        '}',
      ],
    ],
    [
      'a library given the variable only in an option of an option',
      nextBuild('Error: toolKey is required.', 1),
      [
        'createTool(config.anon, { auth: { storageKey: process.env.TOOL_STORAGE_KEY } });',
      ],
    ],
    [
      'a call written with too few arguments',
      nextBuild("TypeError: join() missing 1 required argument: 'url'", 1),
      ['const url = join(process.env.TOOL_API_KEY);'],
    ],
    [
      'a property read off something else',
      nextBuild(
        "TypeError: Cannot read properties of undefined (reading 'trim')",
        1,
      ),
      ['const all = [process.env.TOOL_API_KEY?.trim(), config.id.trim()];'],
    ],
    [
      'an error in a file of the same name elsewhere',
      nextBuild('Error: Missing API key.', 1, 'src/lib/tool.ts'),
      ['const tool = new Tool(process.env.TOOL_API_KEY);'],
    ],
    [
      'the app’s own check of another value',
      nextBuild('Error: title is required', 2),
      [
        'const id = process.env.TOOL_API_KEY ?? "none";',
        'if (id) throw new Error("title is required");',
      ],
    ],
    [
      'a different error after the missing key',
      `${nextBuild('Error: Missing TOOL_API_KEY', 1)}Error: Route "/": uncached data\n`,
      ['const key = process.env.TOOL_API_KEY;'],
    ],
  ])('keeps %s failed', (_, output, lines) => {
    expect(
      outcome(failed(output, 'build'), {
        change: added('lib/tool.ts', lines),
      }).status,
    ).toBe('failed');
  });

  it('names nothing asked for that only a change could show is an environment variable', () => {
    const output = 'Error: Missing PRIMARY_KEY';
    expect(missingEnvironmentNames(output)).toEqual([]);
    expect(missingValues(output).missingNames).toEqual(['PRIMARY_KEY']);
  });

  it('reads the longest output a step keeps without stalling, whatever is in it', () => {
    const size = 256_000;
    const started = performance.now();
    for (const line of [
      `Error: ${'no '.repeat(size / 3)}`,
      `Error: ${' '.repeat(size)}missing`,
      `Error: Missing ${'A_'.repeat(size / 2)}`,
      `    at ${'a:1'.repeat(size / 3)}`,
      '    at a (b:1:1)\n'.repeat(size / 17),
    ])
      missingValues(`Error: Missing API key.\n${line}`);
    missingValues(
      `${'\n'.repeat(size / 2)}${"KeyError: 'AAA'\n".repeat(size / 32)}`,
    );
    isCredentialWall({
      ...missingValues(node('Error: Missing API key.', 1)),
      change: added('app.js', [
        'new Tool(',
        ...Array.from({ length: 18 }, () => 'a,'.repeat(990)),
        ')',
        ...Array.from({ length: 10_000 }, () => 'a = b;'),
      ]),
      refused: [],
      brandDomains: [],
    });
    expect(performance.now() - started).toBeLessThan(3000);
  });

  it('matches proxy 401/403 brand walls, runtime missing-env shapes, and added diff reads', () => {
    const build = PHASE_0_FAILED_CHECKS.find((c) => c.label === 'failed')!;
    for (const [host, status, expected] of [
      ['api.clerk.com', 401, 'needs_key'],
      ['clerk.com', 403, 'needs_key'],
      ['api.github.com', 401, 'failed'],
      ['notclerk.com', 401, 'failed'],
      ['api.clerk.com', 404, 'failed'],
    ] as const) {
      expect(
        outcome(failed(build.output, 'build', [{ host, status }]), {
          change: build.change,
        }).status,
      ).toBe(expected);
    }

    for (const [output, names] of [
      [
        nodeError(
          'const key = process.env.STRIPE_SECRET_KEY.trim();',
          'process.env.STRIPE_SECRET_KEY.',
          'trim',
        ),
        ['STRIPE_SECRET_KEY'],
      ],
      [
        nodeError(
          "const n = process.env['STRIPE_SECRET_KEY'].length;",
          "process.env['STRIPE_SECRET_KEY'].",
          'length',
        ),
        ['STRIPE_SECRET_KEY'],
      ],
      [
        `config/initializers/resend.rb:1:in 'ENV.fetch': key not found: "RESEND_API_KEY" (KeyError)`,
        ['RESEND_API_KEY'],
      ],
      [
        'Error: Missing environment variable SENTRY_DSN\n    at loadConfig (/work/app/lib/env.js:9:11)',
        ['SENTRY_DSN'],
      ],
      [
        'Error: The RESEND_API_KEY API key is not set. Pass it to new Resend().',
        ['RESEND_API_KEY'],
      ],
      [
        'Error: environment variable SERVICE_API_KEY is required',
        ['SERVICE_API_KEY'],
      ],
      [
        'Error: required environment variable process.env.SERVICE_TOKEN is not set\n    at boot (/work/app/server.js:4:9)',
        ['SERVICE_TOKEN'],
      ],
      [
        'Error: Missing environment variable SENTRY_DSN\n    at render (.next/server/app.js:1:9)\nExport encountered an error on /page: /, exiting the build.\n ⨯ Next.js build worker exited with code: 1 and signal: null',
        ['SENTRY_DSN'],
      ],
    ] as [string, string[]][])
      expect(missingEnvironmentNames(output), output).toEqual(names);

    const unrelatedNode = nodeError(
      "const secret = process.env.SESSION_SECRET || 'dev'; const id = user.id;",
      'user.',
      'id',
    );
    const pyOtherDict = `Traceback (most recent call last):\n  File "/work/app/config.py", line 6, in load\n    return {"secret": defaults["SESSION_SECRET"]}\nKeyError: 'SESSION_SECRET'`;
    const tsUndef = `$ npm run build\nFailed to compile.\n./lib/clerk.ts:3:7\nType error: Type 'string | undefined' is not assignable to type 'string'.\n> 3 | const secretKey: string = process.env.CLERK_SECRET_KEY;\n`;
    for (const output of [
      unrelatedNode,
      nodeError(
        'const secret = process.env.SESSION_SECRET || "not configured"; const id = user.id;',
        'user.',
        'id',
      ),
      pyOtherDict,
      tsUndef,
      "const key = process.env.SESSION_SECRET.trim();\nTypeError: Cannot read properties of undefined (reading 'trim')",
      'warn - Environment variable SENTRY_DSN is not set\nType error: x',
      'Warning: the SENTRY_AUTH_TOKEN token is missing\nType error: x',
      'Error: Environment variable SERVICE_API_KEY is not required\nType error: x',
      "Error: environment variable SERVICE_API_KEY isn't required\nType error: x",
      'Error: the SENTRY_DSN secret is optional and missing\nType error: x',
      'Error: SENTRY_DSN is set but the SENTRY_AUTH_TOKEN token is missing',
      'Error: Invalid SENTRY_DSN secret: must be HTTPS URL',
      'Error: the SESSION_SECRET secret is not empty',
      'Error: environment variable SESSION_SECRET is not unset',
      'Error: Invalid AUTH_CALLBACK_URL: CSRF token is missing',
      'Error: Missing environment variable SENTRY_DSN\n./app/page.tsx:3:7\nType error: Property "id" does not exist.',
      `${pyKeyErr('SESSION_SECRET')}\nsrc/app.ts:3:7 - error TS2339: Property 'id' does not exist.`,
      '> 4 |   if (!process.env.SERVICE_TOKEN) throw new Error("token not set")\nError: build failed',
    ])
      expect(missingEnvironmentNames(output), output).toEqual([]);

    const pyOut = pyKeyErr('SESSION_SECRET');
    for (const [path, line] of [
      ['app.ts', 'const s = process.env.SESSION_SECRET;'],
      ['app.ts', 'const s = process.env["SESSION_SECRET"];'],
      ['app.ts', 'const s = import.meta.env.SESSION_SECRET;'],
      ['app.ts', 'const { PORT, SESSION_SECRET: secret } = process.env;'],
      ['worker.ts', 'const s = c.env.SESSION_SECRET;'],
      ['deno.ts', 'const s = Deno.env.get("SESSION_SECRET");'],
      [
        'hooks.server.js',
        "import { SESSION_SECRET } from '$env/static/private';",
      ],
      ['app/main.py', 'secret = os.environ["SESSION_SECRET"]'],
      ['app/main.py', 'secret = os.environ.get("SESSION_SECRET")'],
      ['app/main.py', 'secret = os.getenv("SESSION_SECRET")'],
      ['config/app.rb', 'SECRET = ENV["SESSION_SECRET"]'],
      ['config/app.rb', 'SECRET = ENV.fetch("SESSION_SECRET")'],
      ['main.go', 'secret := os.Getenv("SESSION_SECRET")'],
      ['main.go', 'secret, ok := os.LookupEnv("SESSION_SECRET")'],
      ['App.java', 'String secret = System.getenv("SESSION_SECRET");'],
      ['main.rs', 'let secret = std::env::var("SESSION_SECRET")?;'],
      ['main.rs', 'const SECRET: &str = env!("SESSION_SECRET");'],
      ['index.php', "$secret = getenv('SESSION_SECRET');"],
      ['index.php', "$secret = $_ENV['SESSION_SECRET'];"],
      ['config/app.php', "'secret' => env('SESSION_SECRET'),"],
      ['config/runtime.exs', 'secret = System.get_env("SESSION_SECRET")'],
      ['config/runtime.exs', 'secret = System.fetch_env!("SESSION_SECRET")'],
      ['.env.example', 'SESSION_SECRET='],
    ] as const) {
      expect(
        outcome(failed(pyOut, 'other'), {
          change: diff(path, `@@ -0,0 +1 @@\n+${line}\n`),
        }).status,
        `${path}: ${line}`,
      ).toBe('needs_key');
    }

    for (const change of [
      diff(
        'config.py',
        '@@ -1,2 +1,1 @@\n-SESSION_SECRET = os.environ.get("SESSION_SECRET", "dev")\n import os\n',
      ),
      diff(
        'main.py',
        '@@ -2,3 +2,3 @@\n KEY = os.environ["SESSION_SECRET"]\n-a\n+b\n',
      ),
      diff('.env.example', '@@ -1 +0,0 @@\n-SESSION_SECRET=change-me\n'),
      diff('app.ts', '@@ -0,0 +1 @@\n+// TODO: SESSION_SECRET\n'),
      diff('app.ts', '@@ -0,0 +1 @@\n+const port = 3000; // SESSION_SECRET\n'),
      diff('.env.example', '@@ -0,0 +1 @@\n+# Optional: SESSION_SECRET=\n'),
      diff('.env.example', '@@ -0,0 +1 @@\n+SECRET_NOTE=SESSION_SECRET\n'),
      diff('app.ts', '@@ -0,0 +1 @@\n+const SESSION_SECRET = loadSecret();\n'),
      diff(
        'app.ts',
        '@@ -0,0 +1 @@\n+throw new Error("SESSION_SECRET is required");\n',
      ),
    ])
      expect(outcome(failed(pyOut, 'other'), { change }).status).toBe('failed');

    // Issue 6556: unset-var opening errors, multi-line destructuring, compiler quotes, writes vs reads
    const dbGuard = added('db/index.js', [
      'if (!process.env.DATABASE_URL) {',
      "  throw new Error('DATABASE_URL is not set. See .env.example.');",
      '}',
    ]);
    const dbUnset =
      "/work/app/db/index.js:2\n  throw new Error('DATABASE_URL is not set. See .env.example.');\n  ^\n\nError: DATABASE_URL is not set. See .env.example.\n    at Object.<anonymous> (/work/app/db/index.js:2:9)";
    expect(outcome(failed(dbUnset, 'other'), { change: dbGuard }).status).toBe(
      'needs_key',
    );
    expect(
      outcome(failed(dbUnset.replaceAll('\n', '\r\n'), 'other'), {
        change: dbGuard,
      }).status,
    ).toBe('needs_key');

    const smtpUnset =
      'Error: Missing environment variable SMTP_HOST\n    at Object.<anonymous> (/work/app/src/mail.js:9:9)';
    const spread = [
      'const {',
      '  SMTP_HOST,',
      '  SMTP_PORT,',
      '} = process.env',
    ];
    expect(
      outcome(failed(smtpUnset, 'other'), {
        change: added('src/mail.js', spread),
      }).status,
    ).toBe('needs_key');
    expect(
      outcome(failed(smtpUnset, 'other'), {
        change: diff(
          'src/mail.js',
          '@@ -1,3 +1,4 @@\n const {\n+  SMTP_HOST,\n   SMTP_PORT,\n } = process.env\n',
        ),
      }).status,
    ).toBe('failed');

    const missingTok =
      'Error: Missing environment variable SERVICE_TOKEN\n    at Object.<anonymous> (/work/app/src/index.js:1:9)';
    const tsChange = added('src/index.ts', [
      'const token = process.env.SERVICE_TOKEN;',
      "const message: 'Missing environment variable SERVICE_TOKEN' = 'other';",
    ]);
    expect(
      outcome(
        failed(
          `src/index.ts(2,7): error TS2322: Type '"other"' is not assignable to type '"Missing environment variable SERVICE_TOKEN"'.`,
          'other',
        ),
        { change: tsChange },
      ).status,
    ).toBe('failed');
    for (const [p, l] of [
      ['src/index.js', "process.env.SERVICE_TOKEN ??= 'dev';"],
      ['src/index.js', "process.env['SERVICE_TOKEN'] = 'test';"],
      ['src/index.js', 'delete process.env.SERVICE_TOKEN;'],
      ['tests/conftest.py', 'os.environ["SERVICE_TOKEN"] = "test"'],
      ['tests/conftest.py', 'del os.environ["SERVICE_TOKEN"]'],
      ['spec/spec_helper.rb', 'ENV["SERVICE_TOKEN"] ||= "test"'],
      ['tests/bootstrap.php', "$_ENV['SERVICE_TOKEN'] = 'test';"],
      ['tests/bootstrap.php', "unset($_ENV['SERVICE_TOKEN']);"],
    ])
      expect(
        outcome(failed(missingTok, 'other'), { change: added(p!, [l!]) })
          .status,
        l,
      ).toBe('failed');
    for (const [p, l] of [
      ['src/index.js', "if (process.env.SERVICE_TOKEN === 'x') start();"],
      ['src/index.js', 'const ok = process.env.SERVICE_TOKEN != null;'],
      ['src/index.js', 'tokens[process.env.SERVICE_TOKEN] = 1;'],
      ['src/index.js', "const [t = process.env['SERVICE_TOKEN']] = args;"],
      ['app/main.py', 'tokens[os.environ["SERVICE_TOKEN"]] = 1'],
      ['config/app.rb', 'TOKENS[ENV["SERVICE_TOKEN"]] = 1'],
      ['index.php', "$tokens[$_ENV['SERVICE_TOKEN']] = 1;"],
    ])
      expect(
        outcome(failed(missingTok, 'other'), { change: added(p!, [l!]) })
          .status,
        l,
      ).toBe('needs_key');

    // Incomplete output/diff tracking
    const wall = PHASE_0_FAILED_CHECKS.find((c) => c.label === 'needs_key')!;
    const inc: CheckPhaseRead = {
      ...failed(wall.output, 'other'),
      failingStep: { missingNames: [], incomplete: true },
    };
    expect(outcome(inc, { change: wall.change })).toMatchObject({
      status: 'failed',
      incomplete: 'output',
    });
    expect(
      outcome(failed(wall.output, 'other'), {
        change: wall.change,
        whole: false,
      }),
    ).toMatchObject({ status: 'failed', incomplete: 'change' });
    expect(
      outcome(
        {
          ...inc,
          result: {
            ...inc.result,
            refused: [{ host: 'api.clerk.com', status: 401 }],
          },
        },
        { change: wall.change },
      ),
    ).toMatchObject({ status: 'needs_key', incomplete: 'output' });
  });
});

describe('phase precedence, custom commands, sandbox reads, digests, and check_edited', () => {
  type Command = NonNullable<CheckCommandResult>;
  const ran = (
    read: CheckPhaseRead,
    command: Pick<Command, 'status' | 'exitCode'>,
    extra: Pick<CheckPhaseRead, 'customFailingStep'> & {
      customRefused?: { host: string; status: number }[];
    } = {},
  ): CheckPhaseRead => ({
    ...read,
    result: {
      ...read.result,
      custom: { durationMs: 1_200, outputStart: 12, ...command },
      ...(extra.customRefused ? { customRefused: extra.customRefused } : {}),
    },
    ...(extra.customFailingStep
      ? { customFailingStep: extra.customFailingStep }
      : {}),
  });
  const PASSED = { status: 'passed', exitCode: 0 } as const;
  const FAILED = { status: 'failed', exitCode: 1 } as const;
  const NOT_FOUND = { status: 'failed', exitCode: 127 } as const;
  const TIMED_OUT = { status: 'timed_out', exitCode: null } as const;
  const noNames = { missingNames: [], incomplete: false };
  const timedOut: CheckPhaseRead = {
    result: {
      status: 'timed_out',
      exitCode: null,
      durationMs: 300_000,
      failedStep: 'build',
    },
    outputTail: '',
    missingNames: [],
  };
  const readCustom = (
    after: CheckPhaseRead | null,
    baseline: CheckPhaseRead,
    options: { default?: boolean; change?: string } = {},
  ) =>
    successCheckOutcome({
      configured: true,
      ran: { default: options.default ?? true, custom: true },
      baseline,
      after,
      change: { patch: options.change ?? '', whole: true },
      brandDomains: ['clerk.com'],
    });

  it('handles base phase precedence and custom command transitions', () => {
    expect(
      successCheckOutcome({
        configured: false,
        baseline: null,
        after: null,
        change: { patch: '', whole: true },
        brandDomains: [],
      }).status,
    ).toBe('not_configured');
    expect(outcome(passed())).toMatchObject({
      status: 'passed',
      baselineStatus: 'passed',
      exitCode: 0,
      outputPhase: 'after',
    });
    for (const status of ['failed', 'timed_out'] as const)
      expect(
        outcome(passed(), {
          baseline: {
            result: { status, exitCode: status === 'failed' ? 1 : null },
            outputTail: '',
            missingNames: [],
          },
        }),
      ).toMatchObject({ status: 'baseline_failed', outputPhase: 'baseline' });
    expect(outcome(timedOut)).toMatchObject({
      status: 'timed_out',
      failureKind: null,
    });
    expect(outcome(null).status).toBe('error');
    expect(outcome(passed(), { baseline: null }).status).toBe('error');

    const states: [
      CheckPhaseRead,
      CheckPhaseRead,
      Partial<SuccessCheckOutcome>,
      [CheckPartStatus, CheckPartStatus],
    ][] = [
      [
        ran(passed(), PASSED),
        ran(failed('boom', 'build'), NOT_FOUND),
        {
          status: 'baseline_failed',
          baselineStatus: 'failed',
          customStatus: null,
          customBaselineStatus: 'not_found',
        },
        ['unmeasured', 'unmeasured'],
      ],
      [
        ran(passed(), FAILED),
        ran(timedOut, PASSED),
        { status: 'baseline_failed', baselineStatus: 'timed_out' },
        ['unmeasured', 'unmeasured'],
      ],
      [
        ran(passed(), NOT_FOUND),
        ran(passed(), FAILED),
        { status: 'not_configured', customStatus: 'not_found', exitCode: 127 },
        ['passed', 'unmeasured'],
      ],
      [
        ran(failed('boom', 'build'), NOT_FOUND),
        ran(passed(), PASSED),
        { status: 'not_configured', customStatus: 'not_found' },
        ['failed', 'unmeasured'],
      ],
      [
        ran(passed(), PASSED),
        ran(passed(), FAILED),
        {
          status: 'passed',
          customStatus: 'passed',
          customBaselineStatus: 'failed',
        },
        ['passed', 'passed'],
      ],
      [
        ran(passed(), FAILED, { customFailingStep: noNames }),
        ran(passed(), FAILED),
        { status: 'failed', customStatus: 'failed', failureKind: 'custom' },
        ['passed', 'failed'],
      ],
      [
        ran(failed('SyntaxError', 'build'), FAILED, {
          customFailingStep: noNames,
        }),
        ran(passed(), FAILED),
        { status: 'failed', customStatus: 'failed', failureKind: 'build' },
        ['failed', 'failed'],
      ],
      [
        ran(failed('SyntaxError', 'build'), FAILED, {
          customFailingStep: noNames,
          customRefused: [{ host: 'api.clerk.com', status: 401 }],
        }),
        ran(passed(), FAILED),
        { status: 'needs_key', customStatus: 'failed', failureKind: 'custom' },
        ['failed', 'needs_key'],
      ],
      [
        ran(passed(), TIMED_OUT),
        ran(passed(), PASSED),
        { status: 'timed_out', customStatus: 'timed_out', exitCode: null },
        ['passed', 'timed_out'],
      ],
      [
        ran(passed({ 'tsconfig.json': 'b' }), FAILED, {
          customFailingStep: noNames,
        }),
        ran(passed({ 'tsconfig.json': 'a' }), PASSED),
        { status: 'check_edited', customStatus: 'failed', failureKind: null },
        ['unmeasured', 'unmeasured'],
      ],
    ];
    for (const [
      after,
      base,
      expected,
      [defaultStatus, commandStatus],
    ] of states)
      expect(readCustom(after, base)).toMatchObject({
        ...expected,
        defaultStatus,
        commandStatus,
      });

    // Listed-file check_edited ahead of exit 127, deciding tail, refusal isolation, default-off
    const listedStatus = (changed: string, listed: string[]) =>
      successCheckOutcome({
        configured: true,
        ran: { default: true, custom: true, listed },
        baseline: ran(passed({ [changed]: 'a' }), PASSED),
        after: ran(passed({ [changed]: null }), NOT_FOUND),
        change: { patch: '', whole: true },
        brandDomains: [],
      }).status;
    expect(listedStatus('smoke.sh', ['smoke.sh'])).toBe('check_edited');
    expect(listedStatus('tsconfig.json', ['smoke.sh'])).toBe('not_configured');

    // A baseline from before the runner recorded guards: every edit counts, as it did.
    const guards = { 'tsconfig.json': { off: [], keeps: [] } };
    for (const [recorded, status] of [
      [{ guards }, 'passed'],
      [{}, 'check_edited'],
    ] as const) {
      const [was, now] = [
        passed({ 'tsconfig.json': 'a' }),
        passed({ 'tsconfig.json': 'b' }),
      ];
      expect(
        successCheckOutcome({
          configured: true,
          baseline: { ...was, result: { ...was.result, ...recorded } },
          after: { ...now, result: { ...now.result, guards } },
          change: { patch: '', whole: true },
          brandDomains: [],
        }).status,
      ).toBe(status);
    }

    const wall = { customRefused: [{ host: 'api.clerk.com', status: 401 }] };
    const failedDefault = failed('SyntaxError', 'build');
    const customWall = {
      ...ran(failedDefault, FAILED, { customFailingStep: noNames, ...wall }),
      outputTail: 'default output',
      customOutputTail: 'command output',
    };
    expect(
      checkOutputTail(readCustom(customWall, ran(passed(), FAILED)), {
        baseline: null,
        after: customWall,
      }),
    ).toBe('command output');
    const noCustomTail = { ...customWall, customOutputTail: undefined };
    expect(
      checkOutputTail(readCustom(noCustomTail, ran(passed(), FAILED)), {
        baseline: null,
        after: noCustomTail,
      }),
    ).toBeNull();
    expect(
      readCustom(
        ran(
          {
            ...passed(),
            result: {
              ...passed().result,
              refused: [{ host: 'api.clerk.com', status: 401 }],
            },
          },
          FAILED,
          { customFailingStep: noNames, customRefused: [] },
        ),
        passed(),
      ).status,
    ).toBe('failed');

    const empty: CheckPhaseRead = {
      result: {
        status: 'passed',
        exitCode: null,
        durationMs: null,
        hashes: {},
      },
      outputTail: '',
      missingNames: [],
    };
    expect(
      readCustom(
        ran(empty, FAILED, { customFailingStep: noNames }),
        ran(empty, PASSED),
        { default: false },
      ),
    ).toMatchObject({
      status: 'failed',
      baselineStatus: null,
      customStatus: 'failed',
      failureKind: 'custom',
    });
  });

  it('reads sandbox phases, enforces nonces, isolates failing steps, and pins digests/check_edited limits', async () => {
    const box = (files: Record<string, string>): Sandbox => ({
      id: 'sbx',
      writeFile: async () => {},
      readFile: async (p) => files[p] ?? null,
      async exec(command) {
        const path = /(\S+\.(?:log|jsonl))/.exec(command)?.[1];
        const text = (path && files[path]) || '';
        const from =
          /^wc -c < \S+ && tail -c \+(\d+) \S+ \| head -c (\d+)$/.exec(command);
        if (from) {
          const bytes = Buffer.from(text);
          const start = Number(from[1]) - 1;
          return {
            exitCode: 0,
            stdout: `${bytes.length}\n${bytes.subarray(start, start + Number(from[2])).toString()}`,
            stderr: '',
          };
        }
        return { exitCode: 0, stdout: text, stderr: '' };
      },
      spawn: async () => {},
      destroy: async () => {},
    });
    const custom = (status: string, exitCode: number | null) => ({
      status,
      exitCode,
      durationMs: 40,
      outputStart: '$ npm test\n'.length,
    });
    const afterFiles = (result: object) => ({
      '/opt/agent-picks/check/after/result.json': JSON.stringify(result),
      '/opt/agent-picks/check/after/output.log': 'default output',
      '/opt/agent-picks/check/after/custom.log':
        '$ npm test\nError: Missing environment variable CLERK_SECRET_KEY\n',
    });

    const p1 = await readSuccessCheck(
      box(
        afterFiles({
          status: 'passed',
          exitCode: 0,
          custom: custom('failed', 1),
        }),
      ),
      'after',
    );
    expect(p1).toMatchObject({
      outputTail: expect.stringContaining('CLERK_SECRET_KEY'),
      customFailingStep: {
        missingNames: ['CLERK_SECRET_KEY'],
        incomplete: false,
      },
    });
    const p2 = await readSuccessCheck(
      box(
        afterFiles({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
          custom: custom('failed', 1),
        }),
      ),
      'after',
    );
    expect(p2).toMatchObject({
      outputTail: 'default output',
      customOutputTail: expect.stringContaining('CLERK_SECRET_KEY'),
    });
    const p3 = await readSuccessCheck(
      box(
        afterFiles({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
          custom: custom('failed', 127),
        }),
      ),
      'after',
    );
    expect(p3!.outputTail).toContain('$ npm test');
    expect(p3).not.toHaveProperty('customFailingStep');

    // Nonces & unreadable results
    const withResult = (fields: object) =>
      box({
        '/opt/agent-picks/check/after/result.json': JSON.stringify({
          status: 'passed',
          exitCode: 0,
          hashes: {},
          ...fields,
        }),
      });
    expect(await readSuccessCheck(withResult({}), 'after', 'a1')).toBeNull();
    expect(
      await readSuccessCheck(withResult({ nonce: 'b2' }), 'after', 'a1'),
    ).toBeNull();
    expect(
      (await readSuccessCheck(withResult({ nonce: 'a1' }), 'after', 'a1'))
        ?.result,
    ).toMatchObject({ status: 'passed', nonce: 'a1' });
    expect(
      await readSuccessCheck(
        box({
          '/opt/agent-picks/check/after/result.json': '{"status":',
          '/opt/agent-picks/check/after/output.log': 'tail',
        }),
        'after',
      ),
    ).toMatchObject({
      result: { status: 'error', reason: 'unreadable result' },
      outputTail: 'tail',
    });

    // Failing step isolation & oversized step incomplete flag
    const passedStep =
      '$ npm run build\nError: Missing environment variable SENTRY_DSN\n';
    const failHead = '$ npm run typecheck\n';
    const isolated = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': JSON.stringify({
          status: 'failed',
          exitCode: 2,
          failedStep: 'typecheck',
          failedOutputStart: Buffer.byteLength(passedStep + failHead),
        }),
        '/opt/agent-picks/check/after/output.log': `${passedStep}${failHead}src/app.ts:3:7 - error TS2339\n`,
      }),
      'after',
    );
    expect(isolated!.failingStep).toEqual({
      missingNames: [],
      missing: [],
      incomplete: false,
    });
    const cut = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': JSON.stringify({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
        }),
        '/opt/agent-picks/check/after/output.log': `Error: Missing environment variable SENTRY_DSN\n${'x'.repeat(CHECK_STEP_OUTPUT_BYTES)}`,
      }),
      'after',
    );
    expect(cut!.failingStep).toEqual({ missingNames: [], incomplete: true });

    // Definition pinning, 0.15.0 digest compatibility, & check_edited bundle limits
    const steps = defaultSuccessCheck('nextjs')!.steps;
    const line = {
      host: 'api.acme.com',
      method: 'POST' as const,
      path_prefix: '/emails',
      status: '2xx' as const,
      counts: 'run' as const,
    };
    expect(
      successCheckDefinition('express', {
        default: false,
        command: 'npm test',
        timeout: CUSTOM_CHECK_LIMIT_SEC * 2,
      }),
    ).toMatchObject({
      steps: [],
      custom: { timeLimitSec: CUSTOM_CHECK_LIMIT_SEC },
    });
    const keyed = successCheckDigest(steps, 'npm test', {
      keys: ['B_KEY', 'A_KEY'],
      workingCall: line,
    });
    const reworded = { ...line, label: 'Reworded' };
    expect(
      successCheckDigest(steps, 'npm test', {
        keys: ['A_KEY', 'B_KEY'],
        workingCall: reworded,
      }),
    ).toBe(keyed);
    const v015Steps = [
      { kind: 'build' as const, command: 'npm run build' },
      { kind: 'typecheck' as const, command: 'npx tsc --noEmit' },
    ];
    expect(
      successCheckDigest(v015Steps, 'npm test', {
        keys: ['B_KEY', 'A_KEY'],
        workingCall: line,
      }),
    ).toBe('95e04cb4af0c51ea726b3ca4a6ee4b271213cec305bbbe4226ca28d27bcf86b0');
    expect(successCheckDigest(v015Steps, 'npm test', { keys: ['A_KEY'] })).toBe(
      '78d181613b312c7f4e697cddf9315be75f248f1b863ab3de28de2a1bfb2f5c11',
    );

    const files = Array.from(
      { length: 20 },
      (_, i) => `d${String(i).padStart(2, '0')}/${'x'.repeat(196)}`,
    );
    for (const slug of Object.keys(DEFAULT_SUCCESS_CHECKS)) {
      const def = successCheckDefinition(slug, {
        default: true,
        command: 'node smoke.js',
        timeout: null,
        files,
      });
      if (!def) throw new Error(`expected definition for ${slug}`);
      const hashes = (v: string) =>
        Object.fromEntries(
          def.dependsOn.map((d) => [d.key ? `${d.path}#${d.key}` : d.path, v]),
        );
      const ph = (v: string) =>
        passed(hashes(v), {
          result: {
            ...passed().result,
            hashes: hashes(v),
            custom: {
              status: 'passed',
              exitCode: 0,
              durationMs: 5,
              outputStart: 0,
            },
          },
        });
      const rec = successCheckRecord(
        def,
        successCheckOutcome({
          configured: true,
          ran: successCheckParts(def),
          baseline: ph('a'),
          after: ph('b'),
          change: { patch: '', whole: true },
          brandDomains: [],
        }),
      );
      expect(bundleCheckSchema.parse(rec).editedFiles).toEqual([
        ...new Set(def.dependsOn.map((d) => d.path)),
      ]);
    }
  });
});

describe('runVerifiedCheck', () => {
  const job: SandboxRunJob = {
    id: 'run-1',
    environment: findEnvironment('express')!,
    signals: { earlyStop: CATEGORY_EARLY_STOP['error-tracking']! },
    agent: 'claude_code',
    model: 'default',
    prompt: 'Add error tracking to this app with Sentry.',
    selfRun: true,
    agentInstalled: true,
  };
  const maybeDef = successCheckDefinition('express', null);
  if (!maybeDef) throw new Error('expected express definition');
  const definition = maybeDef;
  const LOCK = JSON.stringify({
    name: 'app',
    lockfileVersion: 3,
    packages: {
      '': { name: 'app', dependencies: { express: '^4.21.2' } },
      'node_modules/express': {
        version: '4.21.2',
        resolved: 'https://registry.npmjs.org/express/-/express-4.21.2.tgz',
      },
      'node_modules/esbuild': {
        version: '0.25.0',
        resolved: 'https://registry.npmjs.org/esbuild/-/esbuild-0.25.0.tgz',
        hasInstallScript: true,
      },
    },
  });
  const PASSED_JSON = JSON.stringify({
    status: 'passed',
    exitCode: 0,
    durationMs: 800,
    failedStep: null,
    hashes: {},
  });
  const ok = (stdout = ''): SandboxExecResult => ({
    exitCode: 0,
    stdout,
    stderr: '',
  });
  const exit = (exitCode: number): SandboxExecResult => ({
    exitCode,
    stdout: '',
    stderr: '',
  });
  type Answer = SandboxExecResult | Error | Promise<SandboxExecResult>;
  const label = (command: string) =>
    command === setupCommand(job)
      ? 'setup'
      : command === PREPARE_VERIFIER_COMMAND
        ? 'prepare'
        : command.includes(`cd ${STAGED_APP} `)
          ? 'import'
          : command === manifestsPresentCommand()
            ? 'manifests'
            : command.startsWith(`mkdir -m 700 /home/${DEPS_USER}`)
              ? 'reinstall'
              : command === VERIFIED_CHECK_COMMAND
                ? 'check'
                : 'other';

  function world({
    verifier = () => undefined,
    copy = true,
    lock = LOCK,
    createFails = false,
    destroyFails = false,
  }: {
    verifier?: (command: string) => Answer | undefined;
    copy?: boolean | Error | null;
    lock?: string;
    createFails?: boolean;
    destroyFails?: boolean;
  } = {}) {
    const events: string[] = [];
    const copies: { path: string; target: string; into: string }[] = [];
    const written: { box: string; path: string; content: string }[] = [];
    const live = new Set<string>();
    const checkEnv: (Record<string, string> | undefined)[] = [];
    const mkBox = (
      id: string,
      answer: (c: string) => Answer | undefined,
      files: Record<string, string>,
    ): Sandbox => {
      live.add(id);
      return {
        id,
        ...(id === 'agent' && copy !== null
          ? {
              async copyTreeTo(path, target, into) {
                events.push('agent: copy');
                copies.push({ path, target: target.id, into });
                if (copy instanceof Error) throw copy;
                return copy;
              },
            }
          : {}),
        async exec(command, options) {
          const tag = label(command);
          events.push(`${id}: ${tag}`);
          if (tag === 'check') checkEnv.push(options?.env);
          const answered = answer(command);
          if (answered instanceof Error) throw answered;
          return answered ?? ok();
        },
        spawn: async () => {},
        writeFile: async (path, content) =>
          void written.push({ box: id, path, content }),
        readFile: async (path) => files[path] ?? null,
        async destroy() {
          events.push(`${id}: destroy`);
          if (destroyFails && id === 'verifier')
            throw new Error('docker rm failed');
          live.delete(id);
        },
      };
    };
    const agentBox = mkBox('agent', () => undefined, {});
    const provider: SandboxProvider = {
      name: 'fake',
      async create() {
        events.push('create');
        if (createFails) throw new Error('docker run failed');
        return mkBox(
          'verifier',
          (c) =>
            verifier(c) ??
            (c === manifestsPresentCommand()
              ? ok('package.json\npackage-lock.json\n')
              : c === VERIFIED_CHECK_COMMAND
                ? ok(PASSED_JSON)
                : undefined),
          {
            '/work/app/package.json':
              '{"name":"app","dependencies":{"express":"^4.21.2"}}',
            '/work/app/package-lock.json': lock,
          },
        );
      },
      get: async () => null,
    };
    return { agentBox, provider, events, copies, written, live, checkEnv };
  }
  const runCheck = (w: ReturnType<typeof world>) =>
    runVerifiedCheck({
      agentBox: w.agentBox,
      provider: w.provider,
      job,
      definition,
    });

  it('runs verifier lifecycle, cleans up across failures, orders relay trust/route, and handles interrupts', async () => {
    const w = world();
    const okRun = await runCheck(w);
    expect(okRun.unmeasured).toBeNull();
    expect(okRun.read?.result.status).toBe('passed');
    expect(w.events.filter((e) => !e.endsWith(': other'))).toEqual([
      'create',
      'verifier: setup',
      'verifier: prepare',
      'agent: copy',
      'agent: destroy',
      'verifier: import',
      'verifier: manifests',
      'verifier: reinstall',
      'verifier: check',
      'verifier: destroy',
    ]);
    expect(w.live.size).toBe(0);
    expect(w.copies).toEqual([
      { path: '/work/app', target: 'verifier', into: VERIFY_ROOT },
    ]);
    expect(
      JSON.parse(
        w.written.find((f) => f.path === `${checkDir('after')}/check.json`)!
          .content,
      ).user,
    ).toBe(CHECK_USER);

    const nonRegistry = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'app' },
        'node_modules/left-pad': {
          version: '1.3.0',
          resolved: 'https://npm.example.com/left-pad/-/left-pad-1.3.0.tgz',
        },
      },
    });
    for (const [given, unmeasured, status] of [
      [{ copy: false }, VERIFIER_UNMEASURED.moved, null],
      [{ copy: new Error('gone') }, VERIFIER_UNMEASURED.moved, null],
      [{ copy: null }, VERIFIER_UNMEASURED.moved, null],
      [{ createFails: true }, VERIFIER_UNMEASURED.started, null],
      [
        { verifier: (c) => (label(c) === 'setup' ? exit(1) : undefined) },
        VERIFIER_UNMEASURED.started,
        null,
      ],
      [
        { verifier: (c) => (label(c) === 'import' ? exit(2) : undefined) },
        VERIFIER_UNMEASURED.moved,
        null,
      ],
      [
        { lock: nonRegistry },
        "left-pad in package-lock.json doesn't come from the public registry.",
        null,
      ],
      [
        { verifier: (c) => (label(c) === 'reinstall' ? exit(10) : undefined) },
        "reinstalling the agent's dependencies failed (npm ci).",
        null,
      ],
      [
        {
          verifier: (c) =>
            label(c) === 'check'
              ? ok(
                  JSON.stringify({
                    status: 'failed',
                    exitCode: 1,
                    failedStep: 'other',
                    failedOutputStart: null,
                  }),
                )
              : undefined,
        },
        null,
        'failed',
      ],
      [
        {
          verifier: (c) =>
            c === RESULT_IS_ROOTS_COMMAND ? exit(1) : undefined,
        },
        VERIFIER_UNMEASURED.open,
        null,
      ],
      [
        { verifier: (c) => (label(c) === 'check' ? ok('') : undefined) },
        null,
        null,
      ],
      [
        {
          verifier: (c) =>
            label(c) === 'check' ? new Error('gone') : undefined,
        },
        null,
        null,
      ],
    ] as [Parameters<typeof world>[0], string | null, string | null][]) {
      const fw = world(given);
      const res = await runCheck(fw);
      expect(res.unmeasured).toBe(unmeasured);
      expect(res.read?.result.status ?? null).toBe(status);
      expect(fw.events).toContain('agent: destroy');
      expect(fw.live.size).toBe(0);
    }

    for (const routes of [true, false]) {
      const rw = world();
      const res = await runVerifiedCheck({
        agentBox: rw.agentBox,
        provider: rw.provider,
        job,
        definition,
        values: { APP_ID: 'DEMO42' },
        relay: {
          keys: { ACME_API_KEY: 'sk_test_placeholder' },
          trust: async () => void rw.events.push('relay: trust'),
          async route() {
            rw.events.push('relay: route');
            if (!routes) throw new Error('no route');
          },
        },
      });
      const order = rw.events.filter((e) => !e.endsWith(': other'));
      expect(order.slice(0, 3)).toEqual([
        'create',
        'relay: trust',
        'verifier: setup',
      ]);
      expect(order.indexOf('relay: route')).toBeGreaterThan(
        Math.max(
          order.indexOf('agent: destroy'),
          order.indexOf('verifier: reinstall'),
        ),
      );
      if (routes) {
        expect(res.read?.result.status).toBe('passed');
        expect(rw.checkEnv).toEqual([
          {
            ACME_API_KEY: 'sk_test_placeholder',
            APP_ID: 'DEMO42',
            AGENT_PICKS_CHECK_KEYS: 'APP_ID ACME_API_KEY',
          },
        ]);
      } else {
        expect(res).toEqual({
          read: null,
          unmeasured: VERIFIER_UNMEASURED.routed,
        });
      }
      expect(rw.live.size).toBe(0);
    }

    await expect(runCheck(world({ destroyFails: true }))).rejects.toThrow(
      'docker rm failed',
    );
    let release: (r: SandboxExecResult) => void = () => {};
    const iw = world({
      verifier: (c) =>
        label(c) === 'reinstall'
          ? new Promise<SandboxExecResult>((r) => (release = r))
          : undefined,
    });
    const tracked = trackSandboxes(iw.provider);
    const running = runVerifiedCheck({
      agentBox: iw.agentBox,
      provider: tracked.provider,
      job,
      definition,
    });
    await expect.poll(() => iw.events.at(-1)).toBe('verifier: reinstall');
    await tracked.destroyAll();
    expect(iw.live.size).toBe(0);
    release(exit(137));
    await running;
    expect(iw.live.size).toBe(0);
  });
});

it('keeps legacy check identity and separates literal changes, independent of variable order', () => {
  const digest = (values?: Record<string, string>) =>
    successCheckDigest([], null, { values });
  const values = { REGION: 'us', APP_ID: '0123' };
  const reordered = { APP_ID: '0123', REGION: 'us' };
  const edited = { ...values, APP_ID: '123' };
  expect(digest({})).toBe(
    '4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945',
  );
  expect(digest()).toBe(digest({}));
  expect(runValuesDigest({})).toBeUndefined();
  expect(runValuesDigest(values)).toBe(
    'b0984ca10cf03cc6f974886899963c9fdb958e0bc61c920a7aa57cea17650f6f',
  );
  expect(digest(values)).not.toBe(digest());
  expect(digest(values)).toBe(digest(reordered));
  expect(runValuesDigest(values)).toBe(runValuesDigest(reordered));
  expect(digest(values)).not.toBe(digest(edited));
  expect(runValuesDigest(values)).not.toBe(runValuesDigest(edited));
});

describe('confirmedOutcome', () => {
  const go = (
    status: SuccessCheckOutcome['status'],
    failureKind: SuccessCheckOutcome['failureKind'] = null,
  ) => ({ status, failureKind }) as SuccessCheckOutcome;
  const build = go('failed', 'build');

  it.each([
    [build, go('failed', 'build')],
    [go('timed_out'), go('timed_out')],
    [
      { ...go('timed_out'), timedOut: 'custom' as const },
      { ...go('timed_out'), timedOut: 'custom' as const },
    ],
    [go('needs_key', 'build'), go('needs_key', 'build')],
  ])(
    'counts the second go when it says what the first did',
    (first, second) => {
      expect(confirmedOutcome(first, second, '')).toMatchObject({
        outcome: second,
        from: 'second',
      });
    },
  );

  it('still says a first go needs a key when no second go could run', () => {
    const first = go('needs_key', 'build');
    for (const second of [null, go('error')])
      expect(confirmedOutcome(first, second, '')).toMatchObject({
        outcome: first,
        from: 'first',
      });
  });

  it('has no result when each go ran out of a time limit of its own', () => {
    expect(
      confirmedOutcome(
        { ...go('timed_out'), timedOut: 'default' },
        { ...go('timed_out'), timedOut: 'custom' },
        '',
      ).outcome,
    ).toMatchObject({
      status: 'error',
      notes: [
        {
          detail: ['First: timed out (default)', 'Second: timed out (custom)'],
        },
      ],
    });
  });

  it.each([
    [go('failed', 'typecheck'), 'Second: failed (typecheck)'],
    [go('needs_key', 'build'), 'Second: needs key (build)'],
    [go('passed'), 'Second: passed'],
    [go('error'), 'Second: could not run'],
    [null, 'Second: could not run'],
  ])('has no result when the second go says %o', (second, said) => {
    expect(confirmedOutcome(build, second, '').outcome).toMatchObject({
      status: 'error',
      failureKind: null,
      notes: [{ kind: 'second_try', detail: ['First: failed (build)', said] }],
    });
  });

  it.each([
    [
      [
        '$ npm run build',
        'npm error code EAI_AGAIN',
        'npm error network request to https://registry.npmjs.org/next failed',
        'npm error A complete log of this run can be found in: /root/.npm/_logs/a-debug-0.log',
      ],
      [
        'npm error code EAI_AGAIN',
        'npm error network request to https://registry.npmjs.org/next failed',
      ],
    ],
    [
      [
        '$ npm run build',
        'Error: port 3000 is in use',
        '    at listen (net.js:1:2)',
        'npm error Lifecycle script `build` failed with error:',
        'npm error code 1',
        'npm error path /work/app',
      ],
      ['Error: port 3000 is in use'],
    ],
    [['$ npm run build'], ['$ npm run build']],
  ])('keeps what the first go printed of its error: %o', (printed, kept) => {
    const { notes } = confirmedOutcome(build, null, printed.join('\n')).outcome;
    expect(notes![0]!.detail.slice(2)).toEqual(kept);
  });

  it.each([
    // [first go, second go (null when it couldn't run), what the run keeps], each the build then the command
    [
      ['passed', 'failed'],
      ['passed', 'passed'],
      ['passed', 'unmeasured'],
    ],
    [
      ['passed', 'failed'],
      ['failed', 'failed'],
      ['unmeasured', 'failed'],
    ],
    [
      ['failed', 'failed'],
      ['failed', 'failed'],
      ['failed', 'failed'],
    ],
    [['passed', 'timed_out'], null, ['passed', 'unmeasured']],
    [['failed', 'needs_key'], null, ['unmeasured', 'needs_key']],
  ] as const)(
    'settles the build and the command each on its own: %o then %o reads %o',
    (first, second, kept) => {
      const parts = ([defaultStatus, commandStatus]: readonly [
        CheckPartStatus,
        CheckPartStatus,
      ]) => ({ ...go('failed', 'custom'), defaultStatus, commandStatus });
      const { defaultStatus, commandStatus } = confirmedOutcome(
        parts(first),
        second && parts(second),
        '',
      ).outcome;
      expect([defaultStatus, commandStatus]).toEqual(kept);
    },
  );

  it.each([
    // [the build's second go alone (null when it couldn't run), what the run keeps]
    ['failed', ['failed', 'failed', 'needs_key']],
    ['passed', ['error', 'unmeasured', 'needs_key']],
    [null, ['error', 'unmeasured', 'needs_key']],
  ] as const)(
    'keeps what the command said when the build alone ran again and %s',
    (second, kept) => {
      const alone = second && {
        ...go(second, second === 'failed' ? 'build' : null),
        defaultStatus: second,
        commandStatus: null,
      };
      const { outcome } = confirmedOutcome(
        { ...build, defaultStatus: 'failed', commandStatus: 'needs_key' },
        alone,
        '',
        true,
      );
      expect([
        outcome.status,
        outcome.defaultStatus,
        outcome.commandStatus,
      ]).toEqual(kept);
    },
  );

  it.each(['needs_key', 'not_configured'] as const)(
    'leaves a check that reads %s for its command so, and settles its build',
    (status) => {
      const first = {
        ...go(status),
        defaultStatus: 'failed' as const,
        commandStatus: 'unmeasured' as const,
      };
      const second = {
        ...go('passed'),
        defaultStatus: 'passed' as const,
        commandStatus: null,
      };
      expect(confirmedOutcome(first, second, '', true).outcome).toMatchObject({
        status,
        defaultStatus: 'unmeasured',
        commandStatus: 'unmeasured',
      });
    },
  );
});
