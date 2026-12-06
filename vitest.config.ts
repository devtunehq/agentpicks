/** ABOUTME: Runs the open Agent Picks runner unit tests; vitest.integration.config.ts runs the rest. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // The CLI names npx or pnpm exec in its hints when one launched it (invocation.ts), and `pnpm exec`, `npx vitest`
    // and the pre-push hook all export npm_command=exec and the launcher's npm_config_user_agent. Clear both so specs
    // see a plain launch unless they set them.
    env: { npm_command: '', npm_config_user_agent: '' },
    include: ['src/**/*.spec.ts'],
    exclude: ['src/**/*.integration.spec.ts'],
  },
});
