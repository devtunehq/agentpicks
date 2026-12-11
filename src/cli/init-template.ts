/**
 * ABOUTME: `agentpicks init`'s common job questions: the job a common job answer writes (the template's job line and
 * requests beside `from:`), your tool among the template's tools, and its competitors. Each reads its flag as the
 * typed answer is read (`init-wizard.ts`).
 */
import { findCategoryRequests } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { SETUP_MAX_COMPETITORS } from '../setup/rules';
import type { SetupFile } from '../setup/schema';
import { templateContent, templateOthers } from '../setup/template';
import {
  ask,
  pickKey,
  showNumbered,
  withRanges,
  type Answer,
  type Question,
  type Wizard,
} from './init-wizard';

/**
 * A template setup: the template's job line and requests, then its own tool and competitors, each a key of the
 * template's, and every other tool of the template it measures (`tools.others`), as `from:` names the template it
 * started from.
 */
export async function askCategoryTools(
  wizard: Wizard,
  category: string,
): Promise<SetupFile> {
  const { tool, competitors: rivals } = wizard.flags;
  // The tools list serves both questions, so it shows while either is asked.
  showNumbered(
    wizard,
    tool !== undefined && rivals !== undefined ? tool : undefined,
    `${findCategoryRequests(category)?.name ?? category} tools DevTune tests:`,
    CATEGORY_TOOLS[category] ?? [],
  );
  const own = await ask(wizard, toolQuestion(wizard, category));
  const competitors = await ask(
    wizard,
    competitorsQuestion(wizard, category, own),
  );
  const picked = {
    ...(own ? { own } : {}),
    ...(competitors ? { competitors } : {}),
  };
  const others = templateOthers(category, picked);
  const tools = { ...picked, ...(others.length ? { others } : {}) };
  return {
    from: category,
    ...templateContent(category),
    ...(Object.keys(tools).length ? { tools } : {}),
  };
}

/** Your tool: a key of the category's tools, or none. */
export function toolQuestion(
  wizard: Wizard,
  category: string,
): Question<string | null> {
  const keys = CATEGORY_TOOLS[category] ?? [];
  return {
    label: 'Your tool: its number, or none',
    fallback: toolDefault(wizard, category),
    flag: '--tool',
    given: wizard.flags.tool,
    keys: `${wizard.invocation} catalogue ${category}`,
    choices: {
      title: 'Your tool',
      items: ['none', ...keys].map((key) => ({ label: key, answer: key })),
      chosen: [toolDefault(wizard, category)],
    },
    read: (answer, flag) => {
      if (answer === 'none') return { value: null };
      const key = pickKey(answer, keys);
      return key
        ? { value: key }
        : {
            problem: `${answer} isn't on the list. Give ${flag ? 'a tool key' : `a number from 1 to ${keys.length}`}, or none.`,
          };
    },
  };
}

/** Competitors: keys of the category's tools other than `own`, or null for all. */
export function competitorsQuestion(
  wizard: Wizard,
  category: string,
  own: string | null,
): Question<string[] | null> {
  const keys = CATEGORY_TOOLS[category] ?? [];
  return {
    label: 'Competitors',
    intro:
      'Give tool numbers or ranges separated by commas (2, 5-8), or enter all.',
    fallback: 'all',
    flag: '--competitors',
    given: wizard.flags.competitors,
    keys: `${wizard.invocation} catalogue ${category}`,
    choices: {
      title: 'Competitors',
      items: ['all', ...keys.filter((key) => key !== own)].map((key) => ({
        label: key,
        answer: key,
      })),
      multiple: true,
      alone: ['all'],
      chosen: ['all'],
    },
    read: (answer, flag): Answer<string[] | null> => {
      if (answer === 'all') return { value: null };
      const give = `Give ${flag ? 'tool keys' : `numbers from 1 to ${keys.length}`}, or all.`;
      const chosen: string[] = [];
      const given = withRanges(answer, keys.length);
      if (given.length === 0) return { problem: give };
      for (const entry of given) {
        const key = pickKey(entry, keys);
        if (!key) return { problem: `${entry} isn't on the list. ${give}` };
        if (key === own)
          return {
            problem:
              wizard.yes && wizard.flags.tool === undefined
                ? `${own} is your tool, as this repository names it. Pass --tool none, or leave ${own} out.`
                : `${own} is your tool. List only competitors.`,
          };
        if (!chosen.includes(key)) chosen.push(key);
      }
      return chosen.length > SETUP_MAX_COMPETITORS
        ? {
            problem: `List at most ${SETUP_MAX_COMPETITORS} competitors, or all.`,
          }
        : { value: chosen };
    },
  };
}

/** The tool question's default: the tool this repository names, when it's one of the category's. */
function toolDefault(wizard: Wizard, category: string): string {
  const detected = wizard.detected.tool?.key;
  return detected && (CATEGORY_TOOLS[category] ?? []).includes(detected)
    ? detected
    : 'none';
}
