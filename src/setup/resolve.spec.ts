/**
 * ABOUTME: Setup resolution, JSON schema parity, CLI docs YAML validation, version notes,
 * success-check listed files, 0.15.0 `finish_line` compatibility, and worktree `gitRoot`.
 */
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { findCategoryRequests } from '../catalogue/categories';
import { gradeWorkingCall } from '../run/test-keys';
import { gitRoot } from './files';
import { NEVER_PATTERN, resolveSetup, type ResolvedSetup } from './resolve';
import {
  CHECK_FILE_PATH_MAX,
  CHECK_FILES_MAX,
  CONFIG_NAME_MESSAGE,
  PACKAGE_NAME_MESSAGE,
  PATTERN_MESSAGE,
} from './rules';
import {
  parseSetupFile,
  setupFileSchema,
  setupJsonSchema,
  type SetupFile,
} from './schema';

const PACKAGE_ROOT = join(__dirname, '../..');
const ERROR_TRACKING = findCategoryRequests('error-tracking')!;

function resolved(name: string, file: unknown): ResolvedSetup {
  const result = resolveSetup(name, setupFileSchema.parse(file));
  expect(result.problems).toEqual([]);
  if (!('setup' in result)) throw new Error('expected setup');
  return result.setup;
}
const problems = (file: unknown) =>
  resolveSetup('broken', setupFileSchema.parse(file)).problems;

const FLAGS: SetupFile['tools'] = {
  own: {
    key: 'acme-flags',
    name: 'Acme Flags',
    domain: 'acme.dev',
    signals: {
      packages: { npm: ['@acme/flags', '@acme/'], pypi: ['acme_flags'] },
      configNames: ['ACME_FLAGS_KEY', 'api.acme.dev'],
    },
  },
  competitors: [
    {
      key: 'launchdarkly',
      name: 'LaunchDarkly',
      signals: { packages: { npm: ['launchdarkly-node-server-sdk'] } },
    },
  ],
};

/** A setup file with every field it can hold filled in. */
const EVERY_FIELD = {
  id: 'job-1',
  synced: { setup: 'a'.repeat(64), file: 'b'.repeat(64) },
  from: 'error-tracking',
  job: 'Add error tracking',
  requests: {
    add: 'Add error tracking.',
    recommend: 'Which error tracker?',
    hosted: 'Host this app.',
    improve: 'Improve the errors.',
    use: 'Add error tracking with Acme.',
  },
  mcp_server: {
    name: 'acme',
    url: 'https://mcp.acme.dev/mcp',
    key: 'ACME_KEY',
  },
  check: {
    default: true,
    command: 'node test.js',
    timeout: 60,
    files: ['test.js'],
    values: { ACME_ORG: 'acme' },
    keys: [
      {
        name: 'ACME_KEY',
        hosts: ['api.acme.dev', 'mcp.acme.dev'],
        header: 'Authorization',
        form: 'bearer',
      },
    ],
    working_call: {
      label: 'An error arrives',
      host: 'api.acme.dev',
      method: 'POST',
      path_prefix: '/v1',
      status: '2xx',
      counts: 'run',
    },
  },
  tools: {
    own: {
      key: 'acme',
      name: 'Acme',
      domain: 'acme.dev',
      signals: {
        packages: { npm: ['acme'], pypi: ['acme'], gem: ['acme'] },
        cli: [{ ecosystem: 'npm', package: 'acme', executable: 'acme' }],
        configNames: ['ACME_KEY'],
        importPatterns: ['acme'],
        brandDomains: ['acme.dev'],
        aliases: ['Acme'],
        commandPatterns: ['acme'],
        configFiles: ['acme'],
        configPatterns: ['acme'],
        selfHosted: ['acme'],
        frameworkBuiltIn: true,
        yieldsTo: ['sentry'],
        receivesFrom: ['sentry'],
      },
    },
    competitors: ['sentry'],
    others: ['bugsnag'],
  },
  stacks: ['nextjs'],
  repo: { path: '.', ref: 'main' },
  agents: ['codex'],
  runs: 3,
};

describe('parseSetupFile', () => {
  it('takes a file with every field filled in', () => {
    expect(parseSetupFile(EVERY_FIELD).error?.issues).toBeUndefined();
  });

  it.each([
    ['', null],
    ['', { ...EVERY_FIELD, nope: 1 }],
    ['runs', { ...EVERY_FIELD, runs: 2.5 }],
    ['agents.0', { ...EVERY_FIELD, agents: [5] }],
    ['repo', { ...EVERY_FIELD, repo: 5 }],
    ['tools.own', { ...EVERY_FIELD, tools: { own: { key: 5 } } }],
    [
      'check.keys.0',
      { ...EVERY_FIELD, check: { keys: [{ name: 'ACME_KEY', hosts: 'x' }] } },
    ],
    [
      'check.working_call.host',
      {
        ...EVERY_FIELD,
        check: {
          ...EVERY_FIELD.check,
          working_call: { ...EVERY_FIELD.check.working_call, host: 5 },
        },
      },
    ],
  ])('refuses a wrong value, naming "%s"', (field, file) => {
    expect(
      parseSetupFile(file).error?.issues.map(({ path }) => path.join('.')),
    ).toEqual([field]);
  });
});

describe('resolveSetup', () => {
  it('inherits from category, detects custom edits/omissions, builds early-stop patterns, and validates rules', () => {
    expect(
      resolved('errors', { from: 'error-tracking', stacks: ['nextjs'] }),
    ).toMatchObject({
      name: 'errors',
      from: 'error-tracking',
      category: ERROR_TRACKING,
      earlyStop: ERROR_TRACKING.earlyStop,
      customReason: null,
    });
    expect(
      resolved('errors', {
        from: 'error-tracking',
        requests: { add: 'Add error tracking with source maps.' },
      }),
    ).toMatchObject({
      category: null,
      customReason: "its add request isn't error-tracking's",
    });

    const edited = resolved('errors', {
      from: 'error-tracking',
      tools: { own: FLAGS.own, competitors: ['sentry'] },
    });
    expect(edited.customReason).toBe('it gives acme-flags signals of its own');
    expect(edited.earlyStop.installPattern).toBe(
      `${ERROR_TRACKING.earlyStop.installPattern}|"@acme/flags"|"@acme/|"acme-flags"`,
    );

    expect(
      resolved('errors', { from: 'error-tracking', requests: { hosted: null } })
        .customReason,
    ).toBe("it leaves out error-tracking's hosted request");
    expect(
      resolved('error-tracking', {
        from: 'error-tracking',
        requests: { improve: null },
      }).customReason,
    ).toBeNull();
    expect(
      problems({ from: 'error-tracking', requests: { add: null } })[0],
    ).toMatchObject({ field: 'requests.add', runOnly: true });

    const own = resolved('flags', {
      job: 'Add feature flags',
      requests: { add: 'Add feature flags to this app.' },
      tools: FLAGS,
      stacks: ['nextjs', 'express'],
    });
    expect(own.earlyStop).toEqual({
      installPattern:
        '"@acme/flags"|"@acme/|"acme-flags"|"launchdarkly-node-server-sdk"',
      codePattern: 'ACME_FLAGS_KEY|api\\.acme\\.dev',
    });

    const watchless = {
      job: 'Add feature flags',
      requests: { add: 'Add feature flags to this app.' },
      tools: {
        own: {
          key: 'acme',
          name: 'Acme',
          signals: { importPatterns: ['acme\\.init'] },
        },
      },
    };
    expect(resolved('flags', watchless).earlyStop).toEqual({
      installPattern: NEVER_PATTERN,
      codePattern: NEVER_PATTERN,
    });
    const yielding = {
      key: 'mine',
      name: 'Mine',
      signals: { packages: { npm: ['mine-sdk'] }, yieldsTo: ['sentry'] },
    };
    expect(
      resolved('errors', {
        from: 'error-tracking',
        tools: { own: yielding, competitors: [] },
      }).earlyStop.installPattern,
    ).not.toContain('mine-sdk');

    // Catalogue conflicts, yield loops, request/job rules, signal bounds
    expect(
      problems({
        from: 'error-tracking',
        tools: {
          own: {
            key: 'sentry',
            name: 'Our Sentry',
            signals: { packages: { npm: ['our-sentry'] } },
          },
        },
      })[0],
    ).toMatchObject({ field: 'tools.own.key' });

    const loop = (key: string, yieldsTo: string) => ({
      key,
      name: key,
      signals: { packages: { npm: [`${key}-sdk`] }, yieldsTo: [yieldsTo] },
    });
    expect(
      problems({
        job: 'Add flags',
        requests: {
          add: 'Add flags with Acme Flags.',
          hosted: 'Use acme.dev.',
        },
        tools: {
          own: {
            ...(typeof FLAGS.own === 'string'
              ? { key: FLAGS.own, name: FLAGS.own }
              : FLAGS.own),
            signals: { configNames: ['ACME'] },
          },
          competitors: [loop('one', 'two'), loop('two', 'one')],
        },
      }).map((p) => p.field),
    ).toEqual(['tools', 'requests.hosted', 'requests.add', 'requests.hosted']);

    expect(
      problems({
        job: 'Add flags from https://flags.example',
        requests: {
          add: 'Add feature flags, reading process.env for the key.',
          recommend: 'Recommend flags, then set FLAGS_API_KEY.',
        },
        tools: FLAGS,
        stacks: ['nextjs'],
      }).map((p) => p.field),
    ).toEqual(['job', 'requests.add', 'requests.recommend']);

    for (const [{ requests, signals }, field, message] of [
      [
        { requests: { add: 'Add it.' } },
        'requests.add',
        'Write at least 8 characters.',
      ],
      [
        { signals: { importPatterns: ['(?=lookahead)'] } },
        'tools.own.signals.importPatterns.0',
        PATTERN_MESSAGE,
      ],
      [
        { signals: { configFiles: ['x'.repeat(201)] } },
        'tools.own.signals.configFiles.0',
        PATTERN_MESSAGE,
      ],
      [
        { signals: { packages: { npm: ['*'] } } },
        'tools.own.signals.packages.npm.0',
        PACKAGE_NAME_MESSAGE,
      ],
      [
        { signals: { packages: { gem: ['@/'] } } },
        'tools.own.signals.packages.gem.0',
        PACKAGE_NAME_MESSAGE,
      ],
      [
        { signals: { configNames: ['--help'] } },
        'tools.own.signals.configNames.0',
        CONFIG_NAME_MESSAGE,
      ],
      [
        { signals: { configNames: ['K'] } },
        'tools.own.signals.configNames.0',
        CONFIG_NAME_MESSAGE,
      ],
      [
        { signals: { commandPatterns: [''] } },
        'tools.own.signals.commandPatterns.0',
        PATTERN_MESSAGE,
      ],
      [
        { signals: { configNames: ["ACME 'KEY'"] } },
        'tools.own.signals.configNames.0',
        CONFIG_NAME_MESSAGE,
      ],
    ] as [{ requests?: object; signals?: object }, string, string][]) {
      const parsed = setupFileSchema.safeParse({
        job: 'Add feature flags',
        requests: requests ?? { add: 'Add feature flags to this app.' },
        tools: {
          own: {
            key: 'acme',
            name: 'Acme',
            signals: signals ?? { configNames: ['ACME'] },
          },
        },
      });
      expect(
        parsed.error?.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message,
        })),
      ).toEqual([{ field, message }]);
    }

    // Unrecognised DevTune-held catalogue tools
    const baseJob = {
      job: 'Add feature flags',
      requests: { add: 'Add feature flags to this app.' },
      tools: {
        own: {
          key: 'acme-flags',
          name: 'Acme Flags',
          signals: {
            packages: { npm: ['@acme/flags'] },
            yieldsTo: ['hogflags'],
          },
        },
        competitors: ['hogflags'],
      },
      stacks: ['nextjs'],
    };
    const held = [
      { tool_key: 'hogflags', display_name: 'Hog Flags', signals: null },
    ];
    expect(resolveSetup('flags', baseJob, held)).toMatchObject({
      setup: { unrecognised: ['hogflags'] },
    });
    expect(resolveSetup('flags', baseJob)).toEqual({
      problems: [
        {
          field: 'tools.competitors[0]',
          message: expect.stringMatching(/update agentpicks\.$/),
        },
      ],
    });
    expect(
      resolveSetup(
        'flags',
        {
          ...baseJob,
          requests: { ...baseJob.requests, recommend: 'Would Hog Flags fit?' },
        },
        held,
      ),
    ).toEqual({
      problems: [
        {
          field: 'requests.recommend',
          message: expect.stringMatching(/^It names Hog Flags,/),
        },
      ],
    });
    expect(
      resolveSetup('payments', {
        job: 'Add feature flags',
        requests: { add: 'Add feature flags to this app.' },
        tools: FLAGS,
        stacks: ['nextjs'],
      }),
    ).toEqual({
      problems: [
        {
          field: '(file)',
          message:
            "A job of your own can't share its name with the built-in common job payments. Rename the file.",
        },
      ],
    });
  });

  it.each([
    ['own', 'Add Better Auth to this app.'],
    ['own', 'Add better-auth to this app.'],
    ['competitors', 'Add Better Auth to this app.'],
    ['others', 'Add Better Auth to this app.'],
  ])(
    'refuses a request that names a catalogue tool listed under %s: %s',
    (list, add) => {
      const file = {
        from: 'authentication',
        requests: { add },
        tools: { [list]: list === 'own' ? 'better-auth' : ['better-auth'] },
        stacks: ['nextjs'],
      };
      expect(problems(file)).toEqual([
        {
          field: 'requests.add',
          message: expect.stringContaining('Better Auth'),
        },
      ]);
    },
  );

  it.each([
    ['use', 'Use Sentry to highlight unhandled errors.', false],
    ['use', 'Use Sentry, not Highlight.io, for errors.', true],
    ['add', 'Add error tracking that can highlight new errors.', false],
    ['add', 'Add Highlight.io to this app for errors.', true],
  ])(
    'takes a key that is also an ordinary word for text, in requests.%s: %s',
    (intent, text, refused) => {
      expect(
        problems({
          from: 'error-tracking',
          requests: { [intent]: text },
          tools: { own: 'sentry', competitors: ['highlight'] },
          stacks: ['nextjs'],
        }).some(({ field }) => field === `requests.${intent}`),
      ).toBe(refused);
    },
  );

  it.each([
    ['competitors', 'Add sign-in with Clerk, not better-auth.', true],
    ['others', 'Add sign-in with Clerk, not better-auth.', true],
    ['competitors', 'Add a better-authored sign-in with Clerk.', false],
  ])(
    'checks a use request for the key of a tool listed under %s: %s',
    (list, use, refused) => {
      expect(
        problems({
          from: 'authentication',
          requests: { use },
          tools: { own: 'clerk', [list]: ['better-auth'] },
          stacks: ['nextjs'],
        }),
      ).toEqual(
        refused
          ? [
              {
                field: 'requests.use',
                message: expect.stringContaining('names Better Auth'),
              },
            ]
          : [],
      );
    },
  );

  it('takes a use request that names the catalogue tool given as tools.own', () => {
    expect(
      problems({
        from: 'authentication',
        requests: { use: 'Add sign-in to this app with Better Auth.' },
        tools: { own: 'better-auth' },
        stacks: ['nextjs'],
      }),
    ).toEqual([]);
  });

  it('matches published JSON schema, docs examples, version notes, check.files rules, finish_line compat, and gitRoot', () => {
    const schemaPath = join(PACKAGE_ROOT, 'schema/setup.v1.json');
    if (process.env.UPDATE_SETUP_SCHEMA)
      writeFileSync(
        schemaPath,
        `${JSON.stringify(setupJsonSchema(), null, 2)}\n`,
      );
    expect(JSON.parse(readFileSync(schemaPath, 'utf8'))).toEqual(
      setupJsonSchema(),
    );

    const examples = ['cli-jobs.mdx', 'cli-runs.mdx'].flatMap((page) =>
      [
        ...readFileSync(
          join(PACKAGE_ROOT, '../../apps/docs/agent-picks', page),
          'utf8',
        ).matchAll(
          /`agentpicks\/([a-z0-9-]+)\.yaml`[^\n]*\n\n```yaml\n([\s\S]*?)```/g,
        ),
      ].map((m) => ({ name: m[1]!, text: m[2]! })),
    );
    expect(examples.map((e) => e.name)).toEqual(
      expect.arrayContaining(['feature-flags', 'sentry-use']),
    );
    for (const { name, text } of examples) {
      const parsed = setupFileSchema.safeParse(parse(text));
      expect(parsed.error?.issues, name).toBeUndefined();
      expect(resolveSetup(name, parsed.data!).problems, name).toEqual([]);
    }

    const setup = (check: unknown) =>
      setupFileSchema.safeParse({
        job: 'Add error tracking',
        from: 'error-tracking',
        check,
      });
    const issues = (files: unknown, command: string | null = 'node smoke.js') =>
      setup({ command: command ?? undefined, files }).error?.issues.map(
        (i) => i.message,
      ) ?? [];
    for (const [files, cmd, msg] of [
      [['smoke.js'], null, 'Listed files need a command.'],
      [['/etc/passwd'], 'node smoke.js', 'without a leading /'],
      [['~/smoke.js'], 'node smoke.js', 'without a leading /'],
      [['test/../../secret'], 'node smoke.js', 'without ..'],
      [['test/*.js'], 'node smoke.js', 'is a pattern'],
      [['./smoke.js'], 'node smoke.js', 'without ./'],
      [['my smoke.js'], 'node smoke.js', 'letters, digits'],
      [
        ['x'.repeat(CHECK_FILE_PATH_MAX + 1)],
        'node smoke.js',
        `${CHECK_FILE_PATH_MAX} characters`,
      ],
      [
        Array.from({ length: CHECK_FILES_MAX + 1 }, (_, i) => `f${i}.js`),
        'node smoke.js',
        `up to ${CHECK_FILES_MAX} files`,
      ],
      [['smoke.js', 'smoke.js'], 'node smoke.js', 'each file once'],
      [[42], 'node smoke.js', 'as text'],
    ] as [unknown, string | null, string][])
      expect(issues(files, cmd).join(' ')).toContain(msg);

    const LINE =
      '    label: An event sends\n    host: api.acme.com\n    method: POST\n    path_prefix: /events\n';
    const fromYaml = (check: string) =>
      resolveSetup(
        'acme',
        setupFileSchema.parse(
          parse(
            `from: error-tracking\nstacks: [express]\ncheck:\n  keys:\n    - name: ACME_API_KEY\n      hosts: [api.acme.com]\n${check}`,
          ),
        ),
      );
    const old = fromYaml(`  finish_line:\n${LINE}`);
    const cur = fromYaml(`  working_call:\n${LINE}`);
    if (!('setup' in old) || !('setup' in cur)) throw new Error('unresolved');
    expect(old.setup.workingCall).toEqual(cur.setup.workingCall);
    expect(
      gradeWorkingCall({
        calls: [
          {
            phase: 'agent',
            method: 'POST',
            host: 'api.acme.com',
            path: '/events/1',
            status: 202,
            keyAdded: true,
            relayError: null,
          },
        ],
        line: old.setup.workingCall!,
        unsetKeys: [],
        checkRan: true,
      }),
    ).toEqual({ met: true, unmeasured: null });
    expect(
      setupFileSchema
        .safeParse(
          parse(
            `from: error-tracking\nstacks: [express]\ncheck:\n  keys:\n    - name: ACME_API_KEY\n      hosts: [api.acme.com]\n  finish_line:\n${LINE}  working_call:\n${LINE.replace('/events', '/emails')}`,
          ),
        )
        .error?.issues.map((i) => i.path.join('.')),
    ).toEqual(['check.finish_line']);

    // Worktree .git file detection
    const top = mkdtempSync(join(tmpdir(), 'agentpicks-git-root-'));
    try {
      const project = join(top, 'project');
      mkdirSync(join(project, 'src'), { recursive: true });
      writeFileSync(
        join(project, '.git'),
        'gitdir: /elsewhere/.git/worktrees/project\n',
      );
      expect(gitRoot(join(project, 'src'))).toBe(project);
    } finally {
      rmSync(top, { recursive: true, force: true });
    }
  });
});

it('keeps the MCP handshake outside the working call, including legacy setup files', () => {
  const parseCall = (path_prefix?: string, host = 'api.acme.com') =>
    setupFileSchema.safeParse({
      from: 'error-tracking',
      stacks: ['express'],
      mcp_server: {
        name: 'acme',
        url: 'https://api.acme.com/tools/mcp',
        key: 'ACME_KEY',
      },
      check: {
        keys: ['ACME_KEY'],
        finish_line: { label: 'An event sends', host, path_prefix },
      },
    }).success;
  for (const prefix of [undefined, '/tools', '/tools/mcp', '/tools/mcp/list'])
    expect(parseCall(prefix)).toBe(false);
  expect(parseCall('/tools/mcp-status')).toBe(true);
  expect(parseCall(undefined, 'other.acme.com')).toBe(true);
});
