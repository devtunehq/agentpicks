/**
 * ABOUTME: The warning `agentpicks run` prints before a costly test (spec 50 § 4.2): 3 or more runs with one agent on a
 * flagship model its own config chose, rather than `--model`. It names the model, where it came from and the run
 * count, and how to pick another; it names no price and asks nothing.
 */

import type { HostAgent } from '../cli/discover';
import { agentSlug } from '../cli/self-run-agents';

/**
 * The flagship models, at the top of DevTune's price table: Claude Opus and Fable by any version (`claude-opus-5-5`)
 * and Claude Code's aliases for them (`opus`, `fable`), and GPT-6 Astra and Sol by any point release (`gpt-6-astra`,
 * `gpt-6.2-astra`, `gpt-6.1-sol`), each with any dated id beneath it.
 */
const FLAGSHIP =
  /^(?:opus|fable|claude-(?:opus|fable)-.+|gpt-6(?:\.\d+)?-(?:astra|sol)(?:-.+)?)$/;

/** A cheaper model each agent takes, for the warning's example, by the provider a provider-qualified model names. */
const ALTERNATIVES: Partial<
  Record<HostAgent['kind'], (model: string) => string>
> = {
  claude_code: () => 'sonnet',
  codex: () => 'gpt-6-luna',
  opencode: providerAlternative,
  pi: providerAlternative,
};

function providerAlternative(model: string): string {
  return model.startsWith('openai/')
    ? 'openai/gpt-6-luna'
    : 'anthropic/claude-sonnet-5-5';
}

/** Whether a model, as an agent's config names it, is a flagship: `opus[1m]`, `anthropic/claude-opus-5-5`. */
export function isFlagship(model: string): boolean {
  const name = model
    .toLowerCase()
    .replace(/^(?:anthropic|openai)\//, '')
    .replace(/\[1m\]$/, '');
  return FLAGSHIP.test(name);
}

/** Runs from here on make the warning; fewer cost little enough to go without one. */
const WARN_AT_RUNS = 3;

/**
 * The warning for `runs` runs with `agent`, or null when they don't call for one. When the test runs `several` agents,
 * `--model` needs `--agent` beside it, so the example names both.
 */
export function flagshipWarning(
  agent: HostAgent,
  runs: number,
  { several = false }: { several?: boolean } = {},
): string | null {
  const alternative = ALTERNATIVES[agent.kind];
  if (
    runs < WARN_AT_RUNS ||
    agent.modelSource === '--model' ||
    !alternative ||
    !isFlagship(agent.model)
  )
    return null;
  const flags = several
    ? `--agent and --model, such as --agent ${agentSlug(agent.kind)} --model`
    : '--model, such as --model';
  return `${agent.model} (from ${agent.modelSource}) is a flagship model, and this test makes ${runs} runs with it. To use another, pass ${flags} ${alternative(agent.model)}.`;
}
