/**
 * ABOUTME: Checks that a Vitest run started with git's location variables set (pointing at a
 * scratch repository in the temp dir) reaches its specs with them deleted, through
 * tooling/scripts/src/clear-git-location.mjs in vitest.config.ts. The spec starts the package's
 * runner on itself; the inner run records what a spec sees.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { expect, it } from 'vitest';

const PROBE_OUT = 'AGENTPICKS_GIT_LOCATION_PROBE_OUT';
const LOCATION_VARIABLES = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_CONFIG',
];
const packageDir = join(import.meta.dirname, '..');

// This process's environment without any GIT_ variable, so the scratch repository is created at
// the path given whatever this process inherited.
const withoutGit = () =>
  Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_')),
  );

const out = process.env[PROBE_OUT];
if (out) {
  it('records the environment the spec starts with', () => {
    writeFileSync(
      out,
      JSON.stringify(
        Object.fromEntries(
          LOCATION_VARIABLES.map((name) => [name, process.env[name] ?? null]),
        ),
      ),
    );
  });
} else {
  it(
    'deletes git location variables a run starts with before its specs run',
    { timeout: 60_000 },
    () => {
      const scratch = mkdtempSync(join(tmpdir(), 'agentpicks-git-location-'));
      try {
        const repo = join(scratch, 'repo');
        const init = spawnSync('git', ['init', '-q', repo], {
          env: withoutGit(),
          encoding: 'utf8',
        });
        expect(init.status, init.stderr).toBe(0);
        const scratchGitDir = join(repo, '.git');
        const record = join(scratch, 'seen.json');

        const run = spawnSync(
          join(packageDir, 'node_modules/.bin/vitest'),
          ['run', relative(packageDir, import.meta.filename)],
          {
            cwd: packageDir,
            encoding: 'utf8',
            env: {
              ...withoutGit(),
              GIT_DIR: scratchGitDir,
              GIT_WORK_TREE: repo,
              GIT_INDEX_FILE: join(scratchGitDir, 'index'),
              GIT_COMMON_DIR: scratchGitDir,
              GIT_CONFIG: join(scratchGitDir, 'config'),
              [PROBE_OUT]: record,
            },
          },
        );
        expect(run.status, run.stdout + run.stderr).toBe(0);
        expect(existsSync(record), 'the inner run reached no spec').toBe(true);
        const seen = JSON.parse(readFileSync(record, 'utf8'));
        expect(seen).toEqual(
          Object.fromEntries(LOCATION_VARIABLES.map((name) => [name, null])),
        );
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  );
}
