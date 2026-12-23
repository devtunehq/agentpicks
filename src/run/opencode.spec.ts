/** ABOUTME: Checks the configuration handed to headless OpenCode runs. */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import { tempDirFixture } from '../cli/test-utils/cli-harness';
import { opencodeProviderEnv, opencodeRunScript } from './opencode';

const tmp = tempDirFixture('opencode-launch-');

function launch(version: string, env: Record<string, string> = {}) {
  // Capture the exported environment at the session boundary.
  const script = opencodeRunScript(
    `set -u
setsid() {
  if printenv OPENCODE_CONFIG >/dev/null; then cat "$OPENCODE_CONFIG"; else echo '{}'; fi
  printenv OPENCODE_CONFIG_CONTENT
}
if false; then :
else
  printenv OPENAI_API_KEY
fi`,
    version,
  );
  execFileSync('bash', ['-c', script], {
    env: {
      AGENT: 'opencode',
      S: tmp.dir(),
      APP: tmp.dir(),
      OUT: tmp.dir(),
      TIMEOUT: '10',
      MODEL: 'openai/gpt-6-luna',
      PROMPT: 'Test',
      ...env,
    },
  });
  const [file, content] = readFileSync(tmp.path('transcript.jsonl'), 'utf8')
    .trim()
    .split('\n');
  return { defaults: JSON.parse(file!), content };
}

it('sets the search default for 2.x self-runs only', () => {
  expect(launch('2.4.5')).toEqual({
    defaults: { websearch: { provider: 'random' } },
  });
  expect(launch('1.18.0')).toEqual({ defaults: {} });
});

it('preserves the hosted provider and MCP settings across versions', () => {
  const env = opencodeProviderEnv('openai', 'gpt-6-luna');
  const content = JSON.stringify({
    ...JSON.parse(env.OPENCODE_CONFIG_CONTENT!),
    mcp: { servers: {} },
  });
  const hosted = { OPENCODE_CONFIG_CONTENT: content };
  expect(JSON.parse(content)).not.toHaveProperty('websearch');
  expect(launch('2.4.5', hosted)).toEqual({
    defaults: { websearch: { provider: 'random' } },
    content,
  });
  expect(launch('1.18.0', hosted)).toEqual({ defaults: {}, content });
});
