/**
 * ABOUTME: Interactive `agentpicks init` run through npx, with typed answers, on terminals 80 and 60 columns wide:
 * every helper and closing line fits the narrower of the terminal and 80 columns, and each command it prints stays
 * whole on one line, the closing command that writes the setup again on a line of its own.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import { fakeHost } from './fake-host';
import { ANTHROPIC_KEY, initFixture } from './init-test-fixture';
import { main } from './main';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-init-width-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const { nextApp, context } = initFixture(() => dir);

const AGAIN = 'To write the same setup file in another repository:';

it.each([80, 60, 120])(
  'keeps init within %i columns, or 80, with each command whole',
  async (columns) => {
    nextApp();
    const io = fakeHost({
      commands: {
        claude: '2.1.322 (Claude Code)',
        codex: 'codex-cli 0.98.0',
      },
      env: { ANTHROPIC_API_KEY: ANTHROPIC_KEY, npm_command: 'exec' },
    });
    const { ctx, lines, errors } = context(io, [
      '2',
      'stripe',
      'paddle, lemon-squeezy',
      'nextjs',
      'codex',
      '',
      `node -e "require('stripe')"`,
      '',
      '',
      'checkout',
    ]);
    ctx.columns = columns;
    expect(await main(['init'], ctx), errors.join('\n')).toBe(0);
    const command = lines[lines.indexOf(AGAIN) + 1]!;
    expect(command).toMatch(
      /^npx @devtune\/agentpicks init --from payments .* --yes$/,
    );
    // The file's own lines are the file as written, which init shows as it is but for tools.others' count.
    const file = lines.slice(
      lines.indexOf('Wrote agentpicks/checkout.yaml:'),
      lines.indexOf(AGAIN),
    );
    const prose = lines.filter(
      (line) => line !== command && !file.includes(line),
    );
    const width = Math.min(columns, 80);
    expect(prose.filter((line) => line.length > width)).toEqual([]);
    expect(lines).toContain('Next: npx @devtune/agentpicks run checkout');
    expect(lines.at(-1)).toContain('npx @devtune/agentpicks login.');
  },
);
