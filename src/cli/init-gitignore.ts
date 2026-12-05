/**
 * ABOUTME: Keeps default run bundles out of git when init writes a setup in a work tree.
 */
import { spawnSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  constants,
  lstatSync,
  openSync,
  readFileSync,
} from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_OUT_DIR } from './args';
import { ask, type Wizard } from './init-wizard';

const RULE = `${DEFAULT_OUT_DIR.replace(/^\.\//, '')}/`;

/** Offers to ignore the default output when Git can check the current work tree. */
export async function ignoreRunBundles(wizard: Wizard): Promise<void> {
  if (!wizard.yes && !wizard.interactive) return;
  const git = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: wizard.cwd,
    encoding: 'utf8',
  });
  if (git.status !== 0) return;
  const root = git.stdout.replace(/\r?\n$/, '');
  const path = join(root, '.gitignore');
  const existing = lstatSync(path, { throwIfNoEntry: false });
  // Git only reads regular .gitignore files. Never follow a link to edit one.
  if (existing && !existing.isFile()) return;
  if (checkIgnore(wizard.cwd) !== 1) return;

  if (!wizard.yes) {
    const add = await ask(wizard, {
      label: `Add ${RULE} to .gitignore?`,
      fallback: 'Yes',
      read(answer) {
        switch (answer.toLowerCase()) {
          case 'y':
          case 'yes':
            return { value: true };
          case 'n':
          case 'no':
            return { value: false };
          default:
            return { problem: 'Enter yes or no.' };
        }
      },
    });
    if (!add) return;
  }

  let file: number;
  try {
    file = openSync(
      path,
      constants.O_CREAT |
        constants.O_RDWR |
        constants.O_APPEND |
        (constants.O_NOFOLLOW ?? 0),
    );
  } catch (error) {
    // The setup is already written, so a .gitignore the user can't write only costs the rule.
    if (!isNotWritable(error)) throw error;
    wizard.err(`Couldn't add ${RULE} to .gitignore: ${path} isn't writable.`);
    return;
  }
  let added = false;
  try {
    // Git said the directory isn't ignored, so the rule goes in even when the file already holds it: a later rule
    // such as `!agentpicks-runs/` negates an earlier one, and Git's last matching rule wins. Only a rule that is
    // already the file's last would change nothing.
    const text = readFileSync(file, 'utf8');
    if (text.split('\n').map(gitPattern).filter(Boolean).at(-1) !== RULE) {
      const newline = text && !text.endsWith('\n') ? '\n' : '';
      appendFileSync(file, `${newline}${RULE}\n`);
      added = true;
    }
  } finally {
    closeSync(file);
  }
  if (checkIgnore(wizard.cwd) === 0) {
    wizard.out(`Added ${RULE} to .gitignore`);
    return;
  }
  const tracked = spawnSync('git', ['ls-files', '--', RULE], {
    cwd: wizard.cwd,
    encoding: 'utf8',
  }).stdout;
  // With the rule last in the work tree's .gitignore, what still wins is a file Git tracks there, or a rule in a
  // .gitignore nearer the output directory.
  wizard.err(
    `${added ? `Added ${RULE} to .gitignore, but Git` : 'Git'} still doesn't ignore ${RULE}. ${
      tracked
        ? `Git tracks files in it: run git rm -r --cached ${RULE} to stop tracking them.`
        : `Remove the rule that un-ignores it, such as !${RULE} in a .gitignore below the work tree's root.`
    }`,
  );
}

/**
 * A .gitignore line as Git reads it: without a trailing carriage return or the unescaped spaces after the pattern.
 * Git keeps every other trailing character, a tab included, as part of the pattern.
 */
function gitPattern(line: string): string {
  const text = line.endsWith('\r') ? line.slice(0, -1) : line;
  let end = 0;
  for (let i = 0; i < text.length; i++) {
    // A backslash keeps the character after it, an escaped space included.
    if (text[i] === '\\') end = Math.min(++i + 1, text.length);
    else if (text[i] !== ' ') end = i + 1;
  }
  return text.slice(0, end);
}

/** `git check-ignore`'s exit status for the default output directory: 0 ignored, 1 not ignored, else unknown. */
function checkIgnore(cwd: string): number | null {
  return spawnSync('git', ['check-ignore', '-q', '--', RULE], { cwd }).status;
}

const NOT_WRITABLE = new Set(['EACCES', 'EPERM', 'EROFS']);

function isNotWritable(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    NOT_WRITABLE.has(String(error.code))
  );
}
