/**
 * ABOUTME: Turns the chosen agent and model into what a run launches: the model id the job
 * carries, the provider an OpenCode or Pi run calls, and the model argument run-agent.sh takes.
 * OpenCode and Pi need a provider and a named model; Claude Code, Codex, the Antigravity CLI and
 * Muse Code take the model as given, `default` included.
 */
import { OPENCODE_MODELS } from '../run/opencode-models';
import type { HostAgent } from './discover';
import { AgentModelError } from './errors';

export interface AgentPlan {
  agent: HostAgent;
  /** The model the job records: the agent's id for it, or `default`. */
  model: string;
  /** The API an OpenCode or Pi run calls, which decides the key it needs. */
  provider: 'anthropic' | 'openai' | null;
  /** The model as run-agent.sh passes it to the agent's CLI. */
  modelArg: string;
}

const PROVIDERS = ['anthropic', 'openai'] as const;

/** A model OpenCode and Pi runs can call, from the pinned OpenCode catalogue the sandbox runs with. */
export const MODEL_EXAMPLE =
  OPENCODE_MODELS.anthropic.models['claude-sonnet-5-5'].canonical_model_id;

export function planAgent(agent: HostAgent): AgentPlan {
  if (
    agent.kind === 'claude_code' ||
    agent.kind === 'codex' ||
    agent.kind === 'antigravity' ||
    agent.kind === 'muse_code'
  )
    return { agent, model: agent.model, provider: null, modelArg: agent.model };
  const [provider, model] = splitModel(agent);
  return {
    agent,
    model,
    provider,
    modelArg: agent.kind === 'opencode' ? `${provider}/${model}` : model,
  };
}

function splitModel(agent: HostAgent): ['anthropic' | 'openai', string] {
  const slash = agent.model.indexOf('/');
  const provider = slash > 0 ? agent.model.slice(0, slash) : '';
  const model = agent.model.slice(slash + 1);
  if (agent.model === 'default')
    throw new AgentModelError(
      `${agent.name} needs a provider and model, and none is set. Choose one with --model, such as --model ${MODEL_EXAMPLE}.`,
    );
  if (slash <= 0 || !model)
    throw new AgentModelError(
      `${agent.name} takes its model as <provider>/<model>, and ${agent.model} (from ${agent.modelSource}) isn't in that form. Choose one with --model, such as --model ${MODEL_EXAMPLE}.`,
    );
  if (!(PROVIDERS as readonly string[]).includes(provider))
    throw new AgentModelError(
      `${agent.name} runs here call Anthropic or OpenAI directly, not ${provider}. Choose a model with --model anthropic/<model> or openai/<model>.`,
    );
  return [provider as 'anthropic' | 'openai', model];
}
