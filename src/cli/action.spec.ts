/**
 * ABOUTME: Checks the GitHub Action in action.yml against the CLI it wraps: `setup` is the setup
 * `agentpicks run <setup>` takes, and every other run input is a flag of the same name that both
 * `run <setup>` and `run --category` accept, except the setup source and DevTune inputs. Runs the
 * action's script under bash with a stand-in `npx` to check that it runs this package's version,
 * takes exactly one of setup and category, resolves a setup file in the workspace, refuses a
 * Node.js older than 20, takes the DevTune values from its inputs or from the environment, never a
 * mix and never as arguments, and requires the upload unless no-upload is true. With install-agent, checks it installs
 * what this package's `agent-install` prints, for agent or else each agent the setup file lists, without the step's
 * keys, on PATH for the run and the job, and refuses what it can't install. Also checks the metadata the GitHub Marketplace's release form accepts.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

import packageJson from '../../package.json';
import { AGENT_NPM_PACKAGES, type VersionedAgent } from '../run/agent-version';
import { ANTIGRAVITY_LOCK } from '../run/antigravity-lock';
import { lockedNpmVersion } from './agent-install';
import { MODEL_EXAMPLE } from './agent-plan';
import { DEFAULT_OUT_DIR, parseRunArgs, parseRunCommand } from './args';
import { fakeHost } from './fake-host';
import { main } from './main';

interface ActionStep {
  id?: string;
  if?: string;
  uses?: string;
  env?: Record<string, string>;
  run?: string;
}

const action = parse(
  readFileSync(new URL('../../action.yml', import.meta.url), 'utf8'),
) as {
  name: string;
  description: string;
  author: string;
  branding: { icon: string; color: string };
  inputs: Record<
    string,
    { default?: string; required?: boolean; description?: string }
  >;
  runs: { using: string; steps: ActionStep[] };
};
const step = action.runs.steps.find((s) => s.id === 'run')!;
const script = step.run!;
const summaryStep = action.runs.steps.find((s) => s.id === 'summary')!;

/** The badge colours GitHub's action metadata syntax accepts for `branding.color`. */
const MARKETPLACE_COLORS = [
  'white',
  'black',
  'yellow',
  'blue',
  'green',
  'orange',
  'red',
  'purple',
  'gray-dark',
];

/**
 * The Feather v4.28.0 icons GitHub's action metadata syntax supports for `branding.icon`, from its
 * exhaustive list (docs.github.com, "Metadata syntax reference" § branding.icon), which omits
 * brand icons and a few others such as `key` and `tool`.
 */
const MARKETPLACE_ICONS = `
  activity airplay alert-circle alert-octagon alert-triangle align-center align-justify
  align-left align-right anchor aperture archive arrow-down-circle arrow-down-left
  arrow-down-right arrow-down arrow-left-circle arrow-left arrow-right-circle arrow-right
  arrow-up-circle arrow-up-left arrow-up-right arrow-up at-sign award bar-chart-2
  bar-chart battery-charging battery bell-off bell bluetooth bold book-open book bookmark
  box briefcase calendar camera-off camera cast check-circle check-square check
  chevron-down chevron-left chevron-right chevron-up chevrons-down chevrons-left
  chevrons-right chevrons-up circle clipboard clock cloud-drizzle cloud-lightning
  cloud-off cloud-rain cloud-snow cloud code command compass copy corner-down-left
  corner-down-right corner-left-down corner-left-up corner-right-down corner-right-up
  corner-up-left corner-up-right cpu credit-card crop crosshair database delete disc
  dollar-sign download-cloud download droplet edit-2 edit-3 edit external-link eye-off eye
  fast-forward feather file-minus file-plus file-text file film filter flag folder-minus
  folder-plus folder gift git-branch git-commit git-merge git-pull-request globe grid
  hard-drive hash headphones heart help-circle home image inbox info italic layers layout
  life-buoy link-2 link list loader lock log-in log-out mail map-pin map maximize-2
  maximize menu message-circle message-square mic-off mic minimize-2 minimize minus-circle
  minus-square minus monitor moon more-horizontal more-vertical move music navigation-2
  navigation octagon package paperclip pause-circle pause percent phone-call
  phone-forwarded phone-incoming phone-missed phone-off phone-outgoing phone pie-chart
  play-circle play plus-circle plus-square plus pocket power printer radio refresh-ccw
  refresh-cw repeat rewind rotate-ccw rotate-cw rss save scissors search send server
  settings share-2 share shield-off shield shopping-bag shopping-cart shuffle sidebar
  skip-back skip-forward slash sliders smartphone speaker square star stop-circle sun
  sunrise sunset table tablet tag target terminal thermometer thumbs-down thumbs-up
  toggle-left toggle-right trash-2 trash trending-down trending-up triangle truck tv type
  umbrella underline unlock upload-cloud upload user-check user-minus user-plus user-x
  user users video-off video voicemail volume-1 volume-2 volume-x volume watch wifi-off
  wifi wind x-circle x-square x zap-off zap zoom-in zoom-out
`
  .trim()
  .split(/\s+/);

/** The DevTune inputs, by the variable `devtune-login.ts` reads for each. */
const DEVTUNE_INPUTS: Record<string, string> = {
  'devtune-api-key': 'DEVTUNE_API_KEY',
  'devtune-project-id': 'DEVTUNE_PROJECT_ID',
  'devtune-api-base-url': 'DEVTUNE_API_BASE_URL',
};

/** The inputs passed as `run` flags, excluding setup selection, the agent install and DevTune environment variables. */
const runInputs = Object.keys(action.inputs).filter(
  (name) =>
    name !== 'setup' &&
    name !== 'setup-source' &&
    name !== 'install-agent' &&
    !(name in DEVTUNE_INPUTS),
);

/** The variable the run step reads an input from. */
const envName = (input: string) =>
  `INPUT_${input.toUpperCase().replaceAll('-', '_')}`;

/** A valid `run` argv using the input's flag: --repo replaces --stack, which can't go with it. */
function argvWith(input: string): string[] {
  const base =
    input === 'repo'
      ? ['--category', 'error-tracking', '--repo', '.']
      : ['--category', 'error-tracking', '--stack', 'nextjs'];
  if (input === 'category' || input === 'stack' || input === 'repo')
    return base;
  if (input === 'no-upload' || input === 'verbose')
    return [...base, `--${input}`];
  const value =
    input === 'runs' || input === 'concurrency'
      ? '3'
      : input === 'only'
        ? 'use'
        : 'value';
  return [...base, `--${input}`, value];
}

describe('action.yml', () => {
  it('has the name, description and author the Marketplace lists', () => {
    expect(action.name).toBe('Agent Picks');
    // The Marketplace release form refuses a description of 125 characters or more.
    expect(action.description.length).toBeGreaterThan(0);
    expect(action.description.length).toBeLessThan(125);
    expect(action.author).toBe('DevTune');
  });

  it('has a badge icon and colour the Marketplace supports', () => {
    expect(MARKETPLACE_ICONS).toContain(action.branding.icon);
    expect(MARKETPLACE_COLORS).toContain(action.branding.color);
  });

  it("names the CLI's own model example", () => {
    expect(action.inputs.model?.description).toContain(MODEL_EXAMPLE);
  });

  it('is a composite action whose run step reads every input from its environment', () => {
    expect(action.runs.using).toBe('composite');
    for (const name of Object.keys(action.inputs))
      expect(step.env?.[envName(name)]).toBe(`\${{ inputs.${name} }}`);
    // No input is interpolated into the script itself.
    expect(script).not.toContain('${{');
  });

  it.each(runInputs)(
    'passes %s as the run flag of the same name, which the CLI accepts',
    (name) => {
      // repo and out pass the path their input names, resolved in the workspace.
      const flag =
        name === 'no-upload' || name === 'verbose'
          ? `args+=(--${name})`
          : name === 'out'
            ? '--out "$out"'
            : name === 'repo'
              ? `--repo "$(node -p 'require("node:path").resolve(process.env.${envName(name)})')"`
              : `--${name} "$${envName(name)}"`;
      expect(script).toContain(flag);
      // A category has no use request, so it refuses --only use by name.
      if (name === 'only')
        expect(() => parseRunArgs(argvWith(name))).toThrow(
          /--only use asks a setup's use request, and the built-in category error-tracking has none/,
        );
      else expect(() => parseRunArgs(argvWith(name))).not.toThrow();
    },
  );

  it.each(runInputs.filter((name) => name !== 'category'))(
    'passes %s with a setup, which run <setup> accepts as an override',
    (name) => {
      // argvWith's flags after its --category.
      const flags = argvWith(name).slice(2);
      const command = parseRunCommand(['error-tracking', ...flags], {
        picker: false,
      });
      expect(command.kind).toBe('setup');
    },
  );

  it('takes neither setup nor category as required, since the script asks for one', () => {
    expect(action.inputs.setup).toMatchObject({ required: false });
    expect(action.inputs.category).toMatchObject({ required: false });
  });

  it('defaults out to the CLI default', () => {
    expect(action.inputs.out?.default).toBe(DEFAULT_OUT_DIR);
  });

  it('sets up nothing on the runner, so later steps keep their Node.js', () => {
    expect(action.runs.steps.filter((s) => s.uses)).toEqual([]);
  });

  it('never traces the shell, which would print the key', () => {
    for (const s of action.runs.steps)
      expect(s.run).not.toMatch(/set -[a-z]*x|set -o xtrace/);
  });

  it('summarises the runs after the run step, even a failed one, from its out directory alone', () => {
    expect(action.runs.steps.map((s) => s.id)).toEqual(['run', 'summary']);
    expect(summaryStep.if).toBe(
      "always() && steps.run.outputs.bundle-dir != ''",
    );
    expect(summaryStep.env).toEqual({
      BUNDLE_DIR: '${{ steps.run.outputs.bundle-dir }}',
    });
    expect(summaryStep.run).not.toContain('${{');
  });
});

/** Runs the summary step's script with a stand-in npx, as the composite step would after the run step. */
function runSummary({
  npx = `for a in "$@"; do printf 'arg=%s\\n' "$a" >&2; done\nprintf '## Agent Picks results\\n'`,
  bundleDir,
  summary = true,
  summaryFile = join(tempDir(), 'step-summary'),
  rm,
}: {
  /** A stand-in for rm, which otherwise comes from the system. */
  rm?: string;
  npx?: string;
  bundleDir?: string;
  summary?: boolean;
  summaryFile?: string;
}) {
  const dir = bundleDir ?? tempDir();
  const runnerTemp = tempDir();
  try {
    writeFileSync(summaryFile, 'earlier\n');
  } catch {
    // A summary the step can't write: a directory stands in for it.
  }
  const r = spawnSync(
    '/bin/bash',
    // GitHub runs a bash step with -e and pipefail.
    ['--noprofile', '--norc', '-eo', 'pipefail', '-c', summaryStep.run!],
    {
      cwd: tempDir(),
      encoding: 'utf8',
      env: {
        BUNDLE_DIR: dir,
        // The stand-in npx first; the step's mktemp, cat and rm come from the system.
        PATH: [
          binDir({ npx, ...(rm && { rm }) }),
          dirname(process.execPath),
          '/usr/bin',
          '/bin',
        ].join(':'),
        GITHUB_ACTION_PATH: fileURLToPath(new URL('../..', import.meta.url)),
        RUNNER_TEMP: runnerTemp,
        ...(summary ? { GITHUB_STEP_SUMMARY: summaryFile } : {}),
      },
    },
  );
  return {
    status: r.status,
    stdout: r.stdout,
    args: r.stderr
      .split('\n')
      .filter((l) => l.startsWith('arg='))
      .map((l) => l.slice(4)),
    summary: (() => {
      try {
        return readFileSync(summaryFile, 'utf8');
      } catch {
        return null;
      }
    })(),
  };
}

describe("the action's summary", () => {
  it("appends this package's results as Markdown to the job summary", () => {
    const dir = tempDir();
    const run = runSummary({ bundleDir: dir });
    expect(run.status).toBe(0);
    expect(run.args).toEqual([
      '--yes',
      `@devtune/agentpicks@${packageJson.version}`,
      'results',
      dir,
      '--markdown',
    ]);
    expect(run.summary).toBe('earlier\n## Agent Picks results\n');
  });

  it('warns and leaves the summary as it was when results fails, without failing the job', () => {
    const run = runSummary({ npx: `printf 'partial'\nexit 1` });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      '::warning::The job summary has no Agent Picks results: agentpicks results couldn',
    );
    expect(run.summary).toBe('earlier\n');
  });

  it('succeeds once the summary is written, even when the temporary file stays behind', () => {
    const run = runSummary({
      npx: `printf '## Agent Picks results\\n'`,
      rm: 'exit 1',
    });
    expect(run).toMatchObject({
      status: 0,
      summary: 'earlier\n## Agent Picks results\n',
    });
  });

  it("warns without failing the job when the summary can't be written", () => {
    const run = runSummary({ summaryFile: tempDir() });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain(
      "::warning::The job summary has no Agent Picks results: the runner couldn't write it.",
    );
  });

  it('does nothing without a job summary or an out directory', () => {
    expect(runSummary({ summary: false }).args).toEqual([]);
    const missing = runSummary({ bundleDir: join(tempDir(), 'missing') });
    expect(missing).toMatchObject({
      status: 0,
      args: [],
      summary: 'earlier\n',
    });
  });
});

const tempDirs: string[] = [];
afterAll(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'agentpicks-action-'));
  tempDirs.push(dir);
  return dir;
}

/** A directory holding executables that print what they were given. */
function binDir(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, body] of Object.entries(files)) {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  }
  return dir;
}

/** Stands in for npx: prints the directory it runs in, the DevTune variables it sees, then its arguments. */
const NPX = [
  `printf 'cwd=%s\\n' "$PWD"`,
  ...[
    'DEVTUNE_API_KEY',
    'DEVTUNE_PROJECT_ID',
    'DEVTUNE_API_BASE_URL',
    'AGENTPICKS_REQUIRE_UPLOAD',
  ].map((v) => `printf '${v}=%s\\n' "\${${v}-unset}"`),
  `for a in "$@"; do printf 'arg=%s\\n' "$a"; done`,
].join('\n');

/**
 * Runs the action's script as the composite step would, with every input at its default unless
 * `inputs` sets it and `env` standing for the job's environment.
 */
function runScript({
  inputs = {},
  env = {},
  path = [binDir({ npx: NPX }), dirname(process.execPath)],
  files = [],
  contents = {},
  links = {},
}: {
  inputs?: Record<string, string>;
  env?: Record<string, string>;
  path?: string[];
  /** Files written into the workspace before the step runs, by their path in it. */
  files?: string[];
  /** Files written into the workspace with their text, by their path in it. */
  contents?: Record<string, string>;
  /** Symlink paths and their targets, relative to the workspace. */
  links?: Record<string, string>;
}) {
  const cwd = tempDir();
  for (const [file, text] of [
    ...files.map((file) => [file, ''] as const),
    ...Object.entries(contents),
  ]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  for (const [link, target] of Object.entries(links)) {
    mkdirSync(dirname(join(cwd, link)), { recursive: true });
    symlinkSync(join(cwd, target), join(cwd, link));
  }
  const runnerTemp = tempDir();
  const output = join(cwd, 'github-output');
  writeFileSync(output, '');
  const githubPath = join(cwd, 'github-path');
  writeFileSync(githubPath, '');
  const stepEnv = Object.fromEntries(
    Object.entries(action.inputs).map(([name, input]) => [
      envName(name),
      inputs[name] ?? input.default ?? '',
    ]),
  );
  // GitHub runs a composite bash step with --noprofile --norc. Without them, bash reads the
  // developer's ~/.bashrc here (Node's stdin is a socket, which bash takes for an ssh session), and a
  // PATH it prepends puts the real npx ahead of the stand-in.
  const r = spawnSync('/bin/bash', ['--noprofile', '--norc', '-c', script], {
    cwd,
    encoding: 'utf8',
    env: {
      ...env,
      ...stepEnv,
      // A category unless the test sets one, or a setup in its place.
      [envName('category')]:
        inputs.category ?? (inputs.setup ? '' : 'error-tracking'),
      PATH: path.join(':'),
      GITHUB_ACTION_PATH: fileURLToPath(new URL('../..', import.meta.url)),
      GITHUB_OUTPUT: output,
      GITHUB_PATH: githubPath,
      RUNNER_TEMP: runnerTemp,
    },
  });
  const lines = r.stdout.split('\n');
  const seen = (v: string) =>
    lines.find((l) => l.startsWith(`${v}=`))?.slice(v.length + 1);
  return {
    status: r.status,
    stderr: r.stderr,
    cwd,
    runnerTemp,
    npxCwd: seen('cwd'),
    output: readFileSync(output, 'utf8'),
    githubPath: readFileSync(githubPath, 'utf8'),
    stdout: r.stdout,
    args: lines.filter((l) => l.startsWith('arg=')).map((l) => l.slice(4)),
    devtune: {
      key: seen('DEVTUNE_API_KEY'),
      project: seen('DEVTUNE_PROJECT_ID'),
      base: seen('DEVTUNE_API_BASE_URL'),
    },
    requireUpload: seen('AGENTPICKS_REQUIRE_UPLOAD'),
  };
}

const JOB_ENV = {
  DEVTUNE_API_KEY: 'dtk_live_job',
  DEVTUNE_PROJECT_ID: 'job-project',
  DEVTUNE_API_BASE_URL: 'https://elsewhere.example/api/v2',
};

describe("the action's script", () => {
  it("runs this package's version of the CLI and names the out directory", () => {
    const run = runScript({ inputs: { stack: 'nextjs' } });
    expect(run.status).toBe(0);
    expect(run.args.slice(0, 3)).toEqual([
      '--yes',
      `@devtune/agentpicks@${packageJson.version}`,
      'run',
    ]);
    expect(run.output).toBe(`bundle-dir=${join(run.cwd, DEFAULT_OUT_DIR)}\n`);
  });

  it('takes every DevTune value from the inputs when the key is set, never as an argument', () => {
    const run = runScript({
      inputs: {
        'devtune-api-key': 'dtk_live_input',
        'devtune-project-id': 'input-project',
      },
      env: JOB_ENV,
    });
    expect(run.devtune).toEqual({
      key: 'dtk_live_input',
      project: 'input-project',
      base: 'unset',
    });
    expect(run.args.join(' ')).not.toMatch(/dtk_live|input-project/);
  });

  it('requires the upload unless no-upload is true, so a missing key fails the step instead of keeping bundles on the runner', () => {
    expect(runScript({}).requireUpload).toBe('1');
    const local = runScript({ inputs: { 'no-upload': 'true' } });
    expect(local.requireUpload).toBe('unset');
    expect(local.args).toContain('--no-upload');
  });

  it('refuses a project id input without a key before running anything', () => {
    const run = runScript({
      inputs: { 'devtune-project-id': 'input-project' },
      env: JOB_ENV,
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'devtune-project-id is set and devtune-api-key is empty',
    );
    expect(run.args).toEqual([]);
  });

  it("passes concurrency through, 1 included, and unset leaves it to the CLI's default", () => {
    const argsOf = (run: ReturnType<typeof runScript>) =>
      run.args.map((arg) => arg.replace(run.cwd, '<workspace>'));
    const plain = runScript({ inputs: { stack: 'nextjs' } });
    expect(argsOf(plain)).toEqual([
      '--yes',
      `@devtune/agentpicks@${packageJson.version}`,
      'run',
      '--category',
      'error-tracking',
      '--out',
      '<workspace>/agentpicks-runs',
      '--stack',
      'nextjs',
    ]);
    expect(action.inputs.concurrency).not.toHaveProperty('default');
    const one = runScript({ inputs: { stack: 'nextjs', concurrency: '1' } });
    expect(argsOf(one)).toEqual([...argsOf(plain), '--concurrency', '1']);
    const two = runScript({ inputs: { stack: 'nextjs', concurrency: '2' } });
    expect(two.args.slice(-2)).toEqual(['--concurrency', '2']);
  });

  it('takes a key input alone, leaving the project to DevTune', () => {
    const run = runScript({
      inputs: { 'devtune-api-key': 'dtk_live_input' },
      env: JOB_ENV,
    });
    expect(run.status).toBe(0);
    expect(run.devtune).toEqual({
      key: 'dtk_live_input',
      project: 'unset',
      base: 'unset',
    });
  });

  it('keeps the default out directory out of Git in the checkout, never replacing its .gitignore or touching another out', () => {
    const run = runScript({});
    expect(run.status, run.stderr).toBe(0);
    expect(
      readFileSync(join(run.cwd, 'agentpicks-runs', '.gitignore'), 'utf8'),
    ).toBe('*\n');
    expect(spawnSync('git', ['-C', run.cwd, 'init', '-q']).status).toBe(0);
    expect(
      spawnSync('git', [
        '-C',
        run.cwd,
        'check-ignore',
        '-q',
        'agentpicks-runs/run/manifest.json',
      ]).status,
    ).toBe(0);

    const kept = runScript({ files: ['agentpicks-runs/.gitignore'] });
    expect(kept.status, kept.stderr).toBe(0);
    expect(
      readFileSync(join(kept.cwd, 'agentpicks-runs', '.gitignore'), 'utf8'),
    ).toBe('');

    const custom = runScript({ inputs: { out: 'my-runs' } });
    expect(custom.status, custom.stderr).toBe(0);
    expect(existsSync(join(custom.cwd, 'my-runs'))).toBe(false);
    expect(existsSync(join(custom.cwd, 'agentpicks-runs'))).toBe(false);
  });

  it('runs npx outside the checkout, with the repository and out paths resolved in it', () => {
    const run = runScript({ inputs: { repo: '.' } });
    expect(run.status).toBe(0);
    expect(run.npxCwd).toBe(run.runnerTemp);
    expect(run.args).toContain(run.cwd);
    expect(run.args).toContain(join(run.cwd, DEFAULT_OUT_DIR));
  });

  it("keeps the job's DevTune values when the key and project inputs are empty", () => {
    const run = runScript({
      inputs: { 'devtune-api-base-url': 'https://ignored.example/api/v2' },
      env: JOB_ENV,
    });
    expect(run.devtune).toEqual({
      key: 'dtk_live_job',
      project: 'job-project',
      base: 'https://elsewhere.example/api/v2',
    });
  });

  it('refuses a Node.js older than 20 before running anything', () => {
    const run = runScript({
      path: [binDir({ npx: NPX, node: 'echo 18.20.4' })],
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'needs Node.js 20 or later on the runner, not 18.20.4',
    );
    expect(run.args).toEqual([]);
  });

  it('refuses a runner without Node.js', () => {
    const run = runScript({ path: [binDir({ npx: NPX })] });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'needs Node.js 20 or later on the runner, which has none',
    );
  });

  it('runs a setup file by its path in the workspace, with no --category', () => {
    const run = runScript({
      inputs: { setup: 'agentpicks/error-tracking.yaml', repo: '.' },
    });
    expect(run.status).toBe(0);
    expect(run.args.slice(2)).toEqual([
      'run',
      join(run.cwd, 'agentpicks/error-tracking.yaml'),
      '--out',
      join(run.cwd, DEFAULT_OUT_DIR),
      '--repo',
      run.cwd,
    ]);
  });

  it('passes a setup name as it is, for the DevTune setup of that name', () => {
    const run = runScript({ inputs: { setup: 'add-feature-flags' } });
    expect(run.status).toBe(0);
    expect(run.args.slice(2, 4)).toEqual(['run', 'add-feature-flags']);
    expect(run.args).not.toContain('--category');
  });

  it.each([['yaml'], ['yml']])(
    'runs a local .%s setup by name from the runner temp directory',
    (ext) => {
      const file = `agentpicks/error-tracking.${ext}`;
      const run = runScript({
        inputs: { setup: 'error-tracking' },
        files: [file],
      });
      expect(run.status).toBe(0);
      expect(run.npxCwd).toBe(run.runnerTemp);
      expect(run.args.slice(2, 4)).toEqual(['run', join(run.cwd, file)]);
    },
  );

  it('prefers .yaml when both local extensions match', () => {
    const run = runScript({
      inputs: { setup: 'error-tracking' },
      files: [
        'agentpicks/error-tracking.yaml',
        'agentpicks/error-tracking.yml',
      ],
    });
    expect(run.status).toBe(0);
    expect(run.args[3]).toBe(join(run.cwd, 'agentpicks/error-tracking.yaml'));
  });

  it.each([true, false])(
    'passes the local setup symlink path to the CLI even when its target is missing (target exists: %s)',
    (exists) => {
      const file = 'agentpicks/error-tracking.yaml';
      const target = 'setups/error-tracking.yaml';
      const run = runScript({
        inputs: { setup: 'error-tracking' },
        files: exists ? [target] : [],
        links: { [file]: target },
      });
      expect(run.status).toBe(0);
      expect(run.args[3]).toBe(join(run.cwd, file));
    },
  );

  it('runs the DevTune setup when explicitly selected even if a local file matches', () => {
    const run = runScript({
      inputs: { setup: 'error-tracking', 'setup-source': 'devtune' },
      files: ['agentpicks/error-tracking.yaml'],
    });
    expect(run.status).toBe(0);
    expect(run.args.slice(2, 4)).toEqual(['run', 'error-tracking']);
  });

  it('refuses an invalid setup-source before running anything', () => {
    const run = runScript({
      inputs: { setup: 'error-tracking', 'setup-source': 'local' },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      'setup-source takes auto or devtune, not local.',
    );
    expect(run.args).toEqual([]);
  });

  it('refuses both a setup and a category before running anything', () => {
    const run = runScript({
      inputs: { setup: 'error-tracking', category: 'error-tracking' },
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Set setup or category, not both');
    expect(run.args).toEqual([]);
  });

  it('refuses neither a setup nor a category before running anything', () => {
    const run = runScript({ inputs: { category: '' } });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain('Set setup to a setup file');
    expect(run.args).toEqual([]);
  });
});

/** What `agentpicks agent-install <agent>` prints on a Linux x86-64 runner under GitHub Actions, from the CLI itself. */
async function cliInstall(...argv: string[]): Promise<string> {
  const lines: string[] = [];
  const code = await main(['agent-install', ...argv], {
    io: fakeHost({ env: { GITHUB_ACTIONS: 'true' } }),
    out: (line) => lines.push(line),
    err: () => {},
    cwd: '/',
    dockerfileDir: '/',
    stdinIsTerminal: false,
  });
  expect(code).toBe(0);
  return lines.join('\n');
}

/**
 * Stands in for npx: for `agent-install`, notes the agent on stderr and prints `install`, or `refusal` on stderr with
 * exit 1; otherwise prints its PATH and does what NPX does.
 */
function installNpx(install: string, refusal?: string): string {
  const file = join(tempDir(), 'install.json');
  writeFileSync(file, refusal ?? install);
  return [
    'if [ "$3" = agent-install ]; then',
    `  pkg="$2"; shift 3; printf 'agent-install=%s %s\\n' "$pkg" "$*" >&2`,
    refusal ? `  cat '${file}' >&2; exit 1` : `  cat '${file}'; exit 0`,
    'fi',
    `printf 'PATH=%s\\n' "$PATH"`,
    NPX,
  ].join('\n');
}

/** Variables npm and curl must not see while the step holds them. */
const SECRETS = {
  DEVTUNE_API_KEY: 'dtk_live_job',
  ANTHROPIC_API_KEY: 'sk-ant-job',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-job',
};

/** Stands in for a download tool: prints its arguments and which secrets it sees, prefixed with its name. */
const printsArgsAndSecrets = (name: string, then = '') =>
  [
    `for a in "$@"; do printf '${name}=%s\\n' "$a"; done`,
    ...[...Object.keys(SECRETS), 'INPUT_DEVTUNE_API_KEY'].map(
      (v) => `printf '${name}-sees-${v}=%s\\n' "\${${v}-unset}"`,
    ),
    then,
  ].join('\n');

/** A runner PATH of `files` first, then Node.js and the system's tools. */
const runnerPath = (files: Record<string, string>) => [
  binDir(files),
  dirname(process.execPath),
  '/usr/bin',
  '/bin',
];

const sha256Of = (path: string) =>
  createHash('sha256').update(readFileSync(path)).digest('hex');

describe("the action's install-agent input", () => {
  it('defaults to false, which installs nothing and leaves the job PATH alone', () => {
    expect(action.inputs['install-agent']?.default).toBe('false');
    const run = runScript({
      inputs: { agent: 'claude-code' },
      path: runnerPath({
        npx: installNpx('{}'),
        npm: printsArgsAndSecrets('npm'),
      }),
    });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stderr).not.toContain('agent-install=');
    expect(run.stdout).not.toContain('npm=');
    expect(run.githubPath).toBe('');
  });

  it.each(Object.keys(AGENT_NPM_PACKAGES) as VersionedAgent[])(
    'installs %s at the version the CLI it runs locks, on PATH for the run and the job, without the keys',
    async (kind) => {
      const agent = kind.replace('_', '-');
      const run = runScript({
        inputs: {
          agent,
          'install-agent': 'true',
          'devtune-api-key': 'dtk_live_input',
        },
        env: SECRETS,
        path: runnerPath({
          npx: installNpx(await cliInstall(agent)),
          npm: printsArgsAndSecrets('npm'),
        }),
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain(
        `agent-install=@devtune/agentpicks@${packageJson.version} ${agent}`,
      );
      const bin = join(run.runnerTemp, 'agentpicks-agent', 'bin');
      const npm = run.stdout.split('\n').filter((l) => l.startsWith('npm'));
      expect(npm).toEqual([
        'npm=install',
        'npm=--global',
        `npm=--prefix`,
        `npm=${join(run.runnerTemp, 'agentpicks-agent')}`,
        'npm=--no-audit',
        'npm=--no-fund',
        'npm=--',
        `npm=${AGENT_NPM_PACKAGES[kind].package}@${lockedNpmVersion(kind)}`,
        'npm-sees-DEVTUNE_API_KEY=unset',
        'npm-sees-ANTHROPIC_API_KEY=unset',
        'npm-sees-CLAUDE_CODE_OAUTH_TOKEN=unset',
        'npm-sees-INPUT_DEVTUNE_API_KEY=unset',
      ]);
      expect(run.githubPath).toBe(`${bin}\n`);
      expect(run.stdout).toContain(`PATH=${bin}:`);
      // The run itself still gets its keys and its agent.
      expect(run.devtune.key).toBe('dtk_live_input');
      expect(run.args.slice(-2)).toEqual(['--agent', agent]);
    },
  );

  it.each([
    ['antigravity', 'agy', 'antigravity'],
    ['muse-code', 'muse', undefined],
  ])(
    "installs %s's checked download as %s, taking the binary out of a tarball",
    (agent, command, extract) => {
      const source = tempDir();
      const binary = join(source, extract ?? 'muse-download');
      writeFileSync(binary, '#!/bin/sh\necho agent\n');
      const download = extract ? join(source, 'agent.tar.gz') : binary;
      if (extract)
        expect(
          spawnSync('tar', ['-czf', download, '-C', source, extract]).status,
        ).toBe(0);
      const install = JSON.stringify({
        agent,
        command,
        version: '1.0.0',
        url: 'https://example.com/agent',
        sha256: sha256Of(download),
        ...(extract && { extract }),
      });
      const run = runScript({
        inputs: { agent, 'install-agent': 'true' },
        env: SECRETS,
        path: runnerPath({
          npx: installNpx(install),
          curl: printsArgsAndSecrets(
            'curl',
            `while [ $# -gt 0 ]; do [ "$1" = -o ] && cp '${download}' "$2"; shift; done`,
          ),
        }),
      });
      expect(run.status, run.stderr).toBe(0);
      const bin = join(run.runnerTemp, 'agentpicks-agent', 'bin');
      expect(readFileSync(join(bin, command), 'utf8')).toBe(
        '#!/bin/sh\necho agent\n',
      );
      expect(spawnSync(join(bin, command)).stdout.toString()).toBe('agent\n');
      expect(run.stdout).toContain('curl=https://example.com/agent');
      expect(run.stdout).toContain('curl-sees-ANTHROPIC_API_KEY=unset');
      expect(run.githubPath).toBe(`${bin}\n`);
      expect(existsSync(join(bin, '..', 'download'))).toBe(false);
    },
  );

  it('refuses a download whose checksum differs from the lock, before the run', async () => {
    const run = runScript({
      inputs: { agent: 'antigravity', 'install-agent': 'true' },
      path: runnerPath({
        npx: installNpx(await cliInstall('antigravity')),
        curl: `while [ $# -gt 0 ]; do [ "$1" = -o ] && echo tampered > "$2"; shift; done`,
      }),
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      `::error::The antigravity download from ${ANTIGRAVITY_LOCK.url} doesn't match the SHA-256 agentpicks ${packageJson.version} locks, so it wasn't installed.`,
    );
    expect(run.output).toBe('');
    expect(run.githubPath).toBe('');
    expect(run.args).toEqual([]);
  });

  it('refuses without agent or a setup file in the workspace, or with a value other than true or false, before running anything', () => {
    const refusal =
      '::error::install-agent installs the agent named by agent, or each agent a setup file in the workspace lists, and neither is set. Set agent, such as agent: claude-code.';
    const refused: Record<string, string>[] = [
      { 'install-agent': 'true' },
      { 'install-agent': 'true', setup: 'error-tracking' },
    ];
    for (const inputs of refused) {
      const missing = runScript({ inputs });
      expect(missing.status).toBe(1);
      expect(missing.stderr).toContain(refusal);
      expect(missing.args).toEqual([]);
    }
    const yes = runScript({
      inputs: { agent: 'codex', 'install-agent': 'yes' },
    });
    expect(yes.status).toBe(1);
    expect(yes.stderr).toContain(
      '::error::install-agent takes true or false, not yes.',
    );
  });

  it('fails the step when the CLI has no install for the agent', () => {
    const npm = printsArgsAndSecrets('npm');
    const refused = runScript({
      inputs: { agent: 'cursor', 'install-agent': 'true' },
      path: runnerPath({
        npx: installNpx('', "agentpicks can't install cursor."),
        npm,
      }),
    });
    expect(refused.status).toBe(1);
    expect(refused.stderr).toContain("agentpicks can't install cursor.");
    expect(refused.stdout).not.toContain('npm=');
    expect(refused.output).toBe('');
  });
});

describe("the action's install-agent input without agent", () => {
  const SETUP = 'agentpicks/error-tracking.yaml';
  const setupWith = (agents: string) =>
    `from: error-tracking\nstacks: [nextjs]\n${agents}`;

  /** What this package's `agent-install --setup` prints for a setup file with `text`. */
  async function setupInstalls(text: string): Promise<string> {
    const file = join(tempDir(), 'setup.yaml');
    writeFileSync(file, text);
    return cliInstall('--setup', file);
  }

  it.each([
    ['the one agent', 'agents: [codex]\n', ['codex']],
    ['each agent', 'agents: [claude-code, codex]\n', ['claude_code', 'codex']],
  ] as const)(
    'installs %s the setup file lists, on PATH once, and runs the setup with its own agents',
    async (_, agents, kinds) => {
      const text = setupWith(agents);
      const run = runScript({
        inputs: { setup: 'error-tracking', 'install-agent': 'true' },
        contents: { [SETUP]: text },
        env: SECRETS,
        path: runnerPath({
          npx: installNpx(await setupInstalls(text)),
          npm: printsArgsAndSecrets('npm'),
        }),
      });
      expect(run.status, run.stderr).toBe(0);
      expect(run.stderr).toContain(
        `agent-install=@devtune/agentpicks@${packageJson.version} --setup ${join(run.cwd, SETUP)}`,
      );
      const specs = run.stdout
        .split('\n')
        .filter((l) => l.startsWith('npm=') && l.includes('@'))
        .map((l) => l.slice(4));
      expect(specs).toEqual(
        kinds.map(
          (kind) =>
            `${AGENT_NPM_PACKAGES[kind].package}@${lockedNpmVersion(kind)}`,
        ),
      );
      expect(run.stdout).toContain('npm-sees-ANTHROPIC_API_KEY=unset');
      const bin = join(run.runnerTemp, 'agentpicks-agent', 'bin');
      expect(run.githubPath).toBe(`${bin}\n`);
      expect(run.args).not.toContain('--agent');
    },
  );

  it('refuses a setup file that lists no agents, before the run', async () => {
    const text = setupWith('');
    const run = runScript({
      inputs: { setup: 'error-tracking', 'install-agent': 'true' },
      contents: { [SETUP]: text },
      path: runnerPath({
        npx: installNpx(await setupInstalls(text)),
        npm: printsArgsAndSecrets('npm'),
      }),
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(
      '::error::install-agent installs each agent the setup file lists when agent is empty, and error-tracking lists none. Set agent, such as agent: claude-code, or add agents: to the setup file.',
    );
    expect(run.stdout).not.toContain('npm=');
    expect(run.output).toBe('');
    expect(run.args).toEqual([]);
  });
});
