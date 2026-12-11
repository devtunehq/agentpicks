/**
 * ABOUTME: Covers resolving a setup file against the catalogue: `from` inheritance, catalogue tool
 * keys, full tool entries and the early stop their signals add, what makes a setup custom, and the
 * named problems for a missing job, request or tool, an unknown key, and a stack the setup can't use.
 */
import { describe, expect, it } from 'vitest';

import { findCategoryRequests } from '../catalogue/categories';
import { NEVER_PATTERN, resolveSetup, type ResolvedSetup } from './resolve';
import {
  CONFIG_NAME_MESSAGE,
  PACKAGE_NAME_MESSAGE,
  PATTERN_MESSAGE,
} from './rules';
import { setupFileSchema, type SetupFile } from './schema';

const ERROR_TRACKING = findCategoryRequests('error-tracking')!;

function resolved(name: string, file: unknown): ResolvedSetup {
  const result = resolveSetup(name, setupFileSchema.parse(file));
  expect(result.problems).toEqual([]);
  return (result as { setup: ResolvedSetup }).setup;
}

function problems(file: unknown) {
  return resolveSetup('broken', setupFileSchema.parse(file)).problems;
}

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

describe('resolveSetup', () => {
  it('inherits a category’s job, add request and early stop with from, and uploads as it', () => {
    const setup = resolved('errors', {
      from: 'error-tracking',
      stacks: ['nextjs'],
    });
    expect(setup).toMatchObject({
      name: 'errors',
      from: 'error-tracking',
      id: null,
      job: 'Error tracking',
      category: ERROR_TRACKING,
      request: { intent: 'add', text: ERROR_TRACKING.prompts[0].text },
      earlyStop: ERROR_TRACKING.earlyStop,
      customReason: null,
      stacks: [expect.objectContaining({ slug: 'nextjs' })],
      repo: null,
      agents: null,
      runs: null,
    });
  });

  it('makes a job custom when it rewords a request or gives a tool its own signals', () => {
    expect(
      resolved('errors', {
        from: 'error-tracking',
        requests: { add: 'Add error tracking with source maps.' },
      }),
    ).toMatchObject({
      category: null,
      customReason: "its add request isn't error-tracking's",
      request: { text: 'Add error tracking with source maps.' },
      earlyStop: ERROR_TRACKING.earlyStop,
    });
    const edited = resolved('errors', {
      from: 'error-tracking',
      tools: { own: FLAGS.own, competitors: ['sentry'] },
    });
    expect(edited.category).toBeNull();
    expect(edited.customReason).toBe('it gives acme-flags signals of its own');
    expect(edited.earlyStop.installPattern).toBe(
      `${ERROR_TRACKING.earlyStop.installPattern}|"@acme/flags"|"@acme/|"acme-flags"`,
    );
  });

  it('makes a job that leaves out a request (null) custom, and refuses leaving out add, the one a run asks', () => {
    expect(
      resolved('errors', {
        from: 'error-tracking',
        requests: { hosted: null },
      }),
    ).toMatchObject({
      category: null,
      customReason: "it leaves out error-tracking's hosted request",
      request: { text: ERROR_TRACKING.prompts[0].text },
    });
    // improve, which error-tracking doesn't ask, left out is the category as published.
    expect(
      resolved('error-tracking', {
        from: 'error-tracking',
        requests: { improve: null },
      }).customReason,
    ).toBeNull();
    expect(
      problems({ from: 'error-tracking', requests: { add: null } }),
    ).toEqual([
      {
        field: 'requests.add',
        message:
          "A run asks the add request, so it can't be left out. Give it, or delete the line to inherit from:'s.",
        // Only a run refuses it: push saves the copy with add left out.
        runOnly: true,
      },
    ]);
  });

  it('builds a job of your own’s early stop from its tools’ package and config names', () => {
    const setup = resolved('flags', {
      job: 'Add feature flags',
      requests: { add: 'Add feature flags to this app.' },
      tools: FLAGS,
      stacks: ['nextjs', 'express'],
    });
    expect(setup).toMatchObject({
      from: null,
      job: 'Add feature flags',
      category: null,
      customReason: 'it has its own job',
      request: { intent: 'add', text: 'Add feature flags to this app.' },
      earlyStop: {
        installPattern:
          '"@acme/flags"|"@acme/|"acme-flags"|"launchdarkly-node-server-sdk"',
        codePattern: 'ACME_FLAGS_KEY|api\\.acme\\.dev',
      },
    });
    expect(setup.stacks!.map((env) => env.slug)).toEqual(['nextjs', 'express']);
  });

  it('runs a job of your own with no package or config name to watch for, whose picks DevTune reads by name', () => {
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
    // A from category's own early stop still watches, so the same tool is fine there.
    expect(
      resolved('errors', {
        from: 'error-tracking',
        tools: watchless.tools,
      }).earlyStop.installPattern,
    ).toBe(ERROR_TRACKING.earlyStop.installPattern);
    expect(NEVER_PATTERN).toBe('__no-pick__');
  });

  it('keeps a tool yielding to a catalogue tool, listed or the category’s, out of the early stop', () => {
    const mine = {
      key: 'mine',
      name: 'Mine',
      signals: { packages: { npm: ['mine-sdk'] }, yieldsTo: ['sentry'] },
    };
    for (const competitors of [['sentry'], []])
      expect(
        resolved('errors', {
          from: 'error-tracking',
          tools: { own: mine, competitors },
        }).earlyStop.installPattern,
      ).not.toContain('mine-sdk');
  });

  it('holds a job to the app’s rules: own keys, no yield loops, requests that name no measured tool', () => {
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
      }),
    ).toEqual([
      {
        field: 'tools.own.key',
        message:
          "sentry is a tool of the common job error-tracking in DevTune's catalogue. Name it by its key alone (sentry), or give your entry another key.",
      },
    ]);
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
          own: { ...(FLAGS.own as object), signals: { configNames: ['ACME'] } },
          competitors: [loop('one', 'two'), loop('two', 'one')],
        },
      }),
    ).toEqual([
      {
        field: 'tools',
        message:
          "Tools' yieldsTo loop back on themselves, so no run could be classified. Remove a yieldsTo from the loop.",
      },
      {
        field: 'requests.hosted',
        message:
          'It holds a link or domain, which DevTune refuses in a request. Name the job without it.',
      },
      {
        field: 'requests.add',
        message:
          'It names Acme Flags, a tool this job measures, so a run would test that name, not the job. Reword it without the tool.',
      },
      {
        field: 'requests.hosted',
        message: expect.stringMatching(/^It names Acme Flags,/),
      },
    ]);
  });

  it('refuses what DevTune refuses in a job line or request: a link, code characters, an env-style name', () => {
    expect(
      problems({
        job: 'Add flags from https://flags.example',
        requests: {
          add: 'Add feature flags, reading process.env for the key.',
          recommend: 'Recommend flags, then set FLAGS_API_KEY.',
        },
        tools: FLAGS,
        stacks: ['nextjs'],
      }).map((problem) => problem.field),
    ).toEqual(['job', 'requests.add', 'requests.recommend']);
    expect(
      problems({
        job: 'Add flags that keep secrets and API keys out of logs',
        tools: FLAGS,
        requests: { add: 'Add feature flags to this app.' },
        stacks: ['nextjs'],
      }),
    ).toEqual([]);
  });

  it.each([
    [
      { requests: { add: 'Add it.' } },
      'requests.add',
      'Write at least 8 characters.',
    ],
    [
      { signals: { importPatterns: ['(?=lookahead)'] } },
      'tools.own.signals.importPatterns[0]',
      PATTERN_MESSAGE,
    ],
    [
      { signals: { configFiles: ['x'.repeat(201)] } },
      'tools.own.signals.configFiles[0]',
      PATTERN_MESSAGE,
    ],
    [
      { signals: { packages: { npm: ['*'] } } },
      'tools.own.signals.packages.npm[0]',
      PACKAGE_NAME_MESSAGE,
    ],
    [
      { signals: { packages: { gem: ['@/'] } } },
      'tools.own.signals.packages.gem[0]',
      PACKAGE_NAME_MESSAGE,
    ],
    [
      { signals: { configNames: ['--help'] } },
      'tools.own.signals.configNames[0]',
      CONFIG_NAME_MESSAGE,
    ],
    [
      { signals: { configNames: ['K'] } },
      'tools.own.signals.configNames[0]',
      CONFIG_NAME_MESSAGE,
    ],
    [
      { signals: { commandPatterns: [''] } },
      'tools.own.signals.commandPatterns[0]',
      PATTERN_MESSAGE,
    ],
    [
      { signals: { configNames: ["ACME 'KEY'"] } },
      'tools.own.signals.configNames[0]',
      CONFIG_NAME_MESSAGE,
    ],
  ])('refuses %j, naming the field', (change, field, message) => {
    const { requests, signals } = change as {
      requests?: object;
      signals?: object;
    };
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
      parsed.error?.issues.map((issue) => ({
        field: issue.path
          .map((key, i) =>
            typeof key === 'number'
              ? `[${key}]`
              : `${i ? '.' : ''}${String(key)}`,
          )
          .join(''),
        message: issue.message,
      })),
    ).toEqual([{ field, message }]);
  });

  it("counts a catalogue tool the linked job measures beside your tool and competitors as one a run here can't recognise", () => {
    const job = {
      job: 'Add feature flags',
      requests: { add: 'Add feature flags to this app.' },
      tools: {
        own: {
          key: 'acme-flags',
          name: 'Acme Flags',
          signals: { packages: { npm: ['@acme/flags'] } },
        },
      },
      stacks: ['nextjs'],
    };
    // PostHog is neither yours nor a competitor, so the file can't name it, and DevTune sends no signals for it.
    const held = [
      { tool_key: 'acme-flags', display_name: 'Acme Flags', signals: {} },
      { tool_key: 'posthog', display_name: 'PostHog', signals: null },
    ];
    expect(resolveSetup('flags', job, held)).toMatchObject({
      setup: { unrecognised: ['posthog'] },
    });
    expect(resolveSetup('flags', job)).toMatchObject({
      setup: { unrecognised: [] },
    });
  });

  it("takes a key DevTune holds without signals as a catalogue tool, checks requests against a key's names, and needs no early stop for one", () => {
    const job = {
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
    // A key this version doesn't know, which the linked DevTune setup holds as a catalogue tool. Acme Flags yields
    // to it, so no entry stops a run early, which a tool by key excuses.
    const held = [
      { tool_key: 'hogflags', display_name: 'Hog Flags', signals: null },
    ];
    expect(resolveSetup('flags', job, held)).toMatchObject({
      setup: { unrecognised: ['hogflags'] },
    });
    expect(resolveSetup('flags', job)).toEqual({
      problems: [
        {
          field: 'tools.competitors[0]',
          message: expect.stringMatching(/update agentpicks\.$/),
        },
      ],
    });
    // A request naming the tool by its key or by DevTune's name for it.
    for (const text of ['Would hogflags fit?', 'Would Hog Flags fit?'])
      expect(
        resolveSetup(
          'flags',
          { ...job, requests: { ...job.requests, recommend: text } },
          held,
        ),
      ).toEqual({
        problems: [
          {
            field: 'requests.recommend',
            message: expect.stringMatching(
              /^It names Hog Flags, a tool this job measures/,
            ),
          },
        ],
      });
  });
});
