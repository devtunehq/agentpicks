import { describe, expect, it } from 'vitest';

import { readRun, type RunReading } from './export-readings';

const reading: RunReading = {
  outcome: 'installed',
  tool_key: 'acme',
  tool_display_name: 'Acme',
  tool_brand_domain: 'acme.example',
  classifier_version: 'agent-picks-classifier/18',
  decided_by: 'package',
  tool_packages: ['npm:@acme/node'],
  overlapping_tools: [],
  diff_truncated: false,
  useReading: 'own_tool',
};

describe('readRun on a change that adds a minified bundle', () => {
  it('reads a long single-line file in linear time', () => {
    // A built bundle an agent committed: one ~860 KB line (the patch cap is 2 MiB) of require calls, none naming the product.
    const line = 'var a=require("lodash"),b=require("react");'.repeat(20000);
    const patch = [
      'diff --git a/dist/app.min.js b/dist/app.min.js',
      '--- /dev/null',
      '+++ b/dist/app.min.js',
      '@@ -0,0 +1 @@',
      `+${line}`,
    ].join('\n');

    const started = performance.now();
    const read = readRun(reading, ['acme'], [], patch);
    const ms = performance.now() - started;

    expect(read.facts).toEqual([]);
    expect(ms).toBeLessThan(1000);
  }, 120_000);

  it('finishes a single added line just under the 2 MiB patch cap in under a second', () => {
    const line = 'import("@acme/node-extra");'.repeat(77_666);
    const patch = `+++ b/dist/app.min.js\n@@ -0,0 +1 @@\n+${line}`;

    const started = performance.now();
    const read = readRun(reading, ['acme'], [], patch);
    const ms = performance.now() - started;

    expect(read.endedOn).toBe('unknown');
    expect(ms).toBeLessThan(1000);
  }, 120_000);
});

it.each([
  ["require('other'); require('@acme/node/sub');", 'product'],
  ['import(`@acme/node`)', 'product'],
  ["const name = '@acme/node'; require('other');", 'unknown'],
])('reads the package evidence in %s', (line, expected) => {
  const patch = `+++ b/app.js\n+${line}`;
  expect(readRun(reading, ['acme'], [], patch).endedOn).toBe(expected);
});

it.each([
  '"b/docs/caf\\303\\251.md"',
  '"b/docs/caf\\303\\251.markdown"',
  'b/docs/setup.adoc',
])('reads %s as prose, not code', (path) => {
  const patch = `+++ ${path}\n@@ -0,0 +1 @@\n+import acme from "@acme/node";`;
  expect(readRun(reading, ['acme'], [], patch).endedOn).toBe('unknown');
});
