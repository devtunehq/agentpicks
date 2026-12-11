/**
 * ABOUTME: `agentpicks catalogue [<common job>] [--json]`: the keys `agentpicks init`'s flags take.
 * With no template, every template and the stacks a job line can run in; with one, its tool keys
 * and the stacks it runs in, as `setupEnvironments` gives them to init. Plain aligned columns
 * (slug, then name), or one JSON object with --json.
 */

import { parseArgs } from 'node:util';

import {
  CATEGORY_REQUESTS,
  findCategoryRequests,
} from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { setupEnvironments } from '../catalogue/environments';
import { parseArgsError, UsageError } from './errors';
import type { HostIo } from './host';
import { agentpicksInvocation } from './invocation';
import { jsonText } from './terminal-text';

interface CatalogueContext {
  out: (line: string) => void;
  io: { env: Record<string, string | undefined> };
}

/** Runs `agentpicks catalogue`; an unknown category is a `UsageError` naming how to list them. */
export function catalogueCommand(
  argv: string[],
  ctx: CatalogueContext,
): number {
  const { json, slug } = parseCatalogueArgs(argv, ctx.io.env);
  const pairs = (items: { slug: string; name: string }[]) =>
    items.map(({ slug, name }) => ({ slug, name }));
  if (slug === null) {
    const categories = pairs(CATEGORY_REQUESTS);
    const stacks = pairs(setupEnvironments('job-'));
    if (json) ctx.out(jsonText({ categories, stacks }, ctx.io.env));
    else
      for (const line of [
        'Common jobs:',
        ...columns(categories),
        '',
        'Stacks a job line can run in:',
        ...columns(stacks),
      ])
        ctx.out(line);
    return 0;
  }
  const found = findCategoryRequests(slug);
  if (!found)
    throw new UsageError(
      `There is no common job ${slug}. List them with: ${agentpicksInvocation(ctx.io.env)} catalogue`,
    );
  const category = { slug: found.slug, name: found.name };
  const tools = CATEGORY_TOOLS[found.slug] ?? [];
  const stacks = pairs(setupEnvironments(found.slug));
  if (json) ctx.out(jsonText({ category, tools, stacks }, ctx.io.env));
  else
    for (const line of [
      ...columns([category]),
      '',
      'Tools:',
      ...tools.map((key) => `  ${key}`),
      '',
      'Stacks:',
      ...columns(stacks),
    ])
      ctx.out(line);
  return 0;
}

/** Each item as an indented row: its slug padded to the longest, then its name. */
function columns(items: { slug: string; name: string }[]): string[] {
  const width = Math.max(...items.map((item) => item.slug.length));
  return items.map((item) => `  ${item.slug.padEnd(width)}  ${item.name}`);
}

function parseCatalogueArgs(
  argv: string[],
  env: HostIo['env'],
): {
  json: boolean;
  slug: string | null;
} {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: { json: { type: 'boolean', default: false } },
    });
  } catch (error) {
    throw parseArgsError(error, 'catalogue', undefined, env);
  }
  if (parsed.positionals.length > 1)
    throw new UsageError(
      `Name one common job, or none to list them: ${agentpicksInvocation(env)} catalogue [<common job>] [--json]`,
    );
  return { json: parsed.values.json, slug: parsed.positionals[0] ?? null };
}
