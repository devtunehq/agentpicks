/** ABOUTME: Runs the open Agent Picks runner integration specs, which need a local Docker daemon. */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['src/**/*.integration.spec.ts'],
    // A run started with GIT_DIR or GIT_WORK_TREE set would send the specs' git commands to that
    // repository; this deletes git's location variables before each spec file.
    setupFiles: ['../../tooling/scripts/src/clear-git-location.mjs'],
    testTimeout: 60_000,
  },
});
