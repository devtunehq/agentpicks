/** ABOUTME: Runs the open Agent Picks runner unit tests; vitest.integration.config.ts runs the rest. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // The CLI prints `npx @devtune/agentpicks` when npm exec launched it, and `pnpm exec`, `npx vitest` and the
    // pre-push hook all export npm_command=exec. Clear it so specs see a plain launch unless they set it.
    env: { npm_command: '' },
    include: ['src/**/*.spec.ts'],
    exclude: ['src/**/*.integration.spec.ts'],
  },
});
