/**
 * ABOUTME: `agentpicks init`'s success check questions: the check command (`--check`) and the files it uses
 * (`--check-files`), each read as the setup file's `check` takes it, and the refusals of either flag without what it
 * goes with.
 */
import { checkCommandSchema, checkFilesSchema } from '../setup/rules';
import { UsageError } from './errors';
import type { Question, Wizard } from './init-wizard';

/** The check command question: a command the setup file's `check.command` takes (`checkCommandSchema`), or none. */
export function checkQuestion(wizard: Wizard): Question<string | null> {
  return {
    label: 'Check command',
    intro:
      'Give a command to check your tool in the test app after the agent runs, or enter none.',
    fallback: 'none',
    flag: '--check',
    given: wizard.flags.check,
    read: (answer) => {
      if (answer === 'none') return { value: null };
      const parsed = checkCommandSchema.safeParse(answer);
      return parsed.success
        ? { value: parsed.data }
        : { problem: `${parsed.error.issues[0]!.message} Or answer none.` };
    },
  };
}

/**
 * The question of the files the check command uses, comma- or space-separated, each a path the setup file's
 * `check.files` takes (`checkFilesSchema`), or none.
 */
export function checkFilesQuestion(wizard: Wizard): Question<string[] | null> {
  return {
    label: 'Check files',
    intro:
      'List the files your check command uses, from the test app root, separated by commas or spaces, or enter none.',
    fallback: 'none',
    flag: '--check-files',
    given: wizard.flags['check-files'],
    read: (answer) => {
      if (answer === 'none') return { value: null };
      const parsed = checkFilesSchema.safeParse(
        answer.split(/[\s,]+/).filter(Boolean),
      );
      return parsed.success
        ? { value: parsed.data.length ? parsed.data : null }
        : { problem: `${parsed.error.issues[0]!.message} Or answer none.` };
    },
  };
}

/** The refusal of --check-files for a setup with no check command. */
export const filesWithoutCheck = () =>
  new UsageError(
    '--check-files goes with a check command. Pass --check too, or leave out --check-files.',
  );

/** The refusal of --check for a setup with no use request, from --use none or a use question answered none. */
export const checkWithoutUse = () =>
  new UsageError(
    '--check goes with a use request. Leave out --use none, or leave out --check.',
  );
