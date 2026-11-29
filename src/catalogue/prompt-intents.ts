/**
 * ABOUTME: The request intents: the catalogue's four a category asks agents in, which environments leave out by name,
 * and the request intents a setup holds, those four and `use`, the add request with the customer's tool named.
 */

/** Every request intent a category asks, in the order tests list and show them. */
export const PROMPT_INTENTS = [
  'add',
  'recommend',
  'hosted',
  'improve',
] as const;

export type PromptIntent = (typeof PROMPT_INTENTS)[number];

/**
 * The request intents a setup holds: the catalogue's four and `use`, which only a setup of the customer's own holds,
 * never a public category, and which a run asks only with `--only use`.
 */
export const REQUEST_INTENTS = [...PROMPT_INTENTS, 'use'] as const;

export type RequestIntent = (typeof REQUEST_INTENTS)[number];
