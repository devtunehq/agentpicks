/**
 * ABOUTME: What `agentpicks` prints about itself: its name and version, the introduction
 * `agentpicks` on its own prints, the grouped command list, and the detailed help that
 * `<command> --help`, `<command> -h` and
 * `help <command>` print.
 */

import packageJson from '../../package.json';
import { AGENT_SETUP_URL, signUpUrl } from './devtune-login';
import type { HostIo } from './host';
import { agentpicksInvocation } from './invocation';
import { SETUP_SCHEMA_URL } from './setup-write';

export const RUNNER = {
  name: '@devtune/agentpicks',
  version: packageJson.version,
} as const;

export interface CommandHelp {
  name: string;
  /** The command's usage lines; continuation lines keep their indent. */
  synopsis: string;
  /** What it does and what its flags mean. */
  description: string;
  /** Commands to copy, printed only in the command's own help. */
  examples: string[];
}

/** Detailed help for every command. */
export const COMMAND_HELP: CommandHelp[] = [
  {
    name: 'init',
    synopsis: `agentpicks init [--yes] [--force] [--from <template> | --job <line>] [--tool <tool>|none]
                [--competitors <tool>,...|all] [--repo . | --stack <stack>...|all]
                [--agent <agent>...|any] [--runs <n>] [--use <request>|none]
                [--check <command>|none] [--check-files <file>,...|none] [--name <name>]`,
    description: `Writes a setup file, agentpicks/<name>.yaml, from questions whose defaults come from
this repository. --yes takes every default without asking. --force replaces a setup file
of the same name. --from writes a template's job line, requests and tools into the
file, with from: naming the template it started from; --category is its deprecated
name. Signed in, DevTune drafts the requests and tools of your own job.
Each flag answers one question: --from or --job, --tool, --competitors,
--repo . or --stack, --agent, --runs, --use, --check, --check-files and --name. Flags take keys,
never list numbers; --stack and --agent repeat or take a comma list, and --stack all
takes every stack the job runs in. A question a flag answers isn't
asked. A flag value that doesn't read stops init before it asks anything, unless the
check needs an earlier answer, such as --competitors against the tool this
repository names, which waits for that question. Off a terminal, a question no flag
answers takes its default with --yes, where it has one; without --yes, init stops at
it and names its flag. A job line's requests and tools
have no flags: answer them on a terminal or, signed in, take DevTune's drafts with
--yes; off a terminal a job line needs --yes. For a template setup, init ends with
the agentpicks init command that writes the same setup file in another repository.
On a terminal, lists are menus: move with the arrow keys, select with Space where
several can be chosen, and press Enter. Elsewhere, typed answers take list numbers
or keys; the competitors and stacks answers also take ranges such as 2-4. With
your tool, init drafts a use request for --only use.`,
    examples: [
      'agentpicks init',
      'agentpicks init --yes --from error-tracking --stack nextjs',
      'agentpicks init --from error-tracking --repo . --agent claude-code,codex',
    ],
  },
  {
    name: 'catalogue',
    synopsis: 'agentpicks catalogue [<template>] [--json]',
    description: `Lists the template, tool and stack keys init's flags take: every template and the
stacks a job line can run in, or with <template>, its tool keys and stacks. --json
prints one JSON object.`,
    examples: [
      'agentpicks catalogue',
      'agentpicks catalogue error-tracking',
      'agentpicks catalogue error-tracking --json',
    ],
  },
  {
    name: 'run',
    synopsis: `agentpicks run [<setup>] [--stack <stack> | --repo <path> [--ref <commit>]]
               [--runs <n>] [--concurrency <n>] [--agent claude-code|codex|opencode|pi|antigravity|muse-code] [--model <model>]
               [--out <dir>] [--no-upload] [--only use [--no-check]] [--verbose] [--json]
agentpicks run --category <template> [--stack <stack> | --repo <path> [--ref <commit>]]
               [--runs <n>] [--concurrency <n>] [--agent claude-code|codex|opencode|pi|antigravity|muse-code] [--model <model>]
               [--out <dir>] [--no-upload] [--verbose] [--json]`,
    description: `Runs the coding agent installed here in a fresh sandbox per run, writes
one bundle per completed run to --out (default ./agentpicks-runs), and uploads it
to your DevTune project when signed in. Signed out, with --no-upload, or with
AGENTPICKS_NO_UPLOAD set, bundles stay on this machine; signed out with
AGENTPICKS_REQUIRE_UPLOAD set, run refuses. --repo tests your repository's committed
files at HEAD, or at --ref; uncommitted changes aren't included. Uploading a --repo
run needs the repository to have a remote.
<setup> is a setup file's name in agentpicks/, its path, or (when signed in) a
DevTune setup that asks its template's published add request (pull a custom job or
edited copy and run the setup file). Flags override what the setup specifies. On a
terminal, run with no setup and no --category offers the setups to choose from. A
setup linked to DevTune (it has an id) uploads under its DevTune setup. An unlinked
setup from: a template, whose job line, requests and tools are the template's,
uploads as that template; any other is custom and uploads once agentpicks push
links it. --category tries a built-in template on this machine and uploads nothing,
signed in or out, and refuses when AGENTPICKS_REQUIRE_UPLOAD is set. To keep its runs
under a DevTune setup, write one with init --from, push it and run it. Without
--stack or --repo, --category runs in express; without --agent or --model, it runs
the first agent doctor marks ready.
--only use asks a setup file's use request, early stop off, and runs its success
check before and after the agent; --no-check skips it. --verbose prints each step of
the agent's transcript as it works, and Docker's output as an image builds (only the
sandbox image's with several runs at once); in CI (CI or GITHUB_ACTIONS set), each
bundle's transcript once written instead. --concurrency runs up to <n> runs at
once, 1 to 8, and refuses before any run starts when Docker lacks the CPUs, memory
or disk for them; --concurrency 1 runs them one after another. Without it, runs go
2 at a time when Docker has room, else one after another. The runs share the
agent's sign-in or key, and its rate limits. --json prints one JSON object once
the runs end, with each written run as results --json prints it, and every other
line on standard error.`,
    examples: [
      'agentpicks run error-tracking',
      'agentpicks run error-tracking --runs 4 --concurrency 2',
      'agentpicks run --category error-tracking',
      'agentpicks run --category error-tracking --stack nextjs --agent codex',
      'agentpicks run error-tracking --only use',
    ],
  },
  {
    name: 'list',
    synopsis: 'agentpicks list [--json]',
    description: `Lists the setup files in agentpicks/*.yaml at the repository root, flagging any
that fail validation. Signed in, lists your DevTune project's setups too:
where each lives (local, DevTune or both) and whether a linked pair is in sync.
--json prints the setups as one JSON object.`,
    examples: [
      'agentpicks list',
      "DEVTUNE_API_KEY='<key>' agentpicks list",
      'agentpicks list --json',
    ],
  },
  {
    name: 'pull',
    synopsis: 'agentpicks pull [<setup>] [--force]',
    description: `Writes a DevTune setup into its linked setup file (or agentpicks/<name>.yaml), or
every DevTune setup when none is named. A linked setup file's path pulls its setup
into that file. A setup file with unpushed changes is replaced only with --force.`,
    examples: ['agentpicks pull', 'agentpicks pull error-tracking --force'],
  },
  {
    name: 'push',
    synopsis:
      'agentpicks push [<setup>] [--link] [--setup <id>] [--new] [--json]',
    description: `Saves a setup file, or every setup file, to your DevTune project and links it. A
DevTune setup changed since the setup file last saw it is refused as setup_changed:
run agentpicks pull first. --link links a setup file to the project's setup of its
job or template when it isn't linked to one, and replaces that setup with the file.
When the project has several setups of its template, --setup names the one by its
id, and --new saves the file as a new setup beside them, as it does a file
whose setup the project no longer has. --json prints what push did with each setup
file as one JSON object.`,
    examples: [
      'agentpicks push',
      'agentpicks push error-tracking',
      'agentpicks push error-tracking --link',
      'agentpicks push error-tracking --new',
      'agentpicks push --json',
    ],
  },
  {
    name: 'validate',
    synopsis: 'agentpicks validate [<setup>...] [--json]',
    description: `Checks every setup file, or the ones named, against the setup schema and catalogue.
Exits non-zero if any fails, naming the file and field. --json prints a count and
each file's problems as one JSON object.`,
    examples: [
      'agentpicks validate',
      'agentpicks validate error-tracking agentpicks/ci.yaml',
      'agentpicks validate --json',
    ],
  },
  {
    name: 'schema',
    synopsis: 'agentpicks schema',
    description: `Prints the setup file's JSON Schema, which is also at
${SETUP_SCHEMA_URL}`,
    examples: ['agentpicks schema', 'agentpicks schema > setup.schema.json'],
  },
  {
    name: 'upload',
    synopsis: 'agentpicks upload <dir> [--verbose | --json]',
    description: `Uploads a bundle, or every bundle in an --out directory, to your DevTune project.
Uploading again uploads only artifacts not stored yet. A custom setup's bundle, or
one from unpushed changes, uploads once agentpicks push has saved the setup it ran.
--verbose lists each bundle's files with their sizes. --json prints each bundle's
run id and, when DevTune returns one, its page, or why it was refused, as one JSON
object.`,
    examples: [
      'agentpicks upload ./agentpicks-runs',
      'agentpicks upload ./agentpicks-runs --json',
      "agentpicks upload './agentpicks-runs/<run id>'",
    ],
  },
  {
    name: 'open',
    synopsis: 'agentpicks open [<run id>] [--dir <dir>]',
    description: `Prints the uploaded run's DevTune page and opens it in your default browser when
available. Use a full run id or its first characters. Omit the id to open the
run with the most recently saved link. Pass --dir for bundles outside ./agentpicks-runs.`,
    examples: ['agentpicks open', 'agentpicks open 2830ec6c --dir ./ci-runs'],
  },
  {
    name: 'results',
    synopsis: 'agentpicks results [<dir>...] [--json | --markdown]',
    description: `Shows which tool each run in ./agentpicks-runs, or the directories named, picked: the
packages it added, or the code or config file that shows the pick, read from its
bundle with the early-stop patterns. A run with no pick shows none, and one whose
bundle can't settle its pick shows Unmeasured with why. A use run's CHECK shows its
success check. When the runs one count covers (a setup's add runs, or its use
runs) span several agents or stacks, that count is broken down by agent and stack.
Tokens sums the runs whose bundles prove their whole run's token usage, and counts
the rest as Unmeasured. --json prints the rows as JSON, naming each agent as
--agent does; --markdown prints GitHub Markdown.`,
    examples: [
      'agentpicks results',
      'agentpicks results ./agentpicks-runs --json',
      'agentpicks results --markdown',
    ],
  },
  {
    name: 'inspect',
    synopsis: `agentpicks inspect <run id> [<dir>] [--diff] [--transcript] [--requests]
agentpicks inspect <run id> [<dir>] --json`,
    description: `Shows one run from ./agentpicks-runs, or <dir>: its request, stack, agent and model,
timing, pick and packages, a use run's check, the agent's messages naming the pick,
requests outside package registries and model APIs, tokens where the bundle
proves the whole run's usage (per model when the source names the model; a Codex
run counted from its turns gets one total), and the diffstat. <run id>
accepts any unique prefix. --diff, --transcript and --requests print the whole diff,
transcript or request list instead; --json prints the run as JSON.`,
    examples: [
      'agentpicks inspect <run id>',
      'agentpicks inspect <run id> --diff',
      'agentpicks inspect <run id> --json',
    ],
  },
  {
    name: 'login',
    synopsis: `agentpicks login [--no-browser]
agentpicks login --api-key [--project <project id>]`,
    description: `Signs in to DevTune in your browser, where you choose the DevTune project that run
and upload target. --no-browser prints the sign-in address without opening a browser.
--api-key saves a project API key with the Agent Picks Run scope instead, read from
standard input; --project saves it for that project without contacting DevTune.
DEVTUNE_API_KEY and DEVTUNE_PROJECT_ID override the saved sign-in, and
DEVTUNE_API_BASE_URL sets the API address.`,
    examples: [
      'agentpicks login',
      'agentpicks login --no-browser',
      'agentpicks login --api-key',
    ],
  },
  {
    name: 'whoami',
    synopsis: 'agentpicks whoami [--json]',
    description: `Prints the DevTune API address, DevTune project and where the sign-in came from: a
saved sign-in, a saved API key or DEVTUNE_API_KEY. Exits 1 when signed out. --json
prints the same as one JSON object, with why when signed out or refused.`,
    examples: ['agentpicks whoami', 'agentpicks whoami --json'],
  },
  {
    name: 'logout',
    synopsis: 'agentpicks logout',
    description:
      'Removes the saved sign-in. DEVTUNE_API_KEY, when set, stays in effect.',
    examples: ['agentpicks logout'],
  },
  {
    name: 'cleanup',
    synopsis: 'agentpicks cleanup',
    description:
      'Removes Agent Picks containers, their networks, expired unused sandbox networks and images.',
    examples: ['agentpicks cleanup', 'agentpicks cleanup && agentpicks doctor'],
  },
  {
    name: 'doctor',
    synopsis: 'agentpicks doctor [--json]',
    description: `Checks this machine has what a run needs without starting one: Node.js, Docker
and its free disk, the sandbox image, each installed coding agent and its sign-in,
and your DevTune sign-in. Prints how to fix each problem and exits non-zero if any
check fails. When none fails and Docker's disk has room, ends with a local run
command for the first agent ready to run. --json prints one JSON object.`,
    examples: ['agentpicks doctor', 'agentpicks doctor --json'],
  },
  {
    name: 'agent-install',
    synopsis: `agentpicks agent-install <agent>
agentpicks agent-install --setup <file>`,
    description: `Prints, as JSON, how to install the agent at the version this release of agentpicks
locks: npm, the package to install globally, or for Antigravity CLI and Muse Code,
url and sha256, the Linux build for this machine's CPU and its checksum, with
extract naming the file to take from a .tar.gz. command is the command the agent
installs. --setup prints a list of them, one for each agent the setup file's
agents: names. The GitHub Action's install-agent input installs from it.`,
    examples: [
      'agentpicks agent-install claude-code',
      'agentpicks agent-install antigravity',
      'agentpicks agent-install --setup agentpicks/error-tracking.yaml',
    ],
  },
];

function indent(text: string, by: string): string {
  return text
    .split('\n')
    .map((line) => by + line)
    .join('\n');
}

/** The one-screen command list printed by --help. */
export function usage(env: HostIo['env']): string {
  const invocation = agentpicksInvocation(env);
  return `Usage: ${invocation} <command> [options]

Set up and run
  doctor         Check Node.js, Docker and coding agents
  catalogue      List templates, tools and stacks
  init           Write a setup file
  list           List local and DevTune setups
  validate       Check setup files
  schema         Print the setup file JSON Schema
  agent-install  Print how to install an agent at its locked version
  run            Run a setup, or try a template

Read and upload runs
  results        Compare runs
  inspect        Examine one run's evidence
  upload         Send saved bundles to DevTune
  open           Open an uploaded run in DevTune

Manage DevTune and Docker
  login          Sign in to DevTune
  whoami         Show the active DevTune project and sign-in
  logout         Remove the saved sign-in
  pull           Download DevTune setups
  push           Save setup files to DevTune
  cleanup        Remove Agent Picks Docker resources

  --version      Print the installed version

Run ${invocation} <command> --help for flags and examples.`;
}

/** One command's own help: its usage, what it does, and examples. */
export function commandHelp(
  command: CommandHelp,
  env: HostIo['env'] = process.env,
): string {
  const invocation = agentpicksInvocation(env);
  const render = (text: string) =>
    text.replaceAll('agentpicks ', `${invocation} `);
  return `Usage:
${indent(render(command.synopsis), '  ')}

${render(command.description)}

Examples:
${command.examples.map((example) => `  ${render(example)}`).join('\n')}

Run ${invocation} --help to list every command.`;
}

/**
 * The help `argv` asks for, or null when it asks for none: the full usage for `--help`, `-h` or
 * `help` alone, and a command's own help for `<command> --help`, `<command> -h` anywhere in its
 * arguments before `--`, or `help <command>`. A command with no entry gets the full usage.
 */
export function helpFor(
  argv: string[],
  env: HostIo['env'] = process.env,
): string | null {
  const [command, ...rest] = argv;
  const asked =
    command === 'help'
      ? (rest[0] ?? null)
      : command === '--help' || command === '-h'
        ? null
        : flags(rest).some((arg) => arg === '--help' || arg === '-h')
          ? command
          : undefined;
  if (asked === undefined) return null;
  const entry = COMMAND_HELP.find((c) => c.name === asked);
  return entry ? commandHelp(entry, env) : usage(env);
}

/** The arguments before `--`; after it, `-h` is a positional, such as a directory `results` reads. */
function flags(args: string[]): string[] {
  const end = args.indexOf('--');
  return end === -1 ? args : args.slice(0, end);
}

/**
 * What `agentpicks` on its own prints: the commands to start with, that runs need no DevTune
 * account, how to get one for uploads, then where the rest are.
 */
export function intro(env: HostIo['env']): string {
  const invocation = agentpicksInvocation(env);
  return `Test which tools coding agents pick when they build your kind of app.

  agentpicks doctor     Check this machine has what a run needs
  agentpicks init       Write a setup file for this repository
  agentpicks catalogue  List the templates, tools and stacks init takes by key
  agentpicks run        Run a setup with the coding agent installed here
  agentpicks results    Show which tool each run picked
  agentpicks inspect    Examine one run's evidence
  agentpicks open       Open an uploaded run in DevTune
  agentpicks list       List setups in this repository and your DevTune project
  agentpicks login      Sign in to DevTune to upload runs

Runs need no DevTune account: signed out, bundles stay on this machine unless
AGENTPICKS_REQUIRE_UPLOAD is set. Signed in, pass --no-upload or set
AGENTPICKS_NO_UPLOAD=1 to keep them here. To upload runs, create a DevTune project
at ${signUpUrl()}, or have your coding agent set one up:
${AGENT_SETUP_URL}

Run agentpicks --help to list every command.`.replaceAll(
    'agentpicks ',
    `${invocation} `,
  );
}
