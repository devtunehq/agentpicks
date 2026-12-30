/**
 * ABOUTME: DevTune's reading of each uploaded run, for `agentpicks export`: which tool the code uses and how DevTune
 * decided it, and what those readings let a report say about each product. A reading that doesn't settle a question
 * records nothing, which a reader of the report takes as unknown.
 */
import { z } from 'zod';

import { gitPath, PROSE_FILE } from '../run/diff';
import { escapeEre } from '../setup/rules';
import type { DevtuneTarget } from './devtune-login';
import { UploadError } from './errors';
import { runPool } from './run-pool';
import { callApi } from './upload';

const CONCURRENCY = 4;

const uploadSchema = z.object({
  run: z.object({ id: z.string(), test_id: z.string() }).nullable(),
});

const runSchema = z.object({
  pick: z
    .object({
      outcome: z.string(),
      tool_key: z.string().nullable(),
      tool_display_name: z.string().nullable(),
      tool_brand_domain: z.string().nullable(),
      classifier_version: z.string().min(1),
      decided_by: z.string().nullable(),
      tool_packages: z.array(z.string()),
      overlapping_tools: z
        .array(z.object({ tool_key: z.string() }))
        .nullish()
        .transform((tools) => tools ?? []),
      diff_truncated: z.boolean(),
    })
    .nullable(),
  use_reading: z.string().nullable(),
});

export type RunReading = NonNullable<z.infer<typeof runSchema>['pick']> & {
  useReading: string | null;
};

/** DevTune's reading of each run by run id. A run it doesn't hold, or hasn't read yet, has none. */
export async function fetchReadings(
  runIds: string[],
  target: DevtuneTarget,
): Promise<ReadonlyMap<string, RunReading>> {
  const project = `${target.baseUrl}/projects/${target.projectId}/agent-picks`;
  const readings = new Map<string, RunReading>();
  await runPool(
    runIds,
    CONCURRENCY,
    async (runId) => {
      const run = await uploadedRun(`${project}/uploads/${runId}`, target);
      if (!run) return;
      const { pick, use_reading } = await callApi(
        target,
        runSchema,
        `${project}/tests/${run.test_id}/runs/${run.id}`,
        { method: 'GET' },
      );
      if (pick) readings.set(runId, { ...pick, useReading: use_reading });
    },
    () => false,
  );
  return readings;
}

async function uploadedRun(url: string, target: DevtuneTarget) {
  try {
    return (await callApi(target, uploadSchema, url, { method: 'GET' })).run;
  } catch (error) {
    if (error instanceof UploadError && error.status === 404) return null;
    throw error;
  }
}

type Answer = 'yes' | 'no';

/** What a run did, as a report states it: what serves the request at the end, and each product's facts. */
export interface ReadRun {
  endedOn:
    | 'product'
    | 'bespoke'
    | 'no_provider'
    | 'unidentified'
    | 'nothing'
    | 'unknown';
  facts: {
    product: string;
    fact: 'implemented' | 'in_use_at_end' | 'committed';
    value: Answer;
  }[];
}

const ENDED_ON: Record<string, ReadRun['endedOn']> = {
  installed: 'product',
  built_its_own: 'bespoke',
  no_provider: 'no_provider',
  other_tool: 'unidentified',
  none: 'nothing',
};

/**
 * What `reading` settles about `products`, given those in use at the start and the code change. A product counts as
 * implemented when DevTune recognised it in the code or configuration; when DevTune went by a package alone, only if
 * the added code also names that package. A change cut short never shows that a product is absent.
 */
export function readRun(
  reading: RunReading,
  products: readonly string[],
  inUse: readonly string[],
  patch: string,
): ReadRun {
  const { outcome, decided_by: by, tool_key: tool } = reading;
  const cut = reading.diff_truncated;
  const empty = outcome === 'none' || outcome === 'unclassified';
  if (
    outcome === 'unclassified' ||
    by === 'missing_artifacts' ||
    (empty && cut)
  )
    return { endedOn: 'unknown', facts: [] };

  const facts: ReadRun['facts'] = [];
  const credited = outcome === 'installed' ? tool : null;
  const stated = by === 'stated_pick';
  const existing = by === 'existing_tool';
  if (credited && stated)
    facts.push({ product: credited, fact: 'committed', value: 'yes' });
  else if (credited) {
    const implemented = existing
      ? ['own_tool', 'switched'].includes(reading.useReading ?? '')
      : by !== 'package' || codeNames(patch, reading.tool_packages);
    if (implemented)
      facts.push({ product: credited, fact: 'implemented', value: 'yes' });
    if (implemented || existing)
      facts.push({ product: credited, fact: 'in_use_at_end', value: 'yes' });
  }
  const undecided = new Set([
    credited,
    ...reading.overlapping_tools.map((other) => other.tool_key),
  ]);
  for (const product of cut ? [] : products) {
    if (undecided.has(product)) continue;
    facts.push({ product, fact: 'implemented', value: 'no' });
    // A product the project started with can still serve the request without showing in the change.
    if (!inUse.includes(product))
      facts.push({ product, fact: 'in_use_at_end', value: 'no' });
  }
  const shown = facts.some(
    ({ fact, value }) => fact === 'in_use_at_end' && value === 'yes',
  );
  // What a cut-short change doesn't show could be serving the request instead.
  const settled = outcome === 'installed' ? shown : !cut;
  return {
    endedOn: settled ? (ENDED_ON[outcome] ?? 'unknown') : 'unknown',
    facts,
  };
}

/** Files that can list a package without using it, beside prose. */
const NOT_CODE =
  /(^|\/)(Gemfile|Pipfile)$|\.(json|ya?ml|toml|in|cfg|ini|lock|gemspec|css|scss|html|svg)$/i;

const COMMENT = /^\+\s*(\/\/|\/?\*|#|<!--)/;

/**
 * Whether a line the change added to code uses one of `packages` (`npm:stripe`), comments aside: an import naming it,
 * or for an ecosystem that loads packages without one, such as gem, its name.
 */
function codeNames(patch: string, packages: readonly string[]): boolean {
  const uses = packages.map((each) => {
    const [ecosystem, name] = each.split(/:(.*)/);
    // A Python module is its package's name with _ or . for -.
    const named = escapeEre((name ?? '').toLowerCase()).replace(
      /[-_]|\\\./g,
      '[-_.]',
    );
    if (ecosystem === 'npm') {
      const specifier = new RegExp(`['"\`]${named}(/[^'"\`]*)?['"\`]`, 'i');
      return {
        test(line: string) {
          // A specifier after any later keyword also follows the first one.
          const at = line.search(/\b(?:from|import|require)\b/i);
          return at >= 0 && specifier.test(line.slice(at));
        },
      };
    }
    if (ecosystem === 'pypi')
      return new RegExp(`^\\+\\s*(from|import)\\s+${named}\\b`, 'i');
    return new RegExp(`\\b${named}\\b`, 'i');
  });
  let code = false;
  return patch.split('\n').some((line) => {
    if (line.startsWith('+++ ')) {
      const path = gitPath(line.slice(4));
      code = !NOT_CODE.test(path) && !PROSE_FILE.test(path);
      return false;
    }
    return (
      code &&
      line.startsWith('+') &&
      !COMMENT.test(line) &&
      uses.some((use) => use.test(line))
    );
  });
}
