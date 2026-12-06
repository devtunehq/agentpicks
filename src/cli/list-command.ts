/**
 * ABOUTME: `agentpicks list`: the repository's setup files as a table, flagging any that fails its
 * checks, and signed in, the project's DevTune setups in the same table, with where each lives
 * (local, DevTune or both) and whether a linked pair is in sync or which side changed. Signed out,
 * or with a key that can't read setups, the table is the files alone, and a line on standard error
 * says which credential it found and how to see DevTune's. A key for another project than
 * DEVTUNE_PROJECT_ID names is refused. A table wider than the terminal prints as one block per setup instead.
 * `--json` prints the same setups as one object, whether DevTune's are among them, and why not when a credential is
 * configured; a key for another project, or one malformed, prints the object with no setups and why, exiting 1.
 */
import { join } from 'node:path';

import {
  readSetupFiles,
  SETUPS_DIR,
  setupsRoot,
  writeOne,
  type SetupOnDisk,
} from '../setup/files';
import {
  devtuneSetupFile,
  SYNC_STATE_LABELS,
  syncState,
  type SyncState,
} from '../setup/link';
import { resolveSetup, type ResolvedSetup } from '../setup/resolve';
import { devtuneConfigured } from './devtune-login';
import {
  DEVTUNE_LOGIN_REFUSALS,
  NotLoggedInError,
  UploadError,
  UsageError,
} from './errors';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { heldTools, readSetups, type DevtuneSetups } from './setup-links';
import { jsonText } from './terminal-text';

export async function listCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  // Arguments are never echoed: a key pasted after the command would be printed.
  const json = argv.length === 1 && argv[0] === '--json';
  if (argv.length > 0 && !json)
    throw new UsageError('agentpicks list takes no arguments except --json.');
  const root = setupsRoot(ctx.cwd);
  const files = readSetupFiles(root);
  let devtune: DevtuneSetups | null = null;
  // Why DevTune's setups aren't listed, as standard error says it; null when signed out with nothing configured.
  let problem: string | null = null;
  try {
    devtune = await readSetups(ctx, 'list');
  } catch (error) {
    if (error instanceof NotLoggedInError) {
      if (devtuneConfigured(ctx.io)) problem = error.message;
      ctx.err(
        problem ??
          `To list your DevTune setups here too, run ${agentpicksInvocation(ctx.io.env)} login, or set DEVTUNE_API_KEY to a project API key.`,
      );
    } else if (error instanceof UploadError) {
      problem = `DevTune setups aren't listed: ${error.message}`;
      ctx.err(problem);
    } else if (
      json &&
      DEVTUNE_LOGIN_REFUSALS.some((refusal) => error instanceof refusal)
    ) {
      // A key or project id refused as configured stops list, as it does without --json.
      ctx.out(
        jsonText(
          { devtune: false, setups: null, problem: (error as Error).message },
          ctx.io.env,
        ),
      );
      return 1;
    } else throw error;
  }
  const output = json ? jsonOutput(devtune !== null, problem) : null;
  if (devtune)
    return linkedTable(
      readSetupFiles(root, heldTools(devtune)),
      devtune,
      ctx,
      output,
    );
  const rows = files.map((file) => ({
    name: file.name,
    cells: file.setup ? setupCells(file.setup) : null,
    problem: problemOf(file),
    listed: listed(file.name, 'local', null, file.setup, problemOf(file)),
  }));
  if (output) return output(rows, ctx);
  if (files.length === 0) {
    ctx.out(
      `${join(root, SETUPS_DIR)} has no setup files. ${writeOne(ctx.io.env)}`,
    );
    return 0;
  }
  printSetups(['JOB', 'FROM', 'TESTS', 'AGENTS', 'RUNS'], rows, ctx);
  footer(files, ctx);
  return 0;
}

/** One setup as `list --json` prints it; the setup's fields are null when it fails its checks, and `problem` says why. */
interface ListedSetup {
  name: string;
  /** `local` for a file alone, `devtune` for a DevTune setup with no file, `both` for a file linked to its setup. */
  where: 'local' | 'devtune' | 'both';
  /** A linked file's sync with its DevTune setup; null for any other, or signed out. */
  sync: SyncState | null;
  job: string | null;
  from: string | null;
  stacks: string[] | null;
  repo: { path: string; ref: string | null } | null;
  /** The agents' `--agent` names; null for the one installed where it runs. */
  agents: string[] | null;
  runs: number | null;
  problem: string | null;
}

function listed(
  name: string,
  where: ListedSetup['where'],
  sync: SyncState | null,
  setup: ResolvedSetup | null,
  problem: string,
): ListedSetup {
  return {
    name,
    where,
    sync,
    job: setup?.job ?? null,
    from: setup ? (setup.from ?? null) : null,
    stacks: setup?.stacks?.map((env) => env.slug) ?? null,
    repo: setup?.repo
      ? { path: setup.repo.path, ref: setup.repo.ref ?? null }
      : null,
    agents: setup?.agents ?? null,
    runs: setup ? (setup.runs ?? 1) : null,
    problem: setup ? null : problem,
  };
}

/**
 * Prints the rows' setups as `list --json`'s one object; `devtune` says whether DevTune's setups are among them, and
 * `problem` why they aren't, as standard error says it, when a credential is configured.
 */
const jsonOutput =
  (devtune: boolean, problem: string | null) =>
  (rows: SetupRow[], ctx: CliContext) => {
    ctx.out(
      jsonText(
        { devtune, setups: rows.map((row) => row.listed), problem },
        ctx.io.env,
      ),
    );
    return 0;
  };

/** Local files and DevTune setups in one table, each linked file beside its setup. */
function linkedTable(
  files: SetupOnDisk[],
  devtune: DevtuneSetups,
  ctx: CliContext,
  output: ReturnType<typeof jsonOutput> | null,
) {
  const linkedIds = new Set(files.flatMap((file) => file.content?.id ?? []));
  const rows = [
    ...files.map((file) => {
      const id = file.content?.id;
      const setup = id
        ? devtune.list.setups.find((each) => each.id === id)
        : undefined;
      const where = id && setup ? 'both' : 'local';
      const sync = id ? syncState(file.content!, setup) : null;
      return {
        name: file.name,
        cells: file.setup
          ? [
              where,
              sync ? SYNC_STATE_LABELS[sync] : '-',
              ...setupCells(file.setup),
            ]
          : null,
        problem: problemOf(file),
        listed: listed(file.name, where, sync, file.setup, problemOf(file)),
      };
    }),
    ...devtune.list.setups
      .filter((setup) => !linkedIds.has(setup.id))
      .map((setup) => {
        const name = devtune.names.get(setup.id)!;
        const mapped = devtuneSetupFile(setup);
        if ('problem' in mapped)
          return {
            name,
            cells: null,
            problem: mapped.problem,
            listed: listed(name, 'devtune', null, null, mapped.problem),
          };
        // As a file linked to it, which may keep what DevTune holds.
        const resolved = resolveSetup(
          name,
          { ...mapped.file, id: setup.id },
          setup.tools,
        );
        if (!('setup' in resolved)) {
          const [first] = resolved.problems;
          const problem = `${first!.field}: ${first!.message}`;
          return {
            name,
            cells: null,
            problem,
            listed: listed(name, 'devtune', null, null, problem),
          };
        }
        return {
          name,
          cells: ['DevTune', '-', ...setupCells(resolved.setup)],
          problem: '',
          listed: listed(name, 'devtune', null, resolved.setup, ''),
        };
      }),
  ];
  if (output) return output(rows, ctx);
  if (rows.length === 0) {
    ctx.out(
      `Neither ${SETUPS_DIR}/ nor DevTune holds a setup. ${writeOne(ctx.io.env)}`,
    );
    return 0;
  }
  printSetups(
    ['WHERE', 'SYNC', 'JOB', 'FROM', 'TESTS', 'AGENTS', 'RUNS'],
    rows,
    ctx,
  );
  footer(files, ctx);
  return 0;
}

type SetupRow = {
  name: string;
  cells: string[] | null;
  problem: string;
  listed: ListedSetup;
};

/** The longest job a table row shows; a block shows the whole line. */
const TABLE_JOB_LENGTH = 48;

/**
 * The setups as a table with a NAME column then `titles`, or, when the table is wider than the
 * terminal, as one block per setup: its name, then each title's value on its own line.
 */
function printSetups(titles: string[], rows: SetupRow[], ctx: CliContext) {
  const table = tableLines(['NAME', ...titles], rows);
  const fits =
    ctx.columns === undefined ||
    table.every((line) => line.length <= ctx.columns!);
  if (fits) {
    for (const line of table) ctx.out(line);
    return;
  }
  const labels = [...titles.map((title) => title.toLowerCase()), 'invalid'];
  const labelWidth = Math.max(...labels.map((label) => label.length));
  const field = (label: string, value: string) => {
    const lead = `  ${label.padEnd(labelWidth)}  `;
    wrap(value, Math.max(ctx.columns! - lead.length, 20)).forEach((part, i) =>
      ctx.out(`${i === 0 ? lead : ' '.repeat(lead.length)}${part}`),
    );
  };
  rows.forEach((row, i) => {
    if (i > 0) ctx.out('');
    ctx.out(row.name);
    if (!row.cells) return field('invalid', row.problem);
    row.cells.forEach((cell, j) => {
      if (cell !== '-') field(labels[j]!, cell);
    });
  });
}

function tableLines(header: string[], rows: SetupRow[]) {
  const jobAt = header.indexOf('JOB');
  const shown = (cells: string[]) =>
    cells.map((cell, i) =>
      i === jobAt && cell.length > TABLE_JOB_LENGTH
        ? `${cell.slice(0, TABLE_JOB_LENGTH - 1)}…`
        : cell,
    );
  const full = rows.flatMap((row) =>
    row.cells ? [shown([row.name, ...row.cells])] : [],
  );
  const widths = header.map((title, i) =>
    Math.max(title.length, ...full.map((cells) => cells[i]!.length)),
  );
  const line = (cells: string[]) =>
    cells
      .map((cell, i) =>
        i === cells.length - 1 ? cell : cell.padEnd(widths[i]!),
      )
      .join('  ');
  return [
    line(header),
    ...rows.map((row) =>
      row.cells
        ? line(shown([row.name, ...row.cells]))
        : `${row.name.padEnd(widths[0]!)}  invalid: ${row.problem}`,
    ),
  ];
}

/** `text` in lines of at most `width` characters, broken between words; a longer word gets a line of its own. */
function wrap(text: string, width: number) {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(' ')) {
    if (current && current.length + 1 + word.length > width) {
      lines.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  return [...lines, current];
}

function footer(files: SetupOnDisk[], ctx: CliContext) {
  const invalid = files.filter((file) => !file.setup).length;
  if (invalid === 0) return;
  ctx.out('');
  ctx.out(
    `${invalid} setup file${invalid === 1 ? ' fails' : 's fail'} validation. Run ${agentpicksInvocation(ctx.io.env)} validate to list every problem.`,
  );
}

/** A file's first problem, for its row. */
function problemOf(file: SetupOnDisk) {
  const [first] = file.problems;
  return first ? `${first.field}: ${first.message}` : '';
}

/** A setup's job, from, tests, agents and runs cells. */
function setupCells(setup: ResolvedSetup): string[] {
  const tests = setup.repo
    ? `repo ${setup.repo.path}${setup.repo.ref ? ` at ${setup.repo.ref}` : ''}`
    : setup.stacks
      ? setup.stacks.map((env) => env.slug).join(', ')
      : '-';
  return [
    setup.job,
    setup.from ?? '-',
    tests,
    setup.agents?.join(', ') ?? 'the installed one',
    String(setup.runs ?? 1),
  ];
}
