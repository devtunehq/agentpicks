/** ABOUTME: Checks real pinned provider signatures independently of supplied-secret and structural rules. */
import { expect, it } from 'vitest';

import { redactTrace } from './trace-redaction';

it.each([
  ['github', 'ghp_' + 'a'.repeat(36)],
  ['anthropic', 'sk-ant-api03-' + 'a'.repeat(93) + 'AA'],
  ['openai', 'sk-' + 'a'.repeat(20) + 'T3BlbkFJ' + 'b'.repeat(20)],
  ['aws', 'AKIA' + 'A'.repeat(16)],
  ['stripe', 'sk_live_' + 'a'.repeat(24)],
  ['slack', 'xoxb-' + '123456789012-'.repeat(2) + 'abcdefghijklmnopqrstuvwx'],
])(
  'uses the pinned %s signature without a name or supplied secret',
  (_name, value) => {
    expect(redactTrace('before ' + value + ' after', {})).toBe(
      'before [redacted] after',
    );
  },
);

it('masks a web token inside a URL path', () => {
  const token = 'eyJhbGciOiJub25lIn0.eyJzdWIiOiJzeW50aGV0aWMifQ.c2lnbmF0dXJl';
  expect(redactTrace(`curl https://a.test/r/${token}/guide`, {})).toBe(
    'curl https://a.test/r/[redacted]/guide',
  );
});
