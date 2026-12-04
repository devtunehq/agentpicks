/**
 * ABOUTME: The `agentpicks` command: reads the command name and hands the rest of the arguments to
 * that command's module (`run-command.ts` for `run`, `upload` and `cleanup`; `help.ts` holds what
 * `--help`, each command's `--help` and `agentpicks` on its own print). Every line a command writes through
 * `ctx.out`, `ctx.err` or `ctx.ask` passes through `printable` first, so container and DevTune text can't
 * drive the host's terminal.
 */

import type { SandboxPlatform } from '../sandbox/platform';
import type { SandboxProvider } from '../sandbox/provider';
import { catalogueCommand } from './catalogue-command';
import { doctorCommand } from './doctor';
import { helpFor, INTRO, RUNNER, USAGE } from './help';
import { hostIo, type HostIo } from './host';
import type { DockerBuild, DockerRun } from './image';
import { initCommand } from './init';
import { inspectCommand } from './inspect-command';
import { listCommand } from './list-command';
import { loginCommand } from './login-command';
import { logoPlayer } from './logo';
import { pullCommand } from './pull-command';
import { pushCommand } from './push-command';
import { resultsCommand } from './results';
import {
  askLine,
  cleanupCommand,
  runCommand,
  uploadCommand,
} from './run-command';
import type { StatusLine } from './run-progress';
import { isFormatControl } from './terminal-text';
import { schemaCommand, validateCommand } from './validate-command';
import { logoutCommand, whoamiCommand } from './whoami-command';

export interface CliContext {
  io: HostIo;
  out: (line: string) => void;
  err: (line: string) => void;
  cwd: string;
  /** The directory holding the sandbox Dockerfile shipped with the package. */
  dockerfileDir: string;
  /** Whether stdin and stdout are a terminal, so `run` with nothing named offers the setups and `init` asks. */
  interactive?: boolean;
  /** Reads one answer from the terminal; tests replace it. */
  ask?: (question: string) => Promise<string>;
  /** Reads the API key `login --api-key` saves; tests replace it. */
  readSecret?: (prompt: string) => Promise<string>;
  /** Opens the browser sign-in address; tests replace it. */
  openBrowser?: (url: string) => Promise<void>;
  /** Whether standard input is a terminal; a key piped to `login` needs --api-key. */
  stdinIsTerminal: boolean;
  /** The terminal's width when standard output is one, so `list` fits it; unset when output is piped. */
  columns?: number;
  /** Standard output when it is a terminal, for run's status line; unset when it isn't. */
  status?: StatusLine;
  /** Plays the DevTune mark once, for help and a login; unset where it shouldn't play (logo.ts says where). */
  logo?: () => Promise<void>;
  /** Docker access; tests replace it. */
  docker?: {
    version(): Promise<string>;
    platform(): Promise<SandboxPlatform>;
    run?: DockerRun;
    build?: DockerBuild;
    provider(image: string, labels: Record<string, string>): SandboxProvider;
  };
}

export function defaultContext(dockerfileDir: string): CliContext {
  return {
    io: hostIo(),
    out: (line) => process.stdout.write(`${line}\n`),
    err: (line) => process.stderr.write(`${line}\n`),
    cwd: process.cwd(),
    dockerfileDir,
    stdinIsTerminal: Boolean(process.stdin.isTTY),
    interactive: Boolean(process.stdin.isTTY && process.stdout.isTTY),
    columns: process.stdout.isTTY ? process.stdout.columns : undefined,
    status: process.stdout.isTTY
      ? {
          write: (text) => void process.stdout.write(text),
          columns: () => process.stdout.columns,
        }
      : undefined,
    logo: logoPlayer(process.env, process.stdout),
  };
}

/**
 * The line without terminal controls (escape sequences, carriage returns, C1 codes), keeping tabs
 * and newlines. Container output reaches the CLI's lines, so nothing it prints may drive the
 * host's terminal or clipboard.
 */
export function printable(line: string): string {
  return Array.from(line)
    .filter((c) => {
      const code = c.codePointAt(0) ?? 0;
      return (
        code === 9 ||
        code === 10 ||
        (code >= 0x20 && code < 0x7f) ||
        (code > 0x9f && !isFormatControl(code))
      );
    })
    .join('');
}

/** Runs one command and resolves to the process's exit code; refusals print their message alone. */
export async function main(argv: string[], given: CliContext): Promise<number> {
  // Questions carry repository and DevTune text (a package name, a drafted request), so they are
  // made printable like every other line before they reach the terminal.
  const ctx: CliContext = {
    ...given,
    out: (line) => given.out(printable(line)),
    err: (line) => given.err(printable(line)),
    ask: (question) => (given.ask ?? askLine)(printable(question)),
  };
  const [command, ...rest] = argv;
  try {
    if (command === '--version' || command === '-v') {
      ctx.out(RUNNER.version);
      return 0;
    }
    if (!command) {
      await ctx.logo?.();
      ctx.out(INTRO);
      return 0;
    }
    const help = helpFor(argv);
    if (help !== null) {
      await ctx.logo?.();
      ctx.out(help);
      return 0;
    }
    if (command === 'init')
      return await initCommand(rest, { ...ctx, ask: ctx.ask ?? askLine });
    if (command === 'run') return await runCommand(rest, ctx);
    if (command === 'upload') return await uploadCommand(rest, ctx);
    if (command === 'login') return await loginCommand(rest, ctx);
    if (command === 'whoami') return await whoamiCommand(rest, ctx);
    if (command === 'logout') return await logoutCommand(rest, ctx);
    if (command === 'cleanup') return await cleanupCommand(ctx);
    if (command === 'list') return await listCommand(rest, ctx);
    if (command === 'pull') return await pullCommand(rest, ctx);
    if (command === 'push') return await pushCommand(rest, ctx);
    if (command === 'validate') return validateCommand(rest, ctx);
    if (command === 'schema') return schemaCommand(rest, ctx);
    if (command === 'results') return resultsCommand(rest, ctx);
    if (command === 'inspect') return inspectCommand(rest, ctx);
    if (command === 'catalogue') return catalogueCommand(rest, ctx);
    if (command === 'doctor') return await doctorCommand(rest, ctx);
    ctx.err(`agentpicks has no ${command} command.\n\n${USAGE}`);
    return 1;
  } catch (error) {
    ctx.err(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
