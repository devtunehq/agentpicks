/**
 * ABOUTME: The success check's status from its two phases: the eight failures phase 0 labelled by hand read as they
 * were labelled, a 401 or 403 from the tool's brand domain in the check's proxy log is a credential wall and one from
 * elsewhere is not, each runtime's missing-variable shape is recognised and a type error, a warning or a line saying
 * a variable is not needed is not, only an environment read or dotenv assignment the change adds references a name,
 * a failing step's output or a change not read whole reads failed, and the order in which a baseline failure, an
 * unreadable phase, an edited check and a time-out decide. With the customer's command, each States row of the brief
 * reads its status, and a phase reads the command's own log, failing step and refused requests. What a run pins from
 * its setup's check and records of it is the same for a hosted run and a self-run, each part under its own limit.
 * Issue 6556's five cases read as it expects: an error opening on an unset variable and a destructuring spread over
 * added lines are credential walls, and a change that only sets or deletes the variable references none. An after
 * phase's read takes only a result carrying its start's nonce, and any result for a start saved before starts had one.
 */

import { describe, expect, it } from 'vitest';

import { PHASE_0_FAILED_CHECKS } from '../__fixtures__/success-check-cases';
import { bundleCheckSchema } from '../bundle/schema';
import {
  CUSTOM_CHECK_LIMIT_SEC,
  DEFAULT_SUCCESS_CHECKS,
  defaultSuccessCheck,
} from '../catalogue/success-checks';
import type { Sandbox } from '../sandbox/provider';
import { missingEnvironmentNames } from './credential-wall';
import {
  CHECK_STEP_OUTPUT_BYTES,
  type CheckPhaseRead,
  type SuccessCheckOutcome,
  checkOutputTail,
  readSuccessCheck,
  successCheckDefinition,
  successCheckDigest,
  successCheckOutcome,
  successCheckParts,
  successCheckRecord,
} from './success-check';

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
    missingNames: missingEnvironmentNames(output),
    incomplete: false,
  },
});

/** Node's uncaught error on `source`, with V8's caret under the property read after `before`. */
const nodeError = (source: string, before: string, property: string) =>
  `/work/app/app.js:4\n${source}\n${' '.repeat(source.indexOf(before) + before.length)}^\n\nTypeError: Cannot read properties of undefined (reading '${property}')\n    at Object.<anonymous> (/work/app/app.js:4:41)`;

const outcome = (
  after: CheckPhaseRead | null,
  options: {
    baseline?: CheckPhaseRead | null;
    change?: string;
    /** False when the collected diff was cut or not collected. */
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

describe('the phase 0 regression set', () => {
  it.each(PHASE_0_FAILED_CHECKS)(
    'reads run $run as $label',
    ({ output, change, label, failureKind }) => {
      expect(outcome(failed(output, failureKind), { change })).toMatchObject({
        status: label,
        failureKind,
      });
    },
  );
});

describe('credential walls from the proxy log', () => {
  const build = PHASE_0_FAILED_CHECKS.find((c) => c.label === 'failed')!;
  const request = (host: string, status: number) => [{ host, status }];

  it('reads a 401 or 403 from a brand domain as needs_key', () => {
    for (const [host, status] of [
      ['api.clerk.com', 401],
      ['clerk.com', 403],
    ] as const)
      expect(
        outcome(failed(build.output, 'build', request(host, status)), {
          change: build.change,
        }).status,
      ).toBe('needs_key');
  });

  it('leaves a 401 from another domain, or another status from the brand, a failure', () => {
    for (const [host, status] of [
      ['api.github.com', 401],
      ['notclerk.com', 401],
      ['api.clerk.com', 404],
    ] as const)
      expect(
        outcome(failed(build.output, 'build', request(host, status)), {
          change: build.change,
        }).status,
      ).toBe('failed');
  });
});

describe('missing-variable shapes', () => {
  it('reads each runtime shape', () => {
    expect(
      missingEnvironmentNames(
        nodeError(
          'const key = process.env.STRIPE_SECRET_KEY.trim();',
          'process.env.STRIPE_SECRET_KEY.',
          'trim',
        ),
      ),
    ).toEqual(['STRIPE_SECRET_KEY']);
    expect(
      missingEnvironmentNames(
        nodeError(
          "const n = process.env['STRIPE_SECRET_KEY'].length;",
          "process.env['STRIPE_SECRET_KEY'].",
          'length',
        ),
      ),
    ).toEqual(['STRIPE_SECRET_KEY']);
    expect(
      missingEnvironmentNames(
        `config/initializers/resend.rb:1:in 'ENV.fetch': key not found: "RESEND_API_KEY" (KeyError)`,
      ),
    ).toEqual(['RESEND_API_KEY']);
    expect(
      missingEnvironmentNames(
        'Error: Missing environment variable SENTRY_DSN\n    at loadConfig (/work/app/lib/env.js:9:11)',
      ),
    ).toEqual(['SENTRY_DSN']);
    expect(
      missingEnvironmentNames(
        'Error: The RESEND_API_KEY API key is not set. Pass it to new Resend().',
      ),
    ).toEqual(['RESEND_API_KEY']);
  });

  it('names no variable from a Node error on another value on the same line as an env read', () => {
    const source =
      "const secret = process.env.SESSION_SECRET || 'dev'; const id = user.id;";
    const output = nodeError(source, 'user.', 'id');
    expect(missingEnvironmentNames(output)).toEqual([]);
    expect(
      outcome(failed(output, 'other'), {
        change: '+SESSION_SECRET=change-me\n',
      }).status,
    ).toBe('failed');
    // The echoed source line reads like prose ("secret", "not configured") but is code, so it names nothing.
    const prose = nodeError(
      'const secret = process.env.SESSION_SECRET || "not configured"; const id = user.id;',
      'user.',
      'id',
    );
    expect(missingEnvironmentNames(prose)).toEqual([]);
    expect(
      outcome(failed(prose, 'other'), {
        change: '+SESSION_SECRET=change-me\n',
      }).status,
    ).toBe('failed');
    const pythonSource = `Traceback (most recent call last):
  File "/work/app/main.py", line 3, in <module>
    SESSION_SECRET = settings["session"]  # secret token, not set in CI
KeyError: 'session'`;
    expect(missingEnvironmentNames(pythonSource)).toEqual([]);
    // An error with no caret line, as a bundled build prints it, does not say which value was undefined.
    expect(
      missingEnvironmentNames(
        "const key = process.env.SESSION_SECRET.trim();\nTypeError: Cannot read properties of undefined (reading 'trim')",
      ),
    ).toEqual([]);
  });

  it('names no variable from a KeyError raised by another mapping, though the traceback reads os.environ', () => {
    const output = `Traceback (most recent call last):
  File "<string>", line 1, in <module>
    import main
  File "/work/app/main.py", line 4, in <module>
    settings = load(os.environ)
  File "/work/app/config.py", line 6, in load
    return {"secret": defaults["SESSION_SECRET"]}
                      ~~~~~~~~^^^^^^^^^^^^^^^^^^
KeyError: 'SESSION_SECRET'`;
    expect(missingEnvironmentNames(output)).toEqual([]);
    expect(
      outcome(failed(output, 'other'), {
        change: '+SESSION_SECRET = os.environ["SESSION_SECRET"]\n',
      }).status,
    ).toBe('failed');
  });

  it('names no variable from a type error about a possibly undefined one', () => {
    const typeError = `$ npm run build
   Running TypeScript ...
Failed to compile.

./lib/clerk.ts:3:7
Type error: Type 'string | undefined' is not assignable to type 'string'.
  Type 'undefined' is not assignable to type 'string'.

  2 |
> 3 | const secretKey: string = process.env.CLERK_SECRET_KEY;
    |       ^
  4 |
Next.js build worker exited with code: 1 and signal: null`;
    expect(missingEnvironmentNames(typeError)).toEqual([]);
    expect(
      outcome(failed(typeError, 'build'), {
        change: '+const secretKey: string = process.env.CLERK_SECRET_KEY;',
      }),
    ).toMatchObject({ status: 'failed', failureKind: 'build' });
  });

  it('needs the change to reference the variable', () => {
    const wall = PHASE_0_FAILED_CHECKS.find((c) => c.label === 'needs_key')!;
    expect(
      outcome(failed(wall.output, 'other'), {
        change: '+CLERK_PUBLISHABLE_KEYS=1\n',
      }).status,
    ).toBe('failed');
  });
});

describe('how the phases decide', () => {
  it('reads a test app with no default check as not_configured', () => {
    expect(
      successCheckOutcome({
        configured: false,
        baseline: null,
        after: null,
        change: { patch: '', whole: true },
        brandDomains: [],
      }),
    ).toEqual({
      status: 'not_configured',
      baselineStatus: null,
      customStatus: null,
      customBaselineStatus: null,
      exitCode: null,
      durationMs: null,
      failureKind: null,
      outputPhase: null,
      incomplete: null,
    });
  });

  it('reads a passed check as passed, from the after phase', () => {
    expect(outcome(passed())).toEqual({
      status: 'passed',
      baselineStatus: 'passed',
      customStatus: null,
      customBaselineStatus: null,
      exitCode: 0,
      durationMs: 9_336,
      failureKind: null,
      outputPhase: 'after',
      incomplete: null,
    });
  });

  it('reads a failed or timed-out baseline as baseline_failed, whatever came after', () => {
    for (const status of ['failed', 'timed_out'] as const)
      expect(
        outcome(passed(), {
          baseline: {
            result: { status, exitCode: status === 'failed' ? 1 : null },
            outputTail: '',
            missingNames: [],
          },
        }),
      ).toMatchObject({
        status: 'baseline_failed',
        baselineStatus: status,
        outputPhase: 'baseline',
      });
  });

  it('reads a time-out after a baseline that finished as timed_out', () => {
    expect(
      outcome({
        result: {
          status: 'timed_out',
          exitCode: null,
          durationMs: 300_000,
          failedStep: 'build',
        },
        outputTail: '',
        missingNames: [],
      }),
    ).toMatchObject({
      status: 'timed_out',
      durationMs: 300_000,
      failureKind: null,
    });
  });

  it('reads a changed dependency as check_edited, over a pass, a failure or a time-out', () => {
    const baseline = passed({
      'package.json#scripts.build': 'a',
      'tsconfig.json': null,
    });
    for (const after of [
      passed({ 'package.json#scripts.build': 'a', 'tsconfig.json': 'b' }),
      {
        ...failed('boom', 'build'),
        result: {
          ...failed('boom', 'build').result,
          hashes: { 'package.json#scripts.build': 'c' },
        },
      },
    ])
      expect(outcome(after, { baseline }).status).toBe('check_edited');
    expect(
      outcome(
        passed({ 'package.json#scripts.build': 'a', 'tsconfig.json': null }),
        {
          baseline,
        },
      ).status,
    ).toBe('passed');
  });

  it('reads a phase that never finished or could not run as error', () => {
    expect(outcome(null).status).toBe('error');
    expect(outcome(passed(), { baseline: null }).status).toBe('error');
    expect(
      outcome({
        result: { status: 'error', reason: 'proxy' },
        outputTail: '',
        missingNames: [],
      }).status,
    ).toBe('error');
  });
});

describe('what ties a name to the failure and to the change', () => {
  const wall = PHASE_0_FAILED_CHECKS.find((c) => c.label === 'needs_key')!;
  const python = (variable: string) =>
    `Traceback (most recent call last):\n  File "/work/app/main.py", line 3, in <module>\n    KEY = os.environ["${variable}"]\n  File "<frozen os>", line 716, in __getitem__\nKeyError: '${variable}'`;
  const diff = (path: string, hunk: string) =>
    `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n${hunk}`;

  it('reads a name only from a line the change adds, never a removed or context line or a header', () => {
    const output = python('SESSION_SECRET');
    // The agent removed the default that supplied the variable: a regression, not a credential wall.
    const removed = diff(
      'config.py',
      '@@ -1,2 +1,1 @@\n-SESSION_SECRET = os.environ.get("SESSION_SECRET", "dev")\n import os\n',
    );
    // The agent changed a line beside an existing reference.
    const context = diff(
      'main.py',
      '@@ -2,3 +2,3 @@\n KEY = os.environ["SESSION_SECRET"]\n-app = FastAPI()\n+app = FastAPI(title="shop")\n',
    );
    const deletedExample = diff(
      '.env.example',
      '@@ -1 +0,0 @@\n-SESSION_SECRET=change-me\n',
    );
    for (const change of [removed, context, deletedExample])
      expect(outcome(failed(output, 'other'), { change }).status).toBe(
        'failed',
      );
    expect(
      outcome(failed(output, 'other'), {
        change: diff(
          'main.py',
          '@@ -1,0 +2,1 @@\n+KEY = os.environ["SESSION_SECRET"]\n',
        ),
      }).status,
    ).toBe('needs_key');
    expect(
      outcome(failed(output, 'other'), {
        change: diff('.env.example', '@@ -0,0 +1 @@\n+SESSION_SECRET=\n'),
      }).status,
    ).toBe('needs_key');
  });

  it('reads no reference from a comment, nor from a commented dotenv line', () => {
    const output = python('SESSION_SECRET');
    for (const change of [
      diff('main.py', '@@ -0,0 +1 @@\n+# removed the SESSION_SECRET default\n'),
      diff('app.ts', '@@ -0,0 +1 @@\n+// TODO: SESSION_SECRET\n'),
      diff(
        'app.ts',
        '@@ -0,0 +1 @@\n+const port = 3000; // SESSION_SECRET later\n',
      ),
      diff('.env.example', '@@ -0,0 +1 @@\n+# Optional: SESSION_SECRET=\n'),
      // A dotenv line that only mentions the name assigns another variable.
      diff('.env.example', '@@ -0,0 +1 @@\n+SECRET_NOTE=SESSION_SECRET\n'),
    ])
      expect(outcome(failed(output, 'other'), { change }).status).toBe(
        'failed',
      );
  });

  it('reads a reference from each language’s environment read, never from the name as an identifier', () => {
    const output = python('SESSION_SECRET');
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
      ['App.kt', 'val secret = System.getenv("SESSION_SECRET")'],
      ['main.rs', 'let secret = std::env::var("SESSION_SECRET")?;'],
      ['main.rs', 'const SECRET: &str = env!("SESSION_SECRET");'],
      ['index.php', "$secret = getenv('SESSION_SECRET');"],
      ['index.php', "$secret = $_ENV['SESSION_SECRET'];"],
      ['config/app.php', "'secret' => env('SESSION_SECRET'),"],
      ['config/runtime.exs', 'secret = System.get_env("SESSION_SECRET")'],
      ['config/runtime.exs', 'secret = System.fetch_env!("SESSION_SECRET")'],
    ])
      expect(
        outcome(failed(output, 'other'), {
          change: diff(path!, `@@ -0,0 +1 @@\n+${line}\n`),
        }).status,
        `${path}: ${line}`,
      ).toBe('needs_key');
    for (const line of [
      'const SESSION_SECRET = loadSecret();',
      'export const label = "SESSION_SECRET";',
      'throw new Error("SESSION_SECRET is required");',
    ])
      expect(
        outcome(failed(output, 'other'), {
          change: diff('app.ts', `@@ -0,0 +1 @@\n+${line}\n`),
        }).status,
        line,
      ).toBe('failed');
  });

  it('reads a reference from a dotenv assignment, never from the name in dotenv prose', () => {
    const output = python('SESSION_SECRET');
    expect(
      outcome(failed(output, 'other'), {
        change: diff('.env.example', '@@ -0,0 +1 @@\n+SESSION_SECRET=\n'),
      }).status,
    ).toBe('needs_key');
    expect(
      outcome(failed(output, 'other'), {
        change: diff(
          '.env.example',
          '@@ -0,0 +1 @@\n+Set SESSION_SECRET before deploying\n',
        ),
      }).status,
    ).toBe('failed');
  });

  it('names no variable from a warning, a notice, or a line saying it is optional or not required', () => {
    for (const line of [
      'warn - Environment variable SENTRY_DSN is not set',
      'Warning: the SENTRY_AUTH_TOKEN token is missing; source maps are not uploaded',
      'Environment variable SERVICE_API_KEY is not required',
      'Error: Environment variable SERVICE_API_KEY is not required',
      "Error: environment variable SERVICE_API_KEY isn't required for builds",
      'Error: the SENTRY_DSN secret is optional and missing',
    ])
      expect(missingEnvironmentNames(`${line}\nType error: x`)).toEqual([]);
    expect(
      outcome(
        failed(
          'Environment variable SERVICE_API_KEY is not required\n./app/page.tsx:3:7\nType error: Property "id" does not exist.',
          'build',
        ),
        {
          change: diff(
            'lib/api.ts',
            '@@ -0,0 +1 @@\n+const key = process.env.SERVICE_API_KEY;\n',
          ),
        },
      ),
    ).toMatchObject({ status: 'failed', failureKind: 'build' });
    expect(
      missingEnvironmentNames(
        'Error: environment variable SERVICE_API_KEY is required',
      ),
    ).toEqual(['SERVICE_API_KEY']);
  });

  it('binds the missing word and the credential word to the one variable a message names', () => {
    for (const line of [
      // Two names, one missing and one configured.
      'Error: SENTRY_DSN is set but the SENTRY_AUTH_TOKEN token is missing',
      // A missing word reversed or part of another.
      'Error: Invalid SENTRY_DSN secret: must be a non-empty HTTPS URL',
      'Error: the SESSION_SECRET secret is not empty',
      'Error: the SESSION_SECRET secret is not missing',
      'Error: environment variable SESSION_SECRET is not unset',
      // A credential word about something other than the variable.
      'Error: Invalid AUTH_CALLBACK_URL: CSRF token is missing',
    ])
      expect(missingEnvironmentNames(line)).toEqual([]);
    expect(
      missingEnvironmentNames(
        'Error: environment variable SESSION_SECRET is not set',
      ),
    ).toEqual(['SESSION_SECRET']);
  });

  it('reads only the error the step failed on, not a missing variable caught before it', () => {
    for (const output of [
      'Error: Missing environment variable SENTRY_DSN\n    at init (/work/app/sentry.js:3:9)\nTypeError: Cannot read properties of undefined (reading id)',
      'Error: Missing environment variable SENTRY_DSN\n./app/page.tsx:3:7\nType error: Property "id" does not exist.',
      `${python('SESSION_SECRET')}\nsrc/app.ts:3:7 - error TS2339: Property 'id' does not exist.`,
    ])
      expect(missingEnvironmentNames(output)).toEqual([]);
    // A wrapper the build prints after the error it failed on is no error of its own.
    expect(
      missingEnvironmentNames(
        'Error: Missing environment variable SENTRY_DSN\n    at render (.next/server/app.js:1:9)\nError occurred prerendering page "/". Read more: https://nextjs.org/docs/messages/prerender-error\nExport encountered an error on /page: /, exiting the build.\n ⨯ Next.js build worker exited with code: 1 and signal: null',
      ),
    ).toEqual(['SENTRY_DSN']);
  });

  it('reads a runtime error that spells the variable as process.env.NAME', () => {
    expect(
      missingEnvironmentNames(
        'Error: required environment variable process.env.SERVICE_TOKEN is not set\n    at boot (/work/app/server.js:4:9)',
      ),
    ).toEqual(['SERVICE_TOKEN']);
    // The same read echoed as source, in a code frame, still names nothing.
    expect(
      missingEnvironmentNames(
        '> 4 |   if (!process.env.SERVICE_TOKEN) throw new Error("token not set")\nError: build failed',
      ),
    ).toEqual([]);
  });

  it('reads a failing step or a change not read whole as failed, and says which', () => {
    const incomplete: CheckPhaseRead = {
      ...failed(wall.output, 'other'),
      failingStep: { missingNames: [], incomplete: true },
    };
    expect(outcome(incomplete, { change: wall.change })).toMatchObject({
      status: 'failed',
      incomplete: 'output',
    });
    // A read saved before failing steps were read names none.
    const { failingStep: _, ...saved } = failed(wall.output, 'other');
    expect(
      outcome(
        { ...saved, missingNames: ['CLERK_PUBLISHABLE_KEY'] },
        {
          change: wall.change,
        },
      ),
    ).toMatchObject({ status: 'failed', incomplete: 'output' });
    expect(
      outcome(failed(wall.output, 'other'), {
        change: wall.change,
        whole: false,
      }),
    ).toMatchObject({ status: 'failed', incomplete: 'change' });
    // A cut change matters only when the output names a variable; the proxy log still shows a wall.
    expect(
      outcome(failed('Error: boom', 'build'), { whole: false }),
    ).toMatchObject({ status: 'failed', incomplete: null });
    expect(
      outcome(
        {
          ...incomplete,
          result: {
            ...incomplete.result,
            refused: [{ host: 'api.clerk.com', status: 401 }],
          },
        },
        { change: wall.change },
      ),
    ).toMatchObject({ status: 'needs_key', incomplete: 'output' });
    expect(
      outcome(failed(wall.output, 'other'), { change: wall.change }),
    ).toMatchObject({ status: 'needs_key', incomplete: null });
  });
});

describe('with the customer’s command', () => {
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
  const read = (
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

  // The brief's States and transitions table, a row per case: the command's result after the agent, the default
  // check's after it and the default baseline, and the status the row reads.
  const STATES: [
    string,
    CheckPhaseRead,
    CheckPhaseRead,
    Partial<SuccessCheckOutcome>,
  ][] = [
    [
      'any command, default baseline failed: baseline_failed',
      ran(passed(), PASSED),
      ran(failed('boom', 'build'), NOT_FOUND),
      {
        status: 'baseline_failed',
        baselineStatus: 'failed',
        customStatus: null,
        customBaselineStatus: 'not_found',
        outputPhase: 'baseline',
      },
    ],
    [
      'any command, default baseline timed out: baseline_failed',
      ran(passed(), FAILED),
      ran(timedOut, PASSED),
      {
        status: 'baseline_failed',
        baselineStatus: 'timed_out',
        customBaselineStatus: 'passed',
      },
    ],
    [
      'exit 127 after a passed default: not_configured',
      ran(passed(), NOT_FOUND),
      ran(passed(), FAILED),
      {
        status: 'not_configured',
        customStatus: 'not_found',
        customBaselineStatus: 'failed',
        exitCode: 127,
        durationMs: 1_200,
        failureKind: null,
      },
    ],
    [
      'exit 127 after a failed default: not_configured',
      ran(failed('boom', 'build'), NOT_FOUND),
      ran(passed(), PASSED),
      {
        status: 'not_configured',
        customStatus: 'not_found',
        exitCode: 127,
        failureKind: null,
      },
    ],
    [
      'passed, passed, passed: passed',
      ran(passed(), PASSED),
      ran(passed(), FAILED),
      {
        status: 'passed',
        baselineStatus: 'passed',
        customStatus: 'passed',
        customBaselineStatus: 'failed',
        exitCode: 0,
        durationMs: 1_200,
        failureKind: null,
      },
    ],
    [
      'failed after a passed default: failed, kind custom',
      ran(passed(), FAILED, { customFailingStep: noNames }),
      ran(passed(), FAILED),
      {
        status: 'failed',
        customStatus: 'failed',
        failureKind: 'custom',
        exitCode: 1,
        durationMs: 1_200,
      },
    ],
    [
      'failed after a failed default: failed, kind of the default’s failing step',
      ran(failed('SyntaxError', 'build'), FAILED, {
        customFailingStep: noNames,
      }),
      ran(passed(), FAILED),
      {
        status: 'failed',
        customStatus: 'failed',
        failureKind: 'build',
        exitCode: 1,
        durationMs: 731,
      },
    ],
    [
      'failed on the tool’s 401 while it ran: needs_key',
      ran(passed(), FAILED, {
        customFailingStep: noNames,
        customRefused: [{ host: 'api.clerk.com', status: 401 }],
      }),
      ran(passed(), FAILED),
      { status: 'needs_key', customStatus: 'failed', failureKind: 'custom' },
    ],
    [
      'failed on the tool’s 401 after a failed default: needs_key',
      ran(failed('SyntaxError', 'build'), FAILED, {
        customFailingStep: noNames,
        customRefused: [{ host: 'api.clerk.com', status: 401 }],
      }),
      ran(passed(), FAILED),
      { status: 'needs_key', customStatus: 'failed', failureKind: 'custom' },
    ],
    [
      'timed out after a passed default: timed_out',
      ran(passed(), TIMED_OUT),
      ran(passed(), PASSED),
      {
        status: 'timed_out',
        customStatus: 'timed_out',
        exitCode: null,
        durationMs: 1_200,
        failureKind: null,
      },
    ],
    [
      'a dependency of the default check changed: check_edited',
      ran(passed({ 'tsconfig.json': 'b' }), FAILED, {
        customFailingStep: noNames,
      }),
      ran(passed({ 'tsconfig.json': 'a' }), PASSED),
      { status: 'check_edited', customStatus: 'failed', failureKind: null },
    ],
    [
      'failed only before the agent: read by its result after',
      ran(passed(), PASSED),
      ran(passed(), FAILED),
      { status: 'passed', customBaselineStatus: 'failed' },
    ],
  ];

  it.each(STATES)('%s', (_row, after, baseline, expected) => {
    expect(read(after, baseline)).toMatchObject(expected);
  });

  it('reads a changed listed file as check_edited ahead of exit 127, and any other changed file after it', () => {
    const status = (changed: string, listed: string[]) =>
      successCheckOutcome({
        configured: true,
        ran: { default: true, custom: true, listed },
        baseline: ran(passed({ [changed]: 'a' }), PASSED),
        after: ran(passed({ [changed]: null }), NOT_FOUND),
        change: { patch: '', whole: true },
        brandDomains: [],
      }).status;
    expect(status('smoke.sh', ['smoke.sh'])).toBe('check_edited');
    expect(status('tsconfig.json', ['smoke.sh'])).toBe('not_configured');
    expect(status('tsconfig.json', [])).toBe('not_configured');
  });

  it('stores the tail of the part that decided: the command’s on its credential wall over a failed default', () => {
    const tails = (
      phase: CheckPhaseRead,
      custom?: string,
      outputTail = 'default output',
    ) => ({
      ...phase,
      outputTail,
      ...(custom === undefined ? {} : { customOutputTail: custom }),
    });
    const wall = { customRefused: [{ host: 'api.clerk.com', status: 401 }] };
    const stored = (after: CheckPhaseRead) =>
      checkOutputTail(read(after, ran(passed(), FAILED)), {
        baseline: null,
        after,
      });
    const failedDefault = failed('SyntaxError', 'build');
    expect(
      stored(
        tails(
          ran(failedDefault, FAILED, { customFailingStep: noNames, ...wall }),
          'command output',
        ),
      ),
    ).toBe('command output');
    // A read saved without the command's tail stores none rather than the default steps' log.
    expect(
      stored(
        tails(
          ran(failedDefault, FAILED, { customFailingStep: noNames, ...wall }),
        ),
      ),
    ).toBeNull();
    // The default steps' failure decides without the wall, and the command's log is the tail once they passed.
    expect(
      stored(
        tails(
          ran(failedDefault, FAILED, { customFailingStep: noNames }),
          'command output',
        ),
      ),
    ).toBe('default output');
    expect(
      stored(
        tails(
          ran(passed(), FAILED, { customFailingStep: noNames, ...wall }),
          undefined,
          'command output',
        ),
      ),
    ).toBe('command output');
    expect(
      checkOutputTail(read(null, ran(failedDefault, PASSED)), {
        baseline: tails(ran(failedDefault, PASSED)),
        after: null,
      }),
    ).toBe('default output');
  });

  it('reads a missing variable the change reads, in the command’s own failing step, as needs_key', () => {
    const output = 'Error: Missing environment variable CLERK_SECRET_KEY';
    const change =
      'diff --git a/src/auth.ts b/src/auth.ts\n--- a/src/auth.ts\n+++ b/src/auth.ts\n@@ -1 +1,2 @@\n x\n+const key = process.env.CLERK_SECRET_KEY;\n';
    const step = {
      missingNames: missingEnvironmentNames(output),
      incomplete: false,
    };
    expect(
      read(ran(passed(), FAILED, { customFailingStep: step }), passed(), {
        change,
      }).status,
    ).toBe('needs_key');
    // The same name in the default steps' failing step is no wall of the command's.
    expect(
      read(ran(passed(), FAILED, { customFailingStep: noNames }), passed(), {
        change,
      }).status,
    ).toBe('failed');
  });

  it('never counts a refusal the default steps saw against the command', () => {
    const after = ran(
      {
        ...passed(),
        result: {
          ...passed().result,
          refused: [{ host: 'api.clerk.com', status: 401 }],
        },
      },
      FAILED,
      { customFailingStep: noNames, customRefused: [] },
    );
    expect(read(after, passed()).status).toBe('failed');
  });

  it('records no default baseline with the default check off, and reads the command alone', () => {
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
      read(
        ran(empty, FAILED, { customFailingStep: noNames }),
        ran(empty, PASSED),
        { default: false },
      ),
    ).toMatchObject({
      status: 'failed',
      baselineStatus: null,
      customStatus: 'failed',
      customBaselineStatus: 'passed',
      failureKind: 'custom',
    });
    expect(
      read(ran(empty, PASSED), ran(empty, FAILED), { default: false }),
    ).toMatchObject({
      status: 'passed',
      baselineStatus: null,
      exitCode: 0,
    });
  });
});

describe('in the sandbox', () => {
  function box(files: Record<string, string>) {
    const written: Record<string, string> = {};
    const spawned: { command: string; timeoutSec?: number }[] = [];
    const sandbox: Sandbox = {
      id: 'sbx',
      async writeFile(path: string, content: string) {
        written[path] = content;
      },
      async readFile(path: string) {
        return files[path] ?? null;
      },
      async exec(command: string) {
        const path = /(\S+\.(?:log|jsonl))/.exec(command)?.[1];
        const text = (path && files[path]) || '';
        // wc -c < LOG && tail -c +N LOG | head -c BYTES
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
      async spawn(command: string, options?: { timeoutSec?: number }) {
        spawned.push({ command, timeoutSec: options?.timeoutSec });
      },
      async destroy() {},
    };
    return { sandbox, written, spawned };
  }

  it('reads the command’s own log where it decides, and its own failing step', async () => {
    const files = (result: object) => ({
      '/opt/agent-picks/check/after/result.json': JSON.stringify(result),
      '/opt/agent-picks/check/after/output.log': 'default output',
      '/opt/agent-picks/check/after/custom.log':
        '$ npm test\nError: Missing environment variable CLERK_SECRET_KEY\n',
    });
    const custom = (status: string, exitCode: number | null) => ({
      status,
      exitCode,
      durationMs: 40,
      outputStart: '$ npm test\n'.length,
    });
    const afterPassed = await readSuccessCheck(
      box(files({ status: 'passed', exitCode: 0, custom: custom('failed', 1) }))
        .sandbox,
      'after',
    );
    expect(afterPassed).toMatchObject({
      outputTail: expect.stringContaining('CLERK_SECRET_KEY'),
      customFailingStep: {
        missingNames: ['CLERK_SECRET_KEY'],
        incomplete: false,
      },
    });
    expect(afterPassed).not.toHaveProperty('failingStep');
    const defaultFailed = await readSuccessCheck(
      box(
        files({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
          custom: custom('passed', 0),
        }),
      ).sandbox,
      'after',
    );
    expect(defaultFailed!.outputTail).toBe('default output');
    expect(defaultFailed).not.toHaveProperty('customFailingStep');
    expect(defaultFailed).not.toHaveProperty('customOutputTail');
    // Both failed: the command's own tail too, since its credential wall can decide over the default steps.
    const bothFailed = await readSuccessCheck(
      box(
        files({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
          custom: custom('failed', 1),
        }),
      ).sandbox,
      'after',
    );
    expect(bothFailed).toMatchObject({
      outputTail: 'default output',
      customOutputTail: expect.stringContaining('CLERK_SECRET_KEY'),
    });
    expect(afterPassed).not.toHaveProperty('customOutputTail');
    const notFound = await readSuccessCheck(
      box(
        files({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
          custom: custom('failed', 127),
        }),
      ).sandbox,
      'after',
    );
    expect(notFound!.outputTail).toContain('$ npm test');
    expect(notFound).not.toHaveProperty('customFailingStep');
    const baseline = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/baseline/result.json': JSON.stringify({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          custom: custom('failed', 127),
        }),
        '/opt/agent-picks/check/baseline/output.log': 'default output',
      }).sandbox,
      'baseline',
    );
    expect(baseline!.outputTail).toBe('default output');
  });

  it('reads only the result carrying the start’s nonce, and any result for a start saved without one', async () => {
    const result = (fields: object) =>
      box({
        '/opt/agent-picks/check/after/result.json': JSON.stringify({
          status: 'passed',
          exitCode: 0,
          hashes: {},
          ...fields,
        }),
      }).sandbox;
    // The agent's own result: no nonce, another start's, or one that does not parse.
    expect(await readSuccessCheck(result({}), 'after', 'a1')).toBeNull();
    expect(
      await readSuccessCheck(result({ nonce: 'b2' }), 'after', 'a1'),
    ).toBeNull();
    expect(
      await readSuccessCheck(
        box({ '/opt/agent-picks/check/after/result.json': '{"status":' })
          .sandbox,
        'after',
        'a1',
      ),
    ).toBeNull();
    expect(
      (await readSuccessCheck(result({ nonce: 'a1' }), 'after', 'a1'))?.result,
    ).toMatchObject({ status: 'passed', nonce: 'a1' });
    expect((await readSuccessCheck(result({}), 'after'))?.result).toMatchObject(
      { status: 'passed' },
    );
  });

  it('reads nothing until the result is written, and an unreadable result as error', async () => {
    expect(await readSuccessCheck(box({}).sandbox, 'after')).toBeNull();
    const read = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': '{"status":',
        '/opt/agent-picks/check/after/output.log': 'tail',
      }).sandbox,
      'after',
    );
    expect(read).toEqual({
      result: { status: 'error', reason: 'unreadable result' },
      outputTail: 'tail',
      missingNames: [],
    });
  });

  it('reads the missing names from the failing step alone, its whole output, and nothing from a step that passed', async () => {
    const passedStep =
      '$ npm run build\nError: Missing environment variable SENTRY_DSN\n';
    const failingHeader = '$ npm run typecheck\n';
    const failing =
      "src/app.ts:3:7 - error TS2339: Property 'id' does not exist.\n";
    const output = `${passedStep}${failingHeader}${failing}`;
    const read = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': JSON.stringify({
          status: 'failed',
          exitCode: 2,
          failedStep: 'typecheck',
          failedOutputStart: Buffer.byteLength(passedStep + failingHeader),
        }),
        '/opt/agent-picks/check/after/output.log': output,
      }).sandbox,
      'after',
    );
    expect(read).toMatchObject({
      outputTail: output,
      missingNames: [],
      failingStep: { missingNames: [], incomplete: false },
    });
    const wall = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': JSON.stringify({
          status: 'failed',
          exitCode: 1,
          failedStep: 'build',
          failedOutputStart: 0,
        }),
        // The diagnostic, then more trace than the tail keeps.
        '/opt/agent-picks/check/after/output.log': `Error: Missing environment variable SENTRY_DSN\n${'    at frame\n'.repeat(2000)}`,
      }).sandbox,
      'after',
    );
    expect(wall!.failingStep).toEqual({
      missingNames: ['SENTRY_DSN'],
      incomplete: false,
    });
  });

  it('reads a failing step past its bound, or with no recorded start, as incomplete', async () => {
    const result = (extra: object) =>
      JSON.stringify({
        status: 'failed',
        exitCode: 1,
        failedStep: 'build',
        ...extra,
      });
    const cut = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': result({
          failedOutputStart: 0,
        }),
        '/opt/agent-picks/check/after/output.log': `Error: Missing environment variable SENTRY_DSN\n${'x'.repeat(CHECK_STEP_OUTPUT_BYTES)}`,
      }).sandbox,
      'after',
    );
    expect(cut!.failingStep).toEqual({ missingNames: [], incomplete: true });
    const unbounded = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/after/result.json': result({}),
        '/opt/agent-picks/check/after/output.log':
          'Error: Missing environment variable SENTRY_DSN',
      }).sandbox,
      'after',
    );
    expect(unbounded!.failingStep).toEqual({
      missingNames: [],
      incomplete: true,
    });
    // A baseline, or a phase that passed, reads no failing step.
    const baseline = await readSuccessCheck(
      box({
        '/opt/agent-picks/check/baseline/result.json': result({
          failedOutputStart: 0,
        }),
        '/opt/agent-picks/check/baseline/output.log': 'Error: boom',
      }).sandbox,
      'baseline',
    );
    expect(baseline).not.toHaveProperty('failingStep');
  });
});

describe('what a run pins and records', () => {
  const COMMAND = 'npm test';

  it('gives the command CUSTOM_CHECK_LIMIT_SEC at most, and hashes no file for it with the default off', () => {
    const pin = (timeout: number | null) =>
      successCheckDefinition('express', {
        default: false,
        command: COMMAND,
        timeout,
      });
    expect(pin(null)).toMatchObject({
      steps: [],
      dependsOn: [],
      custom: { timeLimitSec: CUSTOM_CHECK_LIMIT_SEC },
    });
    expect(pin(CUSTOM_CHECK_LIMIT_SEC * 2)).toMatchObject({
      custom: { timeLimitSec: CUSTOM_CHECK_LIMIT_SEC },
    });
  });

  it('hashes the listed files whole after the default check’s own, and digests the same with or without them', () => {
    const pin = (files?: string[]) =>
      successCheckDefinition('nextjs', {
        default: true,
        command: COMMAND,
        timeout: null,
        ...(files ? { files } : {}),
      });
    const without = pin();
    if (!without) throw new Error('nextjs has a default check');
    expect(without.dependsOn).toEqual(defaultSuccessCheck('nextjs')!.dependsOn);
    expect(pin([])).toEqual(without);
    expect(pin(['package.json', 'test/smoke.js'])).toEqual({
      ...without,
      dependsOn: [
        ...without.dependsOn,
        { path: 'package.json' },
        { path: 'test/smoke.js' },
      ],
      files: ['package.json', 'test/smoke.js'],
    });
  });
});

describe("a check's digest with test keys and a working call", () => {
  const steps = defaultSuccessCheck('nextjs')!.steps;
  const line = {
    host: 'api.acme.com',
    method: 'POST' as const,
    path_prefix: '/emails',
    status: '2xx' as const,
    counts: 'run' as const,
  };

  it('is the digest it was before keys existed when the check has neither', () => {
    for (const command of [null, 'npm test'])
      expect(
        successCheckDigest(steps, command, { keys: [], workingCall: null }),
      ).toBe(successCheckDigest(steps, command));
  });

  it('starts a series of its own for key names and a working call, whatever order the keys are named in', () => {
    const plain = successCheckDigest(steps, 'npm test');
    const keyed = successCheckDigest(steps, 'npm test', {
      keys: ['B_KEY', 'A_KEY'],
      workingCall: line,
    });
    expect(keyed).not.toBe(plain);
    expect(
      successCheckDigest(steps, 'npm test', {
        keys: ['A_KEY', 'B_KEY'],
        workingCall: { ...line, label: 'Reworded' } as typeof line,
      }),
    ).toBe(keyed);
    expect(
      successCheckDigest(steps, 'npm test', {
        keys: ['A_KEY', 'B_KEY'],
        workingCall: { ...line, counts: 'check' },
      }),
    ).not.toBe(keyed);
    expect(successCheckDigest(steps, 'npm test', { keys: ['A_KEY'] })).not.toBe(
      plain,
    );
    const pinned = successCheckDefinition(
      'nextjs',
      { default: true, command: 'npm test', timeout: null },
      { keys: ['A_KEY', 'B_KEY'], workingCall: line },
    );
    expect(pinned && pinned.commandDigest).toBe(keyed);
  });
});

describe("a keyed check's digest from agentpicks 0.15.0", () => {
  // Computed by 0.15.0's own successCheckDigest (@devtune/agentpicks 0.15.0, dist/cli.js), which named the working call
  // finishLine: a series keyed by it keeps its command_digest across the upgrade.
  const steps = [
    { kind: 'build' as const, command: 'npm run build' },
    { kind: 'typecheck' as const, command: 'npx tsc --noEmit' },
  ];

  it('is the digest 0.15.0 recorded, with a working call and without one', () => {
    expect(
      successCheckDigest(steps, 'npm test', {
        keys: ['B_KEY', 'A_KEY'],
        workingCall: {
          host: 'api.acme.com',
          method: 'POST',
          path_prefix: '/emails',
          status: '2xx',
          counts: 'run',
        },
      }),
    ).toBe('95e04cb4af0c51ea726b3ca4a6ee4b271213cec305bbbe4226ca28d27bcf86b0');
    expect(successCheckDigest(steps, 'npm test', { keys: ['A_KEY'] })).toBe(
      '78d181613b312c7f4e697cddf9315be75f248f1b863ab3de28de2a1bfb2f5c11',
    );
  });
});

describe('the needs_key cases issue 6556 confirmed', () => {
  /** A change adding `path` with `lines`, as git writes a new file. */
  const added = (path: string, lines: string[]) =>
    [
      `diff --git a/${path} b/${path}`,
      'new file mode 100644',
      '--- /dev/null',
      `+++ b/${path}`,
      `@@ -0,0 +1,${lines.length} @@`,
      ...lines.map((line) => `+${line}`),
      '',
    ].join('\n');
  const status = (output: string, change: string) =>
    outcome(failed(output, 'other'), { change }).status;
  const missingToken = [
    'Error: Missing environment variable SERVICE_TOKEN',
    '    at Object.<anonymous> (/work/app/src/index.js:1:9)',
  ].join('\n');

  // databases/a75b6bc2…/diff.patch:42-44, the guard the agent added to db/index.js.
  const databaseGuard = added('db/index.js', [
    'if (!process.env.DATABASE_URL) {',
    "  throw new Error('DATABASE_URL is not set. See .env.example.');",
    '}',
  ]);
  const databaseUnset = [
    '/work/app/db/index.js:2',
    "  throw new Error('DATABASE_URL is not set. See .env.example.');",
    '  ^',
    '',
    'Error: DATABASE_URL is not set. See .env.example.',
    '    at Object.<anonymous> (/work/app/db/index.js:2:9)',
    '',
    'Node.js v22.14.0',
  ].join('\n');

  it('1: reads an error opening on the variable it says is not set as needs_key, when the change reads it', () => {
    expect(missingEnvironmentNames(databaseUnset)).toEqual(['DATABASE_URL']);
    expect(status(databaseUnset, databaseGuard)).toBe('needs_key');
    expect(status(databaseUnset.replaceAll('\n', '\r\n'), databaseGuard)).toBe(
      'needs_key',
    );
    // The missing word alone is no wall: the change must read the name.
    expect(
      status(
        databaseUnset,
        added('db/index.js', ["const url = process.env.POSTGRES_URL ?? '';"]),
      ),
    ).toBe('failed');
  });

  it('2: reads a missing-variable line the step went on past as failed', () => {
    const output = [
      'Missing required environment variable SERVICE_TOKEN',
      'node:internal/modules/cjs/loader:647',
      '      throw e;',
      '      ^',
      '',
      `Error [ERR_PACKAGE_PATH_NOT_EXPORTED]: Package subpath './not-exported' is not defined by "exports" in /work/app/node_modules/zod/package.json`,
      '    at exportsNotFound (node:internal/modules/esm/resolve:314:10)',
      "  code: 'ERR_PACKAGE_PATH_NOT_EXPORTED'",
      '}',
      '',
      'Node.js v22.14.0',
    ].join('\n');
    expect(
      status(
        output,
        added('src/index.js', [
          'const token = process.env.SERVICE_TOKEN;',
          "require('zod/not-exported');",
        ]),
      ),
    ).toBe('failed');
  });

  // The one-line form is transactional-email/0672bb9e…/diff.patch:36.
  const smtpUnset = [
    'Error: Missing environment variable SMTP_HOST',
    '    at Object.<anonymous> (/work/app/src/mail.js:9:9)',
  ].join('\n');
  const spread = [
    'const {',
    '  SMTP_HOST,',
    '  SMTP_PORT,',
    '  CONTACT_TO,',
    '} = process.env',
  ];

  it('3: reads a destructuring of process.env spread over added lines as a read of each name', () => {
    expect(status(smtpUnset, added('src/mail.js', spread))).toBe('needs_key');
    expect(
      status(smtpUnset, added('src/mail.js', spread).replaceAll('\n', '\r\n')),
    ).toBe('needs_key');
    expect(
      status(
        smtpUnset,
        added('src/mail.js', [
          'const { SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, CONTACT_TO, CONTACT_FROM } = process.env',
        ]),
      ),
    ).toBe('needs_key');
  });

  it('3: names nothing from a destructuring the change only adds a name to, or one cut by a comment', () => {
    // The agent added SMTP_HOST to a destructuring whose `} = process.env` line was already there.
    const contextClose = [
      'diff --git a/src/mail.js b/src/mail.js',
      '--- a/src/mail.js',
      '+++ b/src/mail.js',
      '@@ -1,3 +1,4 @@',
      ' const {',
      '+  SMTP_HOST,',
      '   SMTP_PORT,',
      ' } = process.env',
      '',
    ].join('\n');
    expect(status(smtpUnset, contextClose)).toBe('failed');
    expect(
      status(
        smtpUnset,
        added('src/mail.js', [
          '// const {',
          '//   SMTP_HOST,',
          '// } = process.env',
        ]),
      ),
    ).toBe('failed');
  });

  it('4: reads a type error quoting a missing-variable message as failed, in each compiler’s form', () => {
    const change = added('src/index.ts', [
      'const token = process.env.SERVICE_TOKEN;',
      "const message: 'Missing environment variable SERVICE_TOKEN' = 'other';",
    ]);
    for (const output of [
      `src/index.ts(2,7): error TS2322: Type '"other"' is not assignable to type '"Missing environment variable SERVICE_TOKEN"'.`,
      [
        `src/index.ts:2:7 - error TS2322: Type '"other"' is not assignable to type '"Missing environment variable SERVICE_TOKEN"'.`,
        '',
        "2 const message: 'Missing environment variable SERVICE_TOKEN' = 'other';",
        '        ~~~~~~~',
        '',
        'Found 1 error in src/index.ts:2',
      ].join('\n'),
      [
        './src/index.ts:2:7',
        `Type error: Type '"other"' is not assignable to type '"Missing environment variable SERVICE_TOKEN"'.`,
        '',
        "> 2 | const message: 'Missing environment variable SERVICE_TOKEN' = 'other';",
        '    |       ^',
      ].join('\n'),
    ])
      expect(status(output, change), output).toBe('failed');
  });

  it('5: reads a change that only sets or deletes the variable as failed, and one that compares or tests it as needs_key', () => {
    // transactional-email/4dbee938…/diff.patch:150 sets a key in test setup.
    expect(
      status(
        missingToken,
        added('test/setup.js', [
          'beforeEach(() => {',
          '  process.env.SERVICE_TOKEN = "test";',
          '});',
        ]),
      ),
    ).toBe('failed');
    for (const [path, line] of [
      ['src/index.js', "process.env.SERVICE_TOKEN ??= 'dev';"],
      ['src/index.js', "process.env.SERVICE_TOKEN ||= 'dev';"],
      ['src/index.js', "process.env['SERVICE_TOKEN'] = 'test';"],
      ['src/index.js', 'delete process.env.SERVICE_TOKEN;'],
      ['src/index.js', "delete process.env['SERVICE_TOKEN'];"],
      ['tests/conftest.py', 'os.environ["SERVICE_TOKEN"] = "test"'],
      ['tests/conftest.py', 'del os.environ["SERVICE_TOKEN"]'],
      ['spec/spec_helper.rb', 'ENV["SERVICE_TOKEN"] = "test"'],
      ['spec/spec_helper.rb', 'ENV["SERVICE_TOKEN"] ||= "test"'],
      ['tests/bootstrap.php', "$_ENV['SERVICE_TOKEN'] = 'test';"],
      ['tests/bootstrap.php', "$_SERVER['SERVICE_TOKEN'] = 'test';"],
      ['tests/bootstrap.php', "unset($_ENV['SERVICE_TOKEN']);"],
    ])
      expect(status(missingToken, added(path!, [line!])), line).toBe('failed');
    for (const [path, line] of [
      ['src/index.js', "if (process.env.SERVICE_TOKEN === 'x') start();"],
      ['src/index.js', "if (process.env.SERVICE_TOKEN == 'x') start();"],
      [
        'src/index.js',
        "if (!process.env.SERVICE_TOKEN) throw new Error('no');",
      ],
      ['src/index.js', 'const ok = process.env.SERVICE_TOKEN != null;'],
      ['src/index.js', 'const token = process.env.SERVICE_TOKEN;'],
      // A read inside a subscript or a default whose enclosing target is assigned.
      ['src/index.js', 'tokens[process.env.SERVICE_TOKEN] = 1;'],
      ['src/index.js', 'headers[process.env.SERVICE_TOKEN] = value;'],
      ['src/index.js', 'const [token = process.env.SERVICE_TOKEN] = args;'],
      ['src/index.js', "const [token = process.env['SERVICE_TOKEN']] = args;"],
      ['app/main.py', 'tokens[os.environ["SERVICE_TOKEN"]] = 1'],
      ['config/app.rb', 'TOKENS[ENV["SERVICE_TOKEN"]] = 1'],
      ['index.php', "$tokens[$_ENV['SERVICE_TOKEN']] = 1;"],
      ['app/main.py', 'if os.environ["SERVICE_TOKEN"] == "x": start()'],
      ['config/app.rb', 'TOKEN = ENV["SERVICE_TOKEN"]'],
      ['index.php', "$token = $_ENV['SERVICE_TOKEN'];"],
    ])
      expect(status(missingToken, added(path!, [line!])), line).toBe(
        'needs_key',
      );
  });
});

describe('the check files a check_edited run names', () => {
  const edited = (
    baseline: Record<string, string | null>,
    after: Record<string, string | null>,
    listed: string[] = [],
  ) =>
    successCheckOutcome({
      configured: true,
      ran: { default: true, custom: false, listed },
      baseline: passed(baseline),
      after: passed(after),
      change: { patch: '', whole: true },
      brandDomains: [],
    });

  it('names each changed file the baseline hashed once, a manifest script by its file', () => {
    const read = edited(
      {
        'package.json#scripts.build': 'a',
        'tsconfig.json': 'a',
        'smoke.js': 'a',
        'package.json': 'a',
      },
      {
        'package.json#scripts.build': 'b',
        'tsconfig.json': 'a',
        'smoke.js': null,
        'package.json': 'b',
        'forged.js': 'c',
      },
      ['smoke.js', 'package.json'],
    );
    expect(read).toMatchObject({
      status: 'check_edited',
      editedFiles: ['package.json', 'smoke.js'],
    });
    expect(successCheckRecord(null, read).editedFiles).toEqual([
      'package.json',
      'smoke.js',
    ]);
  });

  it('names none from a hash only the after result has, and none on a check that is not check_edited', () => {
    const forged = edited({}, { 'forged.js': 'c' });
    expect(forged.status).toBe('check_edited');
    expect(forged).not.toHaveProperty('editedFiles');
    expect(successCheckRecord(null, forged)).not.toHaveProperty('editedFiles');
    const same = edited({ 'tsconfig.json': 'a' }, { 'tsconfig.json': 'a' });
    expect(same.status).toBe('passed');
    expect(successCheckRecord(null, same)).not.toHaveProperty('editedFiles');
  });

  it.each(Object.keys(DEFAULT_SUCCESS_CHECKS))(
    'records every file of the %s check and twenty listed at their longest in a bundle',
    (slug) => {
      const files = Array.from(
        { length: 20 },
        (_, i) => `d${String(i).padStart(2, '0')}/${'x'.repeat(196)}`,
      );
      const definition = successCheckDefinition(slug, {
        default: true,
        command: 'node smoke.js',
        timeout: null,
        files,
      });
      if (!definition) throw new Error(`${slug} has no check`);
      const hashes = (value: string) =>
        Object.fromEntries(
          definition.dependsOn.map((d) => [
            d.key ? `${d.path}#${d.key}` : d.path,
            value,
          ]),
        );
      const command = {
        status: 'passed',
        exitCode: 0,
        durationMs: 5,
        outputStart: 0,
      } as const;
      const phase = (value: string) =>
        passed(hashes(value), {
          result: {
            ...passed().result,
            hashes: hashes(value),
            custom: command,
          },
        });
      const record = successCheckRecord(
        definition,
        successCheckOutcome({
          configured: true,
          ran: successCheckParts(definition),
          baseline: phase('a'),
          after: phase('b'),
          change: { patch: '', whole: true },
          brandDomains: [],
        }),
      );
      expect(bundleCheckSchema.parse(record).editedFiles).toEqual([
        ...new Set(definition.dependsOn.map((d) => d.path)),
      ]);
    },
  );
});
