/**
 * ABOUTME: A built-in template's content as a setup file holds it: its job line (the template's name), one request
 * per intent it asks, and the tools it measures. `init --from` writes it into a new file beside `from:`, the template
 * the setup started from, which is lineage only: a run reads the file's own content. A `from:` file that leaves parts
 * of it out (as older `init` wrote, and `pull` still writes a copy's job line and requests) has them filled from the
 * template for one deprecated release: `resolve` fills them before a run, and `push` fills them and writes what it
 * filled into the file.
 */
import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { PROMPT_INTENTS, type PromptIntent } from '../catalogue/prompt-intents';
import type { SetupFile, SetupToolRef } from './schema';

/** The template `slug`'s job line and requests, as `init --from` writes them; null for a slug no template has. */
export function templateContent(
  slug: string,
): { job: string; requests: Partial<Record<PromptIntent, string>> } | null {
  const template = findCategoryRequests(slug);
  if (!template) return null;
  return {
    job: template.name,
    requests: Object.fromEntries(
      template.prompts.map((prompt) => [prompt.intent, prompt.text]),
    ),
  };
}

const refKey = (ref: SetupToolRef) => (typeof ref === 'string' ? ref : ref.key);

/**
 * The template's tools a file measures besides its own tool and competitors (`tools.others`), in the template's
 * order: every tool of the template that `tools` doesn't already list.
 */
export function templateOthers(
  slug: string,
  tools: SetupFile['tools'],
): string[] {
  const listed = [
    ...(tools?.own !== undefined ? [tools.own] : []),
    ...(tools?.competitors ?? []),
  ].map(refKey);
  return (CATEGORY_TOOLS[slug] ?? []).filter((key) => !listed.includes(key));
}

/**
 * `file` with the parts its `from:` template has and it leaves out filled in: the job line (the template's name), each
 * request of an intent the template asks, and `tools.others`, the template's tools it doesn't list. A request the file
 * leaves out with null stays left out. `filled` names each part filled, as the file names it; empty for a file without
 * `from` or one that holds every part.
 */
export function fillFromTemplate(file: SetupFile): {
  file: SetupFile;
  filled: string[];
} {
  const template = file.from ? templateContent(file.from) : null;
  if (!template) return { file, filled: [] };
  const filled: string[] = [];
  const job = file.job ?? template.job;
  if (file.job === undefined) filled.push('job');
  const requests: NonNullable<SetupFile['requests']> = { ...file.requests };
  for (const intent of PROMPT_INTENTS) {
    const text = template.requests[intent];
    if (text === undefined || requests[intent] !== undefined) continue;
    requests[intent] = text;
    filled.push(`requests.${intent}`);
  }
  const others =
    file.tools?.others === undefined
      ? templateOthers(file.from!, file.tools)
      : [];
  if (others.length) filled.push('tools.others');
  if (filled.length === 0) return { file, filled };
  return {
    file: {
      ...file,
      job,
      requests,
      ...(others.length ? { tools: { ...file.tools, others } } : {}),
    },
    filled,
  };
}
