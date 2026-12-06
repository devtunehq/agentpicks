/**
 * ABOUTME: Covers help: every routed command prints its own help for `-h`, `--help` and
 * `help <command>`, before parsing its flags; `--help` alone prints the full usage; and the full
 * usage and each command's help come from the one table.
 */
import { describe, expect, it } from 'vitest';

import { fakeHost } from './fake-host';
import { COMMAND_HELP, commandHelp, helpFor, intro, usage } from './help';
import { main, type CliContext } from './main';

/** Every command main.ts routes. */
const ROUTED = [
  'init',
  'catalogue',
  'run',
  'results',
  'upload',
  'open',
  'login',
  'list',
  'pull',
  'push',
  'validate',
  'schema',
  'cleanup',
  'doctor',
  'inspect',
  'whoami',
  'logout',
];

function context() {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost(),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: '/work',
    dockerfileDir: '/pkg/docker',
    stdinIsTerminal: false,
  };
  return { ctx, lines, errors };
}

async function printed(argv: string[]) {
  const { ctx, lines, errors } = context();
  const code = await main(argv, ctx);
  return { code, lines, errors };
}

describe('per-command help', () => {
  it('shows a project API key alone finding its project, and --project as optional', () => {
    const list = helpFor(['list', '-h']);
    expect(list).toContain("DEVTUNE_API_KEY='<key>' agentpicks list");
    expect(list).not.toContain('DEVTUNE_PROJECT_ID=');
    const login = helpFor(['login', '-h']);
    expect(login).toContain('  agentpicks login --api-key\n');
    expect(login).toContain(
      'agentpicks login --api-key [--project <project id>]',
    );
    expect(login).not.toContain("--project '<project id>'");
  });

  it('has an entry for every routed command, and none for a command main does not route', () => {
    expect(COMMAND_HELP.map((c) => c.name).toSorted()).toEqual(
      ROUTED.toSorted(),
    );
  });

  it.each(ROUTED)(
    'prints %s help for -h, --help and help <command>, and exits 0',
    async (name) => {
      const entry = COMMAND_HELP.find((c) => c.name === name)!;
      for (const argv of [
        [name, '-h'],
        [name, '--help'],
        ['help', name],
      ])
        expect(await printed(argv)).toEqual({
          code: 0,
          lines: [commandHelp(entry)],
          errors: [],
        });
    },
  );

  it('prints the help wherever -h falls among the flags, before any flag is checked', async () => {
    const run = commandHelp(COMMAND_HELP.find((c) => c.name === 'run')!);
    expect(
      await printed(['run', '--category', 'nope', '--bogus', '-h']),
    ).toEqual({ code: 0, lines: [run], errors: [] });
  });

  it('reads -h after -- as an argument, such as a directory results reads', () => {
    expect(helpFor(['results', '--json', '--', '-h'])).toBeNull();
    expect(helpFor(['results', '-h', '--', 'runs'])).toBe(
      commandHelp(COMMAND_HELP.find((c) => c.name === 'results')!),
    );
  });

  it("shows a command's usage, what it does and examples, and points at the full usage", () => {
    const doctor = commandHelp(COMMAND_HELP.find((c) => c.name === 'doctor')!);
    expect(doctor).toBe(`Usage:
  agentpicks doctor [--json]

Checks this machine has what a run needs without starting one: Node.js, Docker
and its free disk, the sandbox image, each installed coding agent and its sign-in,
and your DevTune sign-in. Prints how to fix each problem and exits non-zero if any
check fails. When none fails and Docker's disk has room, ends with a local run
command for the first agent ready to run. --json prints one JSON object.

Examples:
  agentpicks doctor
  agentpicks doctor --json

Run agentpicks --help to list every command.`);
    for (const entry of COMMAND_HELP)
      expect(entry.examples.length).toBeGreaterThan(0);
  });

  it('prints the full usage for --help, -h and help alone, and for a command with no entry', async () => {
    for (const argv of [['--help'], ['-h'], ['help'], ['nope', '--help']])
      expect(await printed(argv)).toEqual({
        code: 0,
        lines: [usage({})],
        errors: [],
      });
  });

  it('still refuses an unknown command without --help, with the usage', async () => {
    expect(await printed(['nope'])).toEqual({
      code: 1,
      lines: [],
      errors: [`agentpicks has no nope command.\n\n${usage({})}`],
    });
  });
});

describe('the full usage', () => {
  it('fits on one screen and lists every routed command once', () => {
    const full = usage({});
    expect(full.split('\n').length).toBeLessThanOrEqual(30);
    const names = [...full.matchAll(/^ {2}([a-z]+) +/gm)].map((m) => m[1]);
    expect(names.sort()).toEqual(ROUTED.toSorted());
    expect(intro({})).toContain('agentpicks inspect');
    expect(intro({})).toContain('agentpicks open');
  });

  it.each([
    [
      {
        npm_command: 'exec',
        npm_config_user_agent: 'npm/11.19.1 node/v24.22.1 linux x64',
      },
      'npx @devtune/agentpicks',
    ],
    [{ npm_command: 'exec' }, 'npx @devtune/agentpicks'],
    [
      {
        npm_command: 'exec',
        npm_config_user_agent: 'pnpm/12.21.0 npm/? node/? linux x64',
      },
      'pnpm exec agentpicks',
    ],
    [
      {
        npm_command: 'run-script',
        npm_config_user_agent: 'pnpm/12.21.0 npm/? node/? linux x64',
      },
      'agentpicks',
    ],
    [{}, 'agentpicks'],
  ])(
    'prints help commands using the launch prefix for %j',
    (env, invocation) => {
      expect(usage(env)).toContain(`Usage: ${invocation} <command>`);
      expect(intro(env)).toContain(`${invocation} inspect`);
      expect(helpFor(['open', '--help'], env)).toContain(`${invocation} open`);
    },
  );
});
