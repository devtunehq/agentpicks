/** ABOUTME: Runs the open Agent Picks runner unit tests; vitest.integration.config.ts runs the rest. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // The CLI names npx or pnpm exec in its hints when one launched it (invocation.ts), and `pnpm exec`, `npx vitest`
    // and the pre-push hook all export npm_command=exec and the launcher's npm_config_user_agent. Clear both so specs
    // see a plain launch unless they set them.
    env: { npm_command: '', npm_config_user_agent: '' },
    // A run started with GIT_DIR or GIT_WORK_TREE set would send the specs' git commands to that
    // repository; this deletes git's location variables before fresh-worker-state records the
    // starting environment for each spec file.
    isolate: false,
    sequence: { setupFiles: 'list' },
    setupFiles: [
      '../../tooling/scripts/src/clear-git-location.mjs',
      '../test-utils/src/fresh-worker-state.ts',
    ],
    globalSetup: ['../../tooling/scripts/src/vitest-temp-folder.mjs'],
    include: ['src/**/*.spec.ts'],
    exclude: ['src/**/*.integration.spec.ts'],
    // The Action specs start dozens of shell scripts; one takes 6 seconds on a busy machine.
    testTimeout: 15_000,
  },
});
