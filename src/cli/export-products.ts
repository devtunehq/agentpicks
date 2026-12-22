/**
 * ABOUTME: The products an exported report names and how each is identified, so two reports that mean the same product
 * agree: by its vendor's domain, or by its package where it has none.
 */
import { CATALOGUE_TOOL_IDENTITIES } from '../catalogue/category-tools.generated';
import type { SetupToolRef } from '../setup/schema';
import { UsageError } from './errors';
import type { RunReading } from './export-readings';

export interface Product {
  key: string;
  id: string;
  name: string;
  packages?: string[];
}

/**
 * The products the job compares, yours first, each identified by its vendor's domain. A vendor with several tools has
 * a path for each, and a tool with no known domain goes by its package. `left` names the tools of the common job that
 * have neither; one the file itself lists is refused instead.
 */
export function testProducts(tools: {
  own?: SetupToolRef;
  competitors?: SetupToolRef[];
  others?: SetupToolRef[];
}): { products: Product[]; left: string[] } {
  const listed = [
    ...(tools.own === undefined ? [] : [tools.own]),
    ...(tools.competitors ?? []),
  ];
  const refs = [...listed, ...(tools.others ?? [])];
  const named = refs.map((ref) => ({
    key: typeof ref === 'string' ? ref : ref.key,
    domain: refDomain(ref),
  }));
  const products: Product[] = [];
  const left: string[] = [];
  refs.forEach((ref, i) => {
    const { key, domain } = named[i]!;
    const name =
      typeof ref === 'string'
        ? (CATALOGUE_TOOL_IDENTITIES[ref]?.displayName ?? ref)
        : ref.name;
    const packages =
      typeof ref === 'string'
        ? []
        : Object.entries(ref.signals.packages ?? {}).flatMap(
            ([ecosystem, names]) =>
              names.flatMap((name) => packageUrl(ecosystem, name) ?? []),
          );
    const id = vendorId(key, domain, named) ?? packages[0];
    if (id)
      products.push({
        key,
        id,
        name,
        ...(packages.length ? { packages } : {}),
      });
    else if (i < listed.length)
      throw new UsageError(
        `${name} has no domain, so a report can't identify it. Write ${key} in the job file with its key, name, domain and signals.`,
      );
    else left.push(name);
  });
  if (products.length === 0)
    throw new UsageError(
      'The job file lists no tools, so there is nothing to report on. Add tools.own.',
    );
  return { products, left };
}

function refDomain(ref: SetupToolRef): string | null {
  return (
    (typeof ref === 'string'
      ? CATALOGUE_TOOL_IDENTITIES[ref]?.brandDomains[0]
      : ref.domain) ?? null
  );
}

/**
 * A product's id from its vendor's domain, with its key as a path when the catalogue or the report has another of that
 * vendor's products. The job's tools and the ones DevTune found both use it, so one product has one id.
 */
function vendorId(
  key: string,
  domain: string | null,
  named: { key: string; domain: string | null }[],
): string | null {
  if (!domain) return null;
  const catalogued = Object.entries(CATALOGUE_TOOL_IDENTITIES).map(
    ([other, { brandDomains }]) => ({ key: other, domain: brandDomains[0] }),
  );
  return [...named, ...catalogued].some(
    (other) => other.key !== key && other.domain === domain,
  )
    ? `${domain}/${key}`
    : domain;
}

/** A package's URL without a version (`pkg:npm/%40acme/node`); null for a prefix, which names no one package. */
function packageUrl(ecosystem: string, name: string): string | null {
  if (/[*/]$/.test(name)) return null;
  const canonical =
    ecosystem === 'pypi' ? name.toLowerCase().replace(/[-_.]+/g, '-') : name;
  return `pkg:${ecosystem}/${canonical.replace(/^@/, '%40')}`;
}

/** Products DevTune saw a run use that the job doesn't list. */
export function pickedOutside(
  readings: ReadonlyMap<string, RunReading>,
  products: Product[],
): Product[] {
  const found = new Map<string, Product>();
  const named = [
    ...products.map(({ key, id }) => ({ key, domain: id.split('/')[0]! })),
    ...[...readings.values()].flatMap(({ tool_key, tool_brand_domain }) =>
      tool_key ? [{ key: tool_key, domain: tool_brand_domain }] : [],
    ),
  ];
  for (const reading of readings.values()) {
    const key = reading.tool_key;
    if (!key || products.some((product) => product.key === key)) continue;
    const [ecosystem, name] = (reading.tool_packages[0] ?? '').split(/:(.*)/);
    const packaged = ecosystem && name ? packageUrl(ecosystem, name) : null;
    const id = vendorId(key, reading.tool_brand_domain, named) ?? packaged;
    if (id) found.set(key, { key, id, name: reading.tool_display_name ?? key });
  }
  return [...found.values()].sort((a, b) => a.key.localeCompare(b.key));
}
