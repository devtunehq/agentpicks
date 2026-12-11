/**
 * ABOUTME: Holds `schema/setup.v1.json`, the JSON Schema the package publishes, to the setup file
 * schema it is generated from (run with UPDATE_SETUP_SCHEMA=1 to rewrite it; the commit hook formats
 * it), and checks every setup example in the CLI docs parses and resolves against the catalogue, and which files a
 * success check may list.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import { gradeWorkingCall } from '../run/test-keys';
import { resolveSetup } from './resolve';
import { CHECK_FILE_PATH_MAX, CHECK_FILES_MAX } from './rules';
import { newerFieldsNote, setupFileSchema, setupJsonSchema } from './schema';

const PACKAGE_ROOT = join(__dirname, '../..');

/** The CLI docs pages whose setup examples customers copy. */
const SETUP_EXAMPLE_PAGES = ['cli-setups.mdx', 'cli-runs.mdx'].map((page) =>
  join(PACKAGE_ROOT, '../../apps/docs/agent-picks', page),
);

/** The YAML blocks in the CLI docs that follow a line naming a setup file (`agentpicks/<name>.yaml`). */
function docsSetups(): { name: string; text: string }[] {
  return SETUP_EXAMPLE_PAGES.flatMap((page) =>
    [
      ...readFileSync(page, 'utf8').matchAll(
        /`agentpicks\/([a-z0-9-]+)\.yaml`[^\n]*\n\n```yaml\n([\s\S]*?)```/g,
      ),
    ].map((match) => ({ name: match[1]!, text: match[2]! })),
  );
}

describe('the job file schema', () => {
  it('is published as schema/setup.v1.json (rerun with UPDATE_SETUP_SCHEMA=1 after changing the schema)', () => {
    const path = join(PACKAGE_ROOT, 'schema/setup.v1.json');
    if (process.env.UPDATE_SETUP_SCHEMA)
      writeFileSync(path, `${JSON.stringify(setupJsonSchema(), null, 2)}\n`);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(setupJsonSchema());
  });

  it('accepts every job example in the CLI docs, which resolves with no problems', () => {
    const examples = docsSetups();
    expect(examples.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['feature-flags', 'sentry-use']),
    );
    for (const { name, text } of examples) {
      const parsed = setupFileSchema.safeParse(parse(text));
      expect(parsed.error?.issues, name).toBeUndefined();
      expect(resolveSetup(name, parsed.data!).problems, name).toEqual([]);
    }
  });

  it('names the highest version a job needs when it is new in the running minor release', () => {
    const file = (agents: string[]) =>
      setupFileSchema.parse({
        job: 'Add error tracking',
        from: 'error-tracking',
        agents,
      });
    expect(
      newerFieldsNote(
        { ...file(['claude-code', 'antigravity']), check: {} },
        '0.6.2',
      ),
    ).toBe('needs agentpicks 0.6.0 or later to run');
    expect(newerFieldsNote(file(['claude-code', 'codex']), '0.6.2')).toBeNull();
    expect(newerFieldsNote(file(['antigravity', 'muse-code']), '0.7.0')).toBe(
      'needs agentpicks 0.7.0 or later to run',
    );
  });

  it('names no version the previous minor release or an older one reads', () => {
    const file = setupFileSchema.parse({
      job: 'Add error tracking',
      from: 'error-tracking',
      requests: { use: 'Add Sentry error tracking to this app.' },
      check: {},
      agents: ['antigravity', 'muse-code'],
      tools: { own: 'sentry' },
    });
    expect(newerFieldsNote(file, '0.8.0')).toBeNull();
    expect(newerFieldsNote(file, '1.0.0')).toBeNull();
  });
});

describe("a success check's files", () => {
  const setup = (check: unknown) =>
    setupFileSchema.safeParse({
      job: 'Add error tracking',
      from: 'error-tracking',
      check,
    });
  const issues = (files: unknown, command: string | null = 'node smoke.js') =>
    setup({ command: command ?? undefined, files }).error?.issues.map(
      (issue) => issue.message,
    ) ?? [];

  it('takes paths from the test app root with a command, and needs 0.11.0', () => {
    const parsed = setup({
      command: 'node smoke.js',
      files: ['smoke.js', 'test/helpers.js', '.config/@acme/a+b_c-1.json'],
    });
    expect(parsed.error).toBeUndefined();
    expect(newerFieldsNote(parsed.data!, '0.11.0')).toBe(
      'needs agentpicks 0.11.0 or later to run',
    );
    expect(setup({ files: [] }).success).toBe(true);
    expect(
      issues(['x'.repeat(CHECK_FILE_PATH_MAX)]).concat(
        issues(Array.from({ length: CHECK_FILES_MAX }, (_, i) => `f${i}.js`)),
      ),
    ).toEqual([]);
  });

  it.each([
    [
      'files without a command',
      ['smoke.js'],
      null,
      'Listed files need a command.',
    ],
    [
      'an absolute path',
      ['/etc/passwd'],
      'node smoke.js',
      'without a leading /',
    ],
    ['a home path', ['~/smoke.js'], 'node smoke.js', 'without a leading /'],
    ['a drive', ['C:/smoke.js'], 'node smoke.js', 'without a leading /'],
    [
      'a backslash path',
      ['\\\\share\\x'],
      'node smoke.js',
      'without a leading /',
    ],
    ['a .. step', ['test/../../secret'], 'node smoke.js', 'without ..'],
    ['a glob', ['test/*.js'], 'node smoke.js', 'is a pattern'],
    ['a brace glob', ['{a,b}.js'], 'node smoke.js', 'is a pattern'],
    ['a ./ step', ['./smoke.js'], 'node smoke.js', 'without ./'],
    ['a trailing /', ['test/'], 'node smoke.js', 'without ./'],
    ['a space', ['my smoke.js'], 'node smoke.js', 'letters, digits'],
    ['two lines', ['a.js\nb.js'], 'node smoke.js', 'letters, digits'],
    ['a trailing newline', ['smoke.js\n'], 'node smoke.js', 'letters, digits'],
    ['surrounding spaces', [' smoke.js '], 'node smoke.js', 'letters, digits'],
    [
      'a path over its length',
      ['x'.repeat(CHECK_FILE_PATH_MAX + 1)],
      'node smoke.js',
      `${CHECK_FILE_PATH_MAX} characters`,
    ],
    [
      'too many files',
      Array.from({ length: CHECK_FILES_MAX + 1 }, (_, i) => `f${i}.js`),
      'node smoke.js',
      `up to ${CHECK_FILES_MAX} files`,
    ],
    [
      'a file twice',
      ['smoke.js', 'smoke.js'],
      'node smoke.js',
      'each file once',
    ],
    ['a path that is not text', [42], 'node smoke.js', 'as text'],
  ])('refuses %s', (_, files, command, message) => {
    expect(issues(files, command).join(' ')).toContain(message);
  });
});

describe('a job file agentpicks 0.15.0 pulled', () => {
  const file = (check: string) =>
    resolveSetup(
      'acme',
      setupFileSchema.parse(
        parse(
          `from: error-tracking\nstacks: [express]\ncheck:\n  keys:\n    - name: ACME_API_KEY\n      hosts: [api.acme.com]\n${check}`,
        ),
      ),
    );
  const LINE =
    '    label: An event sends\n    host: api.acme.com\n    method: POST\n    path_prefix: /events\n';

  it('reads its check.finish_line as check.working_call, and its line grades the same', () => {
    const old = file(`  finish_line:\n${LINE}`);
    const current = file(`  working_call:\n${LINE}`);
    if (!('setup' in old) || !('setup' in current))
      throw new Error('unresolved');
    expect(old.setup.workingCall).toEqual(current.setup.workingCall);
    const calls = [
      {
        phase: 'agent' as const,
        method: 'POST',
        host: 'api.acme.com',
        path: '/events/1',
        status: 202,
        keyAdded: true,
        relayError: null,
        at: '2026-12-11T09:00:00Z',
      },
    ];
    const grade = (line: typeof old.setup.workingCall) =>
      gradeWorkingCall({
        calls,
        line: line!,
        unsetKeys: [],
        checkRan: true,
      });
    expect(grade(old.setup.workingCall)).toEqual({
      met: true,
      unmeasured: null,
    });
    expect(grade(old.setup.workingCall)).toEqual(
      grade(current.setup.workingCall),
    );
  });

  it('refuses both names with different calls, naming finish_line', () => {
    const parsed = setupFileSchema.safeParse(
      parse(
        `from: error-tracking\nstacks: [express]\ncheck:\n  keys:\n    - name: ACME_API_KEY\n      hosts: [api.acme.com]\n  finish_line:\n${LINE}  working_call:\n${LINE.replace('/events', '/emails')}`,
      ),
    );
    expect(parsed.error?.issues.map((issue) => issue.path.join('.'))).toEqual([
      'check.finish_line',
    ]);
  });
});
