/**
 * ABOUTME: The setup file checks: `agentpicks validate`, which checks setup files against the schema
 * and the catalogue, and `agentpicks schema`, which prints the JSON Schema they are checked with.
 */
import { join, relative } from 'node:path';

import {
  findSetup,
  formatProblem,
  readSetupFile,
  readSetupFiles,
  SETUPS_DIR,
  setupsRoot,
  writeOne,
  type SetupOnDisk,
} from '../setup/files';
import {
  newerFieldsNote,
  newestSetupNeed,
  setupJsonSchema,
} from '../setup/schema';
import { UsageError } from './errors';
import { RUNNER } from './help';
import { agentEditedFilesWarning } from './init-check';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { jsonText } from './terminal-text';

/**
 * One setup file as `validate --json` prints it: its problems, what it warns of without failing, and the version it
 * needs when that is new.
 */
interface ValidatedFile {
  path: string;
  valid: boolean;
  /** The agentpicks version the file needs when a feature it uses is new in this minor release (`newestSetupNeed`). */
  needs: string | null;
  /** Each problem, with the field it is in; null for a setup named that isn't there. */
  problems: { field: string | null; message: string }[];
  /** Each warning, which leaves the file valid: check files that agents often edit (`agentEditedFilesWarning`). */
  warnings: string[];
}

/**
 * `agentpicks validate [job…] [--json]`: checks every setup file in the repository, or the ones named, against
 * the schema and the catalogue. Exits non-zero when any fails, naming its file and field. `--json` prints one object
 * with a count and each file's problems instead of the lines.
 */
export function validateCommand(argv: string[], ctx: CliContext): number {
  const json = argv.includes('--json');
  const names = argv.filter((arg) => arg !== '--json');
  const flag = names.find((arg) => arg.startsWith('-'));
  if (flag)
    throw new UsageError(
      `${agentpicksInvocation(ctx.io.env)} validate takes jobs and --json, not ${flag}.`,
    );
  const root = setupsRoot(ctx.cwd);
  // A file named by path is read alone, as `run <path>` reads it, so a twin name doesn't fail it.
  const files: (SetupOnDisk | { path: string; error: string })[] =
    names.length > 0
      ? names.map((arg) => {
          try {
            return readSetupFile(findSetup(arg, ctx.cwd));
          } catch (error) {
            if (!(error instanceof UsageError)) throw error;
            return { path: arg, error: error.message };
          }
        })
      : readSetupFiles(root);
  const validated = files.map((file): ValidatedFile => {
    if ('error' in file)
      return {
        path: file.path,
        valid: false,
        needs: null,
        problems: [{ field: null, message: file.error }],
        warnings: [],
      };
    return {
      path: relative(ctx.cwd, file.path) || file.path,
      valid: file.problems.length === 0,
      needs:
        file.problems.length === 0 && file.content
          ? newestSetupNeed(file.content, RUNNER.version, file.written)
          : null,
      problems: file.problems,
      warnings: [agentEditedFilesWarning(file.content?.check?.files)].filter(
        (warning) => warning !== null,
      ),
    };
  });
  const valid = validated.filter((file) => file.valid).length;
  const code = valid === validated.length ? 0 : 1;
  if (json) {
    ctx.out(
      jsonText(
        { valid, total: validated.length, files: validated },
        ctx.io.env,
      ),
    );
    return code;
  }
  if (files.length === 0) {
    ctx.out(
      `${join(root, SETUPS_DIR)} has no job files. ${writeOne(ctx.io.env)}`,
    );
    return 0;
  }
  files.forEach((file, i) => {
    if ('error' in file) ctx.err(file.error);
    else if (file.problems.length === 0) {
      const note =
        file.content &&
        newerFieldsNote(file.content, RUNNER.version, file.written);
      ctx.out(`${validated[i]!.path}: valid${note ? `, ${note}` : ''}`);
    } else
      for (const problem of file.problems)
        ctx.err(formatProblem(file.path, problem, ctx.cwd));
    for (const warning of validated[i]!.warnings)
      ctx.err(`${validated[i]!.path}: ${warning}`);
  });
  const count = files.length;
  ctx.out(`${valid} of ${count} job file${count === 1 ? '' : 's'} valid.`);
  return code;
}

/** `agentpicks schema`: the setup file's JSON Schema, as schema/setup.v1.json in the package holds it. */
export function schemaCommand(argv: string[], ctx: CliContext): number {
  // Arguments are never echoed: a key pasted after the command would be printed.
  if (argv.length > 0)
    throw new UsageError(
      `${agentpicksInvocation(ctx.io.env)} schema takes no arguments.`,
    );
  ctx.out(jsonText(setupJsonSchema(), ctx.io.env));
  return 0;
}
