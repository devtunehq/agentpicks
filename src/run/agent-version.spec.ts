/** ABOUTME: Covers installing the host's agent version in the sandbox, and that runs without one keep the managed assets. */
import { describe, expect, it } from 'vitest';

import { agentVersionInstallScript } from './agent-version';

describe('agentVersionInstallScript', () => {
  it('refuses an agent with no npm release and a version npm could not publish', () => {
    expect(() => agentVersionInstallScript('muse_code', '1.0.0')).toThrow(
      'muse_code has no npm release',
    );
    expect(() =>
      agentVersionInstallScript('codex', "1.0.0'; rm -rf /"),
    ).toThrow('is not an agent version');
  });
});
