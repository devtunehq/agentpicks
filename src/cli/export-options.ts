/**
 * ABOUTME: The options `agentpicks export` takes, and what the person exporting says with them that a bundle can't: who
 * publishes the report, which products a repository already used or was told to use, and which versions the runs met.
 */
import { parseArgs } from 'node:util';

import { parseArgsError, UsageError } from './errors';
import type { Product } from './export-products';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { DEFAULT_RUNS_DIR } from './results';
import type { BundleOnDisk } from './upload';

/** What a report can give a version of, as the specification names them. */
const VERSIONED = ['documentation', 'package', 'service', 'agent_tool'];

interface ExportArgs {
  job: string;
  dirs: string[];
  inUse: string | null;
  favours: string | null;
  tested: string[];
  repoUrl: string | null;
  publisher: string | null;
  domain: string | null;
  funding: string | null;
  conflicts: string | null;
}

export function parseExportArgs(argv: string[], ctx: CliContext): ExportArgs {
  const text = { type: 'string' } as const;
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        'in-use': text,
        favours: text,
        tested: { type: 'string', multiple: true },
        'repo-url': text,
        publisher: text,
        domain: text,
        funding: text,
        conflicts: text,
      },
    });
  } catch (error) {
    throw parseArgsError(
      error,
      'export',
      'a job, bundle directories, --in-use, --favours, --tested, --repo-url, --publisher, --domain, --funding and --conflicts',
      ctx.io.env,
    );
  }
  const { values, positionals } = parsed;
  const [job, ...dirs] = positionals;
  if (!job)
    throw new UsageError(
      `Name the job to export: ${agentpicksInvocation(ctx.io.env)} export <job>.`,
    );
  const given = (name: Exclude<keyof typeof values, 'tested'>) =>
    values[name]?.trim() || null;
  return {
    job,
    dirs: dirs.length > 0 ? dirs : [DEFAULT_RUNS_DIR],
    inUse: given('in-use'),
    favours: given('favours'),
    tested: values.tested ?? [],
    repoUrl: given('repo-url'),
    publisher: given('publisher'),
    domain: given('domain'),
    funding: given('funding'),
    conflicts: given('conflicts'),
  };
}

export function reportPublisher(args: ExportArgs, own: Product | null) {
  const name = args.publisher ?? own?.name;
  const domain =
    args.domain ??
    (own && !own.id.startsWith('pkg:') ? own.id.split('/')[0] : null);
  if (!name || !domain)
    throw new UsageError(
      'A report names who publishes it. Pass --publisher <name> and --domain <domain>.',
    );
  return {
    name,
    domain,
    funding: args.funding ?? 'Not stated.',
    conflicts:
      args.conflicts ??
      // Only your own tool's name and domain, both as the job file gives them, say the publisher makes it.
      (own && !args.publisher && !args.domain
        ? `Makes ${own.name}, one of the products tested.`
        : 'Not stated.'),
  };
}

/** The products a repository run's project already used, which only the person exporting can say. */
export function repositoryInUse(
  given: string | null,
  bundles: BundleOnDisk[],
  products: Product[],
  ctx: CliContext,
): string[] {
  if (!bundles.some(({ manifest }) => manifest.repository)) return [];
  if (given === null)
    throw new UsageError(
      `Say which of these products the repository already used at the commit tested: pass --in-use none, or --in-use with their keys (${products.map(({ key }) => key).join(', ')}). ${agentpicksInvocation(ctx.io.env)} can't tell from a run.`,
    );
  return productKeys('--in-use', given, products);
}

/**
 * The products the agent was told to use or given help with, beyond the job's keys. No starting project's instruction
 * files tell it to use one. A repository's own might, which only the person exporting can say, so without an answer it
 * is null.
 */
export function favouredProducts(
  given: string | null,
  bundles: BundleOnDisk[],
  products: Product[],
): string[] | null {
  if (given !== null) return productKeys('--favours', given, products);
  return bundles.some(({ manifest }) => manifest.repository) ? null : [];
}

function productKeys(
  flag: string,
  given: string,
  products: Product[],
): string[] {
  if (given === 'none') return [];
  const keys = products.map(({ key }) => key);
  const named = given.split(',').map((key) => key.trim());
  const unknown = named.find((key) => !keys.includes(key));
  if (unknown !== undefined)
    throw new UsageError(
      `${flag} takes none or product keys of the job (${keys.join(', ')}), not ${unknown}.`,
    );
  return byId(named);
}

/** The versions of your own tool the runs met, from `--tested <what>=<version>`: a bundle doesn't record them. */
export function testedVersions(given: string[], own: Product | null) {
  const versions = given.map((entry) => {
    const [of = '', ...rest] = entry.split('=');
    const version = rest.join('=').trim();
    if (!VERSIONED.includes(of.trim()) || !version)
      throw new UsageError(
        `Write --tested as <what>=<version>, where <what> is ${VERSIONED.join(', ')}. For example: --tested documentation=2026-12-15.`,
      );
    return { of: of.trim(), version };
  });
  if (versions.length > 0 && !own)
    throw new UsageError(
      '--tested gives a version of your own tool, and the job file has none under tools.own.',
    );
  if (byId(versions.map(({ of }) => of)).length < versions.length)
    throw new UsageError('Give --tested once for each thing it versions.');
  return versions.map((entry) => ({ product: own!.key, ...entry }));
}

/** Distinct ids, in order. */
export const byId = (ids: readonly string[]) => [...new Set(ids)].sort();
