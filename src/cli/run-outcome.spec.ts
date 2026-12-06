/**
 * ABOUTME: `hitRateLimit`, which decides whether a failed run's agent error shows a rate limit: an HTTP 429 status or
 * the words rate limit, never a 429 that is a count or a line number.
 */
import { describe, expect, it } from 'vitest';

import { hitRateLimit } from './run-outcome';

describe('hitRateLimit', () => {
  it('matches 429, rate limit and rate_limit in any case, and nothing else', () => {
    expect(hitRateLimit(['    HTTP 429'])).toBe(true);
    expect(hitRateLimit(['    {"status":429,"error":"busy"}'])).toBe(true);
    expect(hitRateLimit(['    429 Too Many Requests'])).toBe(true);
    expect(hitRateLimit(['    {"output_tokens":429}'])).toBe(false);
    expect(hitRateLimit(['    at main (index.js:429:13)'])).toBe(false);
    expect(hitRateLimit(['    RATE LIMIT reached'])).toBe(true);
    expect(hitRateLimit(['    {"type":"rate_limit_error"}'])).toBe(true);
    expect(hitRateLimit(['    exit 4290'])).toBe(false);
    expect(hitRateLimit(['    too many requests'])).toBe(false);
    expect(hitRateLimit([])).toBe(false);
  });
});
