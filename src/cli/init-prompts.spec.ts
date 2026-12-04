/**
 * ABOUTME: Drives init's test-target choices and readline prompts against temporary repositories.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setupEnvironments } from '../catalogue/environments';
import { SETUP_AGENTS } from '../setup/schema';
import { FAKE_HOME, fakeHost } from './fake-host';
import { ANTHROPIC_KEY, initFixture, MACHINE } from './init-test-fixture';
import { main } from './main';
import { SELF_RUN_AGENTS } from './self-run-agents';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-prompts-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const { write, git, commitApp, nextApp, context, setup, validates } =
  initFixture(() => dir);

function expressApp() {
  const app = { name: 'shop', dependencies: { express: '5.1.0' } };
  write('package.json', JSON.stringify(app));
  write('package-lock.json', '{"lockfileVersion":3}');
  git('init', '-q');
  commitApp();
}

describe('where to test', () => {
  it.each([
    {
      outcome:
        'accepts the detected stack after a tool is chosen at the prompt',
      flags: [],
      answers: ['5', '1', ...Array<string>(7).fill('')],
      prompt: 'Where to test [express]: ',
      written: { stacks: ['express'] },
    },
    {
      outcome:
        'writes the repository when explicitly selected after choosing a tool',
      flags: [],
      answers: ['5', '1', '', 'repo', ...Array<string>(5).fill('')],
      prompt: 'Where to test [express]: ',
      written: { repo: '.' },
    },
    {
      outcome:
        'accepts the repository when there is no detected or chosen tool',
      flags: [],
      answers: ['5', 'none', ...Array<string>(5).fill('')],
      prompt: 'Where to test [repo]: ',
      written: { repo: '.' },
    },
    {
      outcome: 'writes the detected stack with --tool and --yes',
      flags: ['--category', 'error-tracking', '--tool', 'sentry', '--yes'],
      answers: null,
      prompt: undefined,
      written: { stacks: ['express'] },
    },
    {
      outcome: 'offers the detected stack at the prompt with --tool',
      flags: ['--tool', 'sentry'],
      answers: ['5', ...Array<string>(7).fill('')],
      prompt: 'Where to test [express]: ',
      written: { stacks: ['express'] },
    },
  ])('$outcome', async ({ flags, answers, prompt, written }) => {
    expressApp();
    const { ctx, errors, questions } = context(
      MACHINE(),
      answers && [...answers, ''],
    );
    expect(await main(['init', ...flags], ctx), errors.join('\n')).toBe(0);
    expect(questions.find((line) => line.startsWith('Where to test'))).toBe(
      prompt,
    );
    const file = setup('error-tracking');
    expect(file).toMatchObject(written);
    expect('repo' in written ? file.stacks : file.repo).toBeUndefined();
  });

  it('omits repo from the empty-directory prompt and rejects a typed repo', async () => {
    const { ctx, lines, questions, errors } = context(fakeHost(), [
      'repo',
      '.',
      '',
    ]);
    expect(
      await main(
        [
          'init',
          '--category',
          'error-tracking',
          '--tool',
          'none',
          '--competitors',
          'all',
          '--agent',
          'any',
          '--runs',
          '1',
          '--name',
          'empty',
        ],
        ctx,
      ),
    ).toBe(0);
    expect(questions).toEqual(Array(3).fill('Where to test [nextjs]: '));
    expect(lines).toContain(
      'Choose all stacks (all), or stack numbers or ranges separated by commas (1, 3-4).',
    );
    expect(errors).toEqual(
      Array(2).fill(
        'This directory is outside a git repository. Choose a stack.',
      ),
    );
    expect(setup('empty')).toEqual({
      from: 'error-tracking',
      stacks: ['nextjs'],
    });
  });

  it('refuses --repo . outside git before asking or writing', async () => {
    const { ctx, questions, errors } = context(fakeHost(), []);
    expect(await main(['init', '--repo', '.'], ctx)).toBe(1);
    expect(questions).toEqual([]);
    expect(errors).toEqual([
      '--repo: This directory is outside a git repository. Pass --stack nextjs, or run agentpicks init inside a git repository.',
    ]);
  });

  it.each([
    {
      answer: 'all',
      written: { stacks: setupEnvironments('payments').map((env) => env.slug) },
    },
    { answer: 'repo', written: { repo: '.' } },
    { answer: '.', written: { repo: '.' } },
  ])(
    'writes $answer typed at the where-to-test question',
    async ({ answer, written }) => {
      nextApp();
      const { ctx, errors } = context(MACHINE(), [
        '2',
        'none',
        '',
        answer,
        '',
        '',
        'checkout',
        '',
      ]);
      expect(await main(['init'], ctx), errors.join('\n')).toBe(0);
      expect(errors).toEqual([]);
      const file = setup('checkout');
      expect(file).toMatchObject(written);
      expect('repo' in written ? file.stacks : file.repo).toBeUndefined();
      await validates('checkout');
    },
  );

  it('writes every stack the category runs in for --stack all, with or without the job given', async () => {
    const stacks = setupEnvironments('payments').map((env) => env.slug);
    nextApp();
    const given = context(MACHINE(), null);
    const argv = [
      'init',
      '--category',
      'payments',
      '--stack',
      'all',
      '--name',
      'checkout',
      '--yes',
    ];
    expect(await main(argv, given.ctx), given.errors.join('\n')).toBe(0);
    expect(setup('checkout').stacks).toEqual(stacks);
    const detected = context(MACHINE(), null);
    expect(
      await main(
        ['init', '--stack', 'all', '--name', 'detected', '--yes'],
        detected.ctx,
      ),
      detected.errors.join('\n'),
    ).toBe(0);
    expect(setup('detected').stacks).toEqual(
      setupEnvironments(setup('detected').from!).map((env) => env.slug),
    );
  });

  it('refuses all with other stacks, and repo as a --stack value', async () => {
    nextApp();
    for (const value of ['all,nextjs', 'repo']) {
      const { ctx, errors } = context(MACHINE(), null);
      expect(
        await main(
          ['init', '--category', 'payments', '--stack', value, '--yes'],
          ctx,
        ),
      ).toBe(1);
      expect(errors.join('\n')).toContain(
        "isn't a stack for payments. Give stack slugs, or all.",
      );
    }
  });
});

it('fits every wizard prompt on an 80-column terminal, including every detected agent', async () => {
  expressApp();
  const machine = fakeHost({
    commands: Object.fromEntries(
      SELF_RUN_AGENTS.map(({ command }) => [command, '1.2.3']),
    ),
    env: {
      ANTHROPIC_API_KEY: ANTHROPIC_KEY,
      OPENAI_API_KEY: 'openai-test-key',
      GEMINI_API_KEY: 'gemini-test-key',
      META_API_KEY: 'meta-test-key',
    },
    files: {
      [`${FAKE_HOME}/.config/opencode/opencode.json`]:
        '{"model":"openai/gpt-6-luna"}',
      [`${FAKE_HOME}/.pi/agent/settings.json`]:
        '{"defaultProvider":"openai","defaultModel":"gpt-6-luna"}',
    },
  });
  const category = context(machine, ['5', '1', ...Array<string>(8).fill('')]);
  expect(await main(['init'], category.ctx), category.errors.join('\n')).toBe(
    0,
  );
  const agentPrompt = `Agents [${SETUP_AGENTS.join(', ')}]: `;
  expect(category.questions).toEqual([
    'Category number, or your own job line: ',
    'Your tool: its number, or none [none]: ',
    'Competitors [all]: ',
    'Where to test [express]: ',
    agentPrompt,
    'Use your tool request [Enter for default]: ',
    'Check command [none]: ',
    'Runs per agent and stack [1]: ',
    'Setup file name (agentpicks/<name>.yaml) [error-tracking]: ',
    'Add agentpicks-runs/ to .gitignore? [Yes]: ',
  ]);
  expect(setup('error-tracking').agents).toEqual(SETUP_AGENTS);

  const custom = context(machine, [
    'Test observability tools',
    'Add observability to this Express app and record an error from a test route.',
    'Pick an observability tool and explain why it fits this Express app.',
    '',
    'Acme Observability for Express and Node.js Applications',
    '@acme/observability',
    '',
    '',
    '',
    'none',
    '',
    '',
  ]);
  expect(await main(['init'], custom.ctx), custom.errors.join('\n')).toBe(0);
  expect(custom.questions).toHaveLength(12);
  expect(custom.questions).toContain(agentPrompt);
  expect(custom.questions).toContain('Where to test [express]: ');
  for (const prompt of [...category.questions, ...custom.questions])
    expect(prompt.length, prompt).toBeLessThanOrEqual(80);
});
