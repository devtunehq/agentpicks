/** ABOUTME: Reads file names from the headers real git writes, including the names it quotes or ends with a tab. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { appliedFile, deletedPaths, diffFiles } from './diff';

const repo = mkdtempSync(join(tmpdir(), 'agentpicks-diff-'));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

const git = (...args: string[]) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: 'a',
      GIT_AUTHOR_EMAIL: 'a@example.com',
      GIT_COMMITTER_NAME: 'a',
      GIT_COMMITTER_EMAIL: 'a@example.com',
    },
  });

const NAMES = [
  'plain.ts',
  'my file.ts',
  'a"b.ts',
  '日本.ts',
  'café menu.ts',
  'tab\there.ts',
  'back\\slash.ts',
  '"quoted"',
];

describe('file names in a git diff', () => {
  it.each(NAMES)('reads %j as added, edited and deleted', (name) => {
    const change = (text: string | null) => {
      if (text === null) rmSync(join(repo, name));
      else writeFileSync(join(repo, name), text);
      git('add', '-A');
      const diff = git('diff', '--cached', '--no-renames');
      git('commit', '-qm', 'change');
      return diff;
    };
    git('init', '-q');

    const added = change('one\n');
    expect(diffFiles(added).map((file) => file.path)).toEqual(['', name]);
    expect(appliedFile(added, name, '')).toBe('one\n');

    const edited = change('one\ntwo\n');
    expect(diffFiles(edited).at(-1)).toMatchObject({
      path: name,
      added: ['two'],
    });
    expect(appliedFile(edited, name, 'one\n')).toBe('one\ntwo\n');

    expect(deletedPaths(change(null))).toEqual([name]);
  });
});
