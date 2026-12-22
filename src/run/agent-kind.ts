/** ABOUTME: The coding agents a run can launch in the sandbox, by the kind a run records. */

/** Every agent a run can launch, in the order tests list them. */
export const AGENT_KINDS = [
  'claude_code',
  'codex',
  'opencode',
  'pi',
  'muse_code',
  'antigravity',
] as const;

export type AgentKind = (typeof AGENT_KINDS)[number];

/** Remote Streamable HTTP with a bearer header in the pinned, isolated launches (spec 56). */
export const AGENT_MCP_SUPPORT = {
  claude_code: true,
  codex: true,
  opencode: true,
  pi: false,
  muse_code: true,
  antigravity: true,
} satisfies Record<AgentKind, boolean>;

/** The API an agent's model is called through, which decides the key it holds. */
export type ModelProvider = 'anthropic' | 'openai' | 'gateway';
