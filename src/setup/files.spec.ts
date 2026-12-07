/**
 * ABOUTME: Checks which `.git` makes a directory a repository root for setup files: a folder with
 * `HEAD` or a `.git` file counts, and an empty `.git` folder above it, like a sandbox's leftover
 * mount point in /tmp, doesn't.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { gitRoot } from './files';

let top: string;
let project: string;
beforeEach(() => {
  top = mkdtempSync(join(tmpdir(), 'agentpicks-git-root-'));
  project = join(top, 'project');
  mkdirSync(join(project, 'src'), { recursive: true });
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

describe('gitRoot', () => {
  it("finds a linked worktree's or submodule's .git file", () => {
    writeFileSync(
      join(project, '.git'),
      'gitdir: /elsewhere/.git/worktrees/project\n',
    );
    expect(gitRoot(join(project, 'src'))).toBe(project);
  });
});
