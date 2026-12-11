/**
 * ABOUTME: Checks `agentpicks agent-install`: each npm agent's install is its package at the version its committed
 * lock names, a binary agent's is its pinned build for the machine's CPU, `--setup` lists one per agent a setup file
 * names, refusals name what to do, and the JSON
 * survives GitHub Actions' output filtering. Also fails when an `npm install -g` of an agent in the docs, the README
 * or the Local Runner page pins a version other than the lock's.
 */
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { AGENT_NPM_PACKAGES, type VersionedAgent } from '../run/agent-version';
import { ANTIGRAVITY_LOCK } from '../run/antigravity-lock';
import { MUSE_CODE_AARCH64_LOCK, MUSE_CODE_LOCK } from '../run/muse-code-lock';
import { agentInstall, lockedNpmVersion } from './agent-install';
import { fakeHost } from './fake-host';
import { main, type CliContext } from './main';

const LINUX_X64 = { platform: 'linux', arch: 'x64' } as const;

/** Runs `agentpicks <argv>` on a fake Linux machine and returns its exit code and lines. */
async function run(argv: string[], env: Record<string, string> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const ctx: CliContext = {
    io: fakeHost({ env }),
    out: (line) => lines.push(line),
    err: (line) => errors.push(line),
    cwd: '/work',
    dockerfileDir: '/docker',
    stdinIsTerminal: false,
  };
  const code = await main(argv, ctx);
  return { code, lines, errors };
}

describe('agentpicks agent-install', () => {
  it("prints Claude Code's package at the version the agent-tools lock installs", async () => {
    const { code, lines } = await run(['agent-install', 'claude-code']);
    expect(code).toBe(0);
    expect(JSON.parse(lines.join('\n'))).toEqual({
      agent: 'claude-code',
      command: 'claude',
      version: lockedNpmVersion('claude_code'),
      npm: `@anthropic-ai/claude-code@${lockedNpmVersion('claude_code')}`,
    });
  });

  it.each(Object.keys(AGENT_NPM_PACKAGES) as VersionedAgent[])(
    "installs %s's npm package at its lock's version",
    (kind) => {
      const install = agentInstall(kind.replace('_', '-'), LINUX_X64);
      expect(install).toMatchObject({
        version: lockedNpmVersion(kind),
        npm: `${AGENT_NPM_PACKAGES[kind].package}@${lockedNpmVersion(kind)}`,
      });
    },
  );

  it('takes any --agent alias and names the agent by its --agent value', () => {
    expect(agentInstall('Claude', LINUX_X64).agent).toBe('claude-code');
    expect(agentInstall('agy', LINUX_X64).agent).toBe('antigravity');
  });

  it("gives a binary agent's pinned build for the machine's CPU, with its checksum", () => {
    expect(agentInstall('antigravity', LINUX_X64)).toEqual({
      agent: 'antigravity',
      command: 'agy',
      version: ANTIGRAVITY_LOCK.version,
      url: ANTIGRAVITY_LOCK.url,
      sha256: ANTIGRAVITY_LOCK.sha256,
      extract: 'antigravity',
    });
    expect(
      agentInstall('antigravity', { platform: 'linux', arch: 'arm64' }),
    ).toMatchObject({
      url: ANTIGRAVITY_LOCK.aarch64.url,
      sha256: ANTIGRAVITY_LOCK.aarch64.sha256,
    });
    expect(agentInstall('muse-code', LINUX_X64)).toEqual({
      agent: 'muse-code',
      command: 'muse',
      version: MUSE_CODE_LOCK.version,
      url: MUSE_CODE_LOCK.url,
      sha256: MUSE_CODE_LOCK.sha256,
    });
    expect(
      agentInstall('muse-code', { platform: 'linux', arch: 'arm64' }),
    ).toMatchObject({
      url: MUSE_CODE_AARCH64_LOCK.url,
      sha256: MUSE_CODE_AARCH64_LOCK.sha256,
    });
  });

  it('refuses a binary agent off Linux, an agent it has no install for, and anything but one agent', async () => {
    expect(() =>
      agentInstall('muse-code', { platform: 'darwin', arch: 'arm64' }),
    ).toThrow(
      `Muse Code ${MUSE_CODE_LOCK.version} is locked for Linux on x86-64 or arm64, and this machine is darwin on arm64. Run it on a Linux machine.`,
    );
    const cursor = await run(['agent-install', 'cursor']);
    expect(cursor.code).toBe(1);
    expect(cursor.errors).toEqual([
      "agentpicks can't install cursor. Choose one of: claude-code, codex, opencode, pi, antigravity, muse-code.",
    ]);
    for (const argv of [[], ['codex', 'pi'], ['--json']]) {
      const refused = await run(['agent-install', ...argv]);
      expect(refused.code).toBe(1);
      expect(refused.errors).toEqual([
        'agentpicks agent-install takes one agent: agentpicks agent-install claude-code.',
      ]);
    }
  });

  it('prints the same JSON under GitHub Actions, where every line is filtered', async () => {
    const plain = await run(['agent-install', 'muse-code']);
    const actions = await run(['agent-install', 'muse-code'], {
      GITHUB_ACTIONS: 'true',
    });
    expect(actions.lines).toEqual(plain.lines);
    expect(JSON.parse(actions.lines.join('\n'))).toEqual(
      agentInstall('muse-code', LINUX_X64),
    );
  });
});

/** Each agent's kind by its npm package. */
const AGENT_BY_PACKAGE = new Map(
  Object.entries(AGENT_NPM_PACKAGES).map(([kind, { package: name }]) => [
    name,
    kind as VersionedAgent,
  ]),
);

/** Each agent package an `npm install -g` in `text` installs, with the version it pins, if any. */
function agentPins(text: string) {
  return [...text.matchAll(/npm install -g ([^\n`'"|]+)/g)].flatMap(
    ([, packages]) =>
      packages!
        .trim()
        .split(/\s+/)
        .flatMap((pin) => {
          const [, name, version] = /^(@?[^@]+)(?:@(.+))?$/.exec(pin) ?? [];
          const kind = name && AGENT_BY_PACKAGE.get(name);
          return kind ? [{ pin, kind, version }] : [];
        }),
  );
}

/** The pins in `text` whose version isn't the one the agent's lock names. */
function driftedPins(text: string): string[] {
  return agentPins(text)
    .filter(({ kind, version }) => version !== lockedNpmVersion(kind))
    .map(({ pin }) => pin);
}

const REPOSITORY = fileURLToPath(new URL('../../../../', import.meta.url));
const docsDir = join(REPOSITORY, 'apps/docs');
const pages = [
  ...readdirSync(docsDir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.mdx'))
    .map((path) => join(docsDir, path)),
  join(REPOSITORY, 'packages/agentpicks/README.md'),
  join(
    REPOSITORY,
    'apps/web/app/(marketing)/product/_components/local-runner-example.ts',
  ),
];

describe('agentpicks agent-install --setup', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });
  /** A setup file holding `text`, in a directory of its own. */
  const setupFile = (text: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'agentpicks-agent-install-'));
    dirs.push(dir);
    const path = join(dir, 'error-tracking.yaml');
    writeFileSync(path, text);
    return path;
  };

  it("lists each agent the setup file's agents names, as agent-install prints it, and none for a file without agents", async () => {
    const both = setupFile(
      'from: error-tracking\nstacks: [nextjs]\nagents: [claude-code, antigravity]\n',
    );
    const listed = await run(['agent-install', '--setup', both]);
    expect(listed.code, listed.errors.join('\n')).toBe(0);
    expect(JSON.parse(listed.lines.join('\n'))).toEqual([
      agentInstall('claude-code', LINUX_X64),
      agentInstall('antigravity', LINUX_X64),
    ]);
    const none = setupFile('from: error-tracking\nstacks: [nextjs]\n');
    const empty = await run(['agent-install', '--setup', none]);
    expect(empty.code).toBe(0);
    expect(JSON.parse(empty.lines.join('\n'))).toEqual([]);
  });

  it('refuses a setup file that does not read, and anything but one file', async () => {
    const bad = setupFile('agents: [cursor]\n');
    const refused = await run(['agent-install', '--setup', bad]);
    expect(refused.code).toBe(1);
    expect(refused.errors.join('\n')).toContain(`${bad}: agents`);
    for (const argv of [[], ['a.yaml', 'b.yaml'], ['--json']]) {
      const wrong = await run(['agent-install', '--setup', ...argv]);
      expect(wrong.code).toBe(1);
      expect(wrong.errors).toEqual([
        'agentpicks agent-install --setup takes one setup file: agentpicks agent-install --setup agentpicks/error-tracking.yaml.',
      ]);
    }
  });
});

describe('the agent versions the docs pin', () => {
  it('pins each agent at the version its lock names, in every page that installs one', () => {
    const drifted = pages.flatMap((page) =>
      driftedPins(readFileSync(page, 'utf8')).map(
        (pin) => `${page.slice(REPOSITORY.length)}: ${pin}`,
      ),
    );
    expect(drifted).toEqual([]);
  });

  it('fails a pin that differs from the lock or has none, wherever it sits on the line', () => {
    expect(
      driftedPins(
        `\`npm install -g @anthropic-ai/claude-code@0.0.0-drift\`\nnpm install -g @openai/codex\nnpm install -g opencode-ai@${lockedNpmVersion('opencode')} @earendil-works/pi-coding-agent@0.0.0-drift`,
      ),
    ).toEqual([
      '@anthropic-ai/claude-code@0.0.0-drift',
      '@openai/codex',
      '@earendil-works/pi-coding-agent@0.0.0-drift',
    ]);
  });
});
