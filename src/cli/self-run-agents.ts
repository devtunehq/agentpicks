/**
 * ABOUTME: The coding agents a self-run can launch, by name, command and `--agent` alias. Plain
 * data with no Node imports, so the setup file schema can read it from the package's root export,
 * which the web app's client bundles load.
 */
import type { VersionedAgent } from '../run/agent-version';
import { ANTIGRAVITY_LOCK } from '../run/antigravity-lock';
import { MUSE_CODE_LOCK } from '../run/muse-code-lock';

export interface SelfRunAgent {
  kind: VersionedAgent | 'antigravity' | 'muse_code';
  name: string;
  /** The command it installs on PATH. */
  command: string;
  /** What `--agent` accepts for it. */
  aliases: string[];
  /**
   * The version the sandbox runs whatever this machine has, for an agent with no npm release to install a version of:
   * the Antigravity CLI's pin, and Muse Code's.
   */
  pinnedVersion?: string;
}

/**
 * The `--agent` name of an agent kind a run or DevTune records (`claude-code` for `claude_code`), which every --json
 * output names agents by; the kind itself for one no self-run launches.
 */
export function agentSlug(kind: string): string {
  return (
    SELF_RUN_AGENTS.find((agent) => agent.kind === kind)?.aliases[0] ?? kind
  );
}

/** The agents a self-run can launch, in the order they are listed. */
export const SELF_RUN_AGENTS: SelfRunAgent[] = [
  {
    kind: 'claude_code',
    name: 'Claude Code',
    command: 'claude',
    aliases: ['claude-code', 'claude', 'claude_code'],
  },
  {
    kind: 'codex',
    name: 'Codex',
    command: 'codex',
    aliases: ['codex'],
  },
  {
    kind: 'opencode',
    name: 'OpenCode',
    command: 'opencode',
    aliases: ['opencode'],
  },
  { kind: 'pi', name: 'Pi', command: 'pi', aliases: ['pi'] },
  {
    kind: 'antigravity',
    name: 'Antigravity CLI',
    command: 'agy',
    aliases: ['antigravity', 'agy', 'antigravity-cli'],
    pinnedVersion: ANTIGRAVITY_LOCK.version,
  },
  {
    kind: 'muse_code',
    name: 'Muse Code',
    command: 'muse',
    aliases: ['muse-code', 'muse', 'muse_code'],
    pinnedVersion: MUSE_CODE_LOCK.version,
  },
];
