/**
 * ABOUTME: The setup `agentpicks run <setup>` runs: a setup file by name or path, else a DevTune setup by name when
 * signed in, or the one chosen from the terminal's list of the repository's setups; and `askLine`, which reads that
 * choice and init's typed answers from the terminal.
 */
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';

import {
  findSetup,
  formatProblem,
  readSetupFile,
  readSetupFiles,
  SETUPS_DIR,
  setupsRoot,
} from '../setup/files';
import type { ResolvedSetup } from '../setup/resolve';
import type { SetupFile } from '../setup/schema';
import { NotLoggedInError, UploadError, UsageError } from './errors';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { devtuneRunSetup, heldTools, readSetups } from './setup-links';
import { refusesRawMode } from './terminal-text';

/**
 * The setup `run` names: a setup file, else a DevTune setup with that name when signed in, or the
 * one chosen from the picker; null after printing why when there is none to run.
 */
export async function runnableSetup(
  name: string | null,
  ctx: CliContext,
): Promise<{
  path: string;
  name: string;
  root: string;
  setup: ResolvedSetup;
  content?: SetupFile;
} | null> {
  let path: string | null;
  try {
    path = name === null ? await pickSetup(ctx) : findSetup(name, ctx.cwd);
  } catch (error) {
    const bare = name !== null && !/[/\\]|\.ya?ml$/.test(name);
    const devtune =
      bare && error instanceof UsageError
        ? await devtuneRunSetup(name, setupsRoot(ctx.cwd), ctx)
        : null;
    if (devtune) return devtune;
    throw error;
  }
  if (path === null) return null;
  let file = readSetupFile(path);
  // A linked file may name a catalogue tool this version doesn't know, which its DevTune setup holds.
  if (!file.setup && file.content?.id) {
    const devtune = await readSetups(ctx).catch((error: unknown) => {
      if (error instanceof NotLoggedInError || error instanceof UploadError)
        return null;
      throw error;
    });
    if (devtune) file = readSetupFile(path, heldTools(devtune));
  }
  if (!file.setup) {
    for (const problem of file.problems)
      ctx.err(formatProblem(path, problem, ctx.cwd));
    ctx.err('Fix the setup file, then run it again.');
    return null;
  }
  return { ...file, setup: file.setup };
}

/**
 * Offers the repository's setups on a terminal and resolves to the chosen file, or null (after
 * saying how to write one) when there are none.
 */
async function pickSetup(ctx: CliContext): Promise<string | null> {
  const root = setupsRoot(ctx.cwd);
  const files = readSetupFiles(root);
  if (files.length === 0) {
    ctx.err(
      `${join(root, SETUPS_DIR)} has no setup files. Run ${agentpicksInvocation(ctx.io.env)} init to write one, or try a built-in template with ${agentpicksInvocation(ctx.io.env)} run --category <template> --stack <stack>.`,
    );
    return null;
  }
  ctx.out('Setups:');
  files.forEach((file, i) =>
    ctx.out(
      `  ${String(i + 1).padStart(2)}  ${file.name}  ${file.setup ? file.setup.job : `invalid; run ${agentpicksInvocation(ctx.io.env)} validate`}`,
    ),
  );
  const answer = (
    await (ctx.ask ?? askLine)(`Run which setup? (1-${files.length}) `)
  ).trim();
  const chosen = /^\d+$/.test(answer) ? files[Number(answer) - 1] : undefined;
  if (!chosen)
    throw new UsageError(
      `Choose a setup by its number, 1 to ${files.length}, or name it: ${agentpicksInvocation(ctx.io.env)} run <setup>.`,
    );
  return chosen.path;
}

/** One line read from the terminal after `question`; on a terminal that refuses raw mode, read without it. */
export async function askLine(
  question: string,
  input: NodeJS.ReadableStream & {
    setRawMode?: (mode: boolean) => unknown;
  } = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  const rl = createInterface({
    input,
    output,
    terminal: refusesRawMode(input) ? false : undefined,
  });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
