/**
 * ABOUTME: Drives `agentpicks init --from <template>` for every built-in template: the file holds the template's job
 * line, requests and every tool it measures (`tools.others`) beside `from:`, and it resolves and plans its runs (the
 * template they record, the early stop, the request asked) exactly as an older `from: <template>` file with nothing of
 * its own does. The early stop comes from the file's tools, so the same content without `from:` stops the same way.
 * `--category`, its deprecated alias, writes the same file and says to pass --from.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';

import { CATEGORY_REQUESTS } from '../catalogue/categories';
import { CATEGORY_TOOLS } from '../catalogue/category-tools.generated';
import { setupEnvironments } from '../catalogue/environments';
import { readSetupFile } from '../setup/files';
import { NEVER_PATTERN, resolveSetup } from '../setup/resolve';
import { templateContent } from '../setup/template';
import { setupPlan } from './args';
import { fakeHost } from './fake-host';
import { initFixture } from './init-test-fixture';
import { main } from './main';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-from-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const { context, setup, setupText } = initFixture(() => dir);

/** The setup file at agentpicks/<name>.yaml, resolved, with the plan a run of it makes. */
function planned(name: string) {
  const path = join(dir, 'agentpicks', `${name}.yaml`);
  const file = readSetupFile(path);
  expect(file.problems).toEqual([]);
  return {
    setup: file.setup!,
    plan: setupPlan(
      { ...file, setup: file.setup! },
      { out: './agentpicks-runs', upload: true },
      dir,
    ),
  };
}

describe('agentpicks init --from', () => {
  it.each(CATEGORY_REQUESTS.map((template) => [template.slug]))(
    'writes %s as its job line, requests and tools, and runs it as an older from: file of it',
    async (slug) => {
      const stack = setupEnvironments(slug)[0]!.slug;
      const { ctx, errors } = context(fakeHost(), null);
      expect(
        await main(
          [
            'init',
            '--from',
            slug,
            '--tool',
            'none',
            '--stack',
            stack,
            '--agent',
            'claude-code',
            '--name',
            'seeded',
            '--yes',
          ],
          ctx,
        ),
        errors.join('\n'),
      ).toBe(0);
      expect(setup('seeded')).toEqual({
        from: slug,
        ...templateContent(slug),
        tools: { others: CATEGORY_TOOLS[slug] },
        stacks: [stack],
        agents: ['claude-code'],
      });
      const seeded = planned('seeded');

      writeFileSync(
        join(dir, 'agentpicks', 'seeded.yaml'),
        `from: ${slug}\nstacks:\n  - ${stack}\nagents:\n  - claude-code\n`,
      );
      const older = planned('seeded');

      expect(seeded.setup.category?.slug).toBe(slug);
      expect(seeded.setup.customReason).toBeNull();
      expect(seeded.setup.earlyStop).toEqual(older.setup.earlyStop);
      expect(seeded.plan).toEqual(older.plan);

      // The early stop comes from the file's own tools, not from from:: one fewer and the template's stops nothing.
      const [dropped, ...kept] = CATEGORY_TOOLS[slug]!;
      const fewer = resolveSetup('fewer', {
        ...setup('seeded'),
        tools: { others: kept },
      });
      if (!('setup' in fewer)) throw new Error(JSON.stringify(fewer.problems));
      expect(fewer.setup.earlyStop.installPattern).toBe(NEVER_PATTERN);
      expect(fewer.setup.unrecognised).toEqual(kept);
      expect(fewer.setup.customReason).toBe(
        `it doesn't measure ${dropped}, which ${slug} does`,
      );
      // Its run records as custom, with the early stop built from its own tools.
      writeFileSync(
        join(dir, 'agentpicks', 'fewer.yaml'),
        stringify({ ...setup('seeded'), tools: { others: kept } }),
      );
      const [test] = planned('fewer').plan.tests;
      expect(test!.category.slug).not.toBe(slug);
      expect(test!.category.earlyStop).toEqual(fewer.setup.earlyStop);
    },
  );

  it('takes --category as a deprecated alias, writing the same file and naming --from', async () => {
    const flags = ['--tool', 'sentry', '--stack', 'nextjs', '--yes'];
    const alias = context(fakeHost(), null);
    expect(
      await main(
        ['init', '--category', 'error-tracking', ...flags, '--name', 'alias'],
        alias.ctx,
      ),
    ).toBe(0);
    expect(alias.errors).toEqual([
      '--category is deprecated: pass --from error-tracking, which writes the same setup file.',
    ]);
    const from = context(fakeHost(), null);
    expect(
      await main(
        ['init', '--from', 'error-tracking', ...flags, '--name', 'from'],
        from.ctx,
      ),
    ).toBe(0);
    expect(from.errors).toEqual([]);
    expect(setupText('alias')).toBe(setupText('from'));
  });

  it('refuses --category with --from', async () => {
    const { ctx, errors } = context(fakeHost(), null);
    expect(
      await main(
        ['init', '--category', 'ci', '--from', 'ci', '--stack', 'nextjs'],
        ctx,
      ),
    ).toBe(1);
    expect(errors.join('\n')).toContain(
      '--category is a deprecated name for --from. Pass --from alone.',
    );
  });
});
