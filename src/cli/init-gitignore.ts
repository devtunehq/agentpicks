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
  const ignored = spawnSync('git', ['check-ignore', '-q', '--', RULE], {
    cwd: wizard.cwd,
  });
  if (ignored.status !== 1) return;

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
  try {
    const text = readFileSync(file, 'utf8');
    if (text.split(/\r?\n/).includes(RULE)) return;
    const newline = text && !text.endsWith('\n') ? '\n' : '';
    appendFileSync(file, `${newline}${RULE}\n`);
    wizard.out(`Added ${RULE} to .gitignore`);
  } finally {
    closeSync(file);
  }
}

const NOT_WRITABLE = new Set(['EACCES', 'EPERM', 'EROFS']);

function isNotWritable(error: unknown) {
  return (
    error instanceof Error &&
    'code' in error &&
    NOT_WRITABLE.has(String(error.code))
  );
}
