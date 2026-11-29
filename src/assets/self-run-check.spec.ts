/**
 * ABOUTME: A self-run's success check beyond the shared runner: the sandbox time both phases need under each part's
 * own limit, and one phase run to its end in the sandbox with those limits, read back, or null when the sandbox fails.
 */
import { describe, expect, it } from 'vitest';

import {
  SUCCESS_CHECK_LIMIT_SEC,
  SUCCESS_CHECK_VERSION,
} from '../catalogue/success-checks';
import { successCheckDefinition } from '../run/success-check';
import type { Sandbox } from '../sandbox/provider';
import { checkSandboxMinutes, runCheckPhase } from './self-run-check';
import { CHECK_OVERHEAD_SEC } from './success-check';

const COMMAND = 'node -e "require(\'@sentry/node\')"';
const both = successCheckDefinition('express', {
  default: true,
  command: COMMAND,
  timeout: 120,
});
const defaultOnly = successCheckDefinition('express', {
  default: true,
  command: null,
  timeout: null,
});
if (!both || !defaultOnly) throw new Error('express has a default check');

/** A sandbox whose check.sh writes `result` once it runs, or throws on exec when `result` is an Error. */
function box(result: object | Error) {
  const written: Record<string, string> = {};
  const execs: { command: string; timeoutSec?: number }[] = [];
  const sandbox: Sandbox = {
    id: 'sbx',
    async writeFile(path, content) {
      written[path] = content;
    },
    async readFile(path) {
      return written[path] ?? null;
    },
    async exec(command, options) {
      if (result instanceof Error) throw result;
      execs.push({ command, timeoutSec: options?.timeoutSec });
      if (command.startsWith('bash /opt/agent-picks/check/check.sh '))
        written['/opt/agent-picks/check/baseline/result.json'] =
          JSON.stringify(result);
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    async spawn() {
      throw new Error('a self-run waits for its phase');
    },
    async destroy() {},
  };
  return { sandbox, written, execs };
}

describe('checkSandboxMinutes', () => {
  it("outlives both phases at the provider's kill deadline, each part under its own limit", () => {
    expect(checkSandboxMinutes(both)).toBe(
      Math.ceil(
        (2 * (SUCCESS_CHECK_LIMIT_SEC + 120 + CHECK_OVERHEAD_SEC)) / 60,
      ),
    );
    expect(checkSandboxMinutes(defaultOnly)).toBe(
      Math.ceil((2 * (SUCCESS_CHECK_LIMIT_SEC + CHECK_OVERHEAD_SEC)) / 60),
    );
  });
});

describe('runCheckPhase', () => {
  it('runs the phase to its end with each part under its own limit, then reads it back', async () => {
    const b = box({
      status: 'passed',
      exitCode: 0,
      durationMs: 900,
      custom: { status: 'failed', exitCode: 1, durationMs: 40, outputStart: 0 },
    });
    const read = await runCheckPhase(b.sandbox, both, 'baseline');
    expect(
      JSON.parse(b.written['/opt/agent-picks/check/baseline/check.json']!),
    ).toMatchObject({
      version: SUCCESS_CHECK_VERSION,
      limitSec: SUCCESS_CHECK_LIMIT_SEC,
      custom: { command: COMMAND, limitSec: 120 },
    });
    expect(b.execs[0]).toEqual({
      command: 'bash /opt/agent-picks/check/check.sh baseline',
      timeoutSec: SUCCESS_CHECK_LIMIT_SEC + 120 + CHECK_OVERHEAD_SEC,
    });
    expect(read?.result).toMatchObject({
      status: 'passed',
      custom: { status: 'failed', exitCode: 1 },
    });
  });

  it('reads null when the sandbox fails', async () => {
    expect(
      await runCheckPhase(box(new Error('gone')).sandbox, both, 'baseline'),
    ).toBeNull();
  });
});
