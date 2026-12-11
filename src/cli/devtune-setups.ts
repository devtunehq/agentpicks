/**
 * ABOUTME: The project's DevTune setups over API v2, for list, pull, push and run by name: read them
 * with their snapshot digests and the catalogue ids a save names (GET agent-picks/setup), and save any
 * setup, a job or one on a template (PUT agent-picks/setup), with the digest the file last
 * saw, which DevTune refuses as setup_changed when the setup changed since, and answers with the
 * digest of the setup the save committed. No save goes to the deprecated job route. A setup's
 * `check` is read when DevTune sends it.
 */
import { z } from 'zod';

import { FINISH_LINE_METHODS } from '../run/test-keys';
import type { DevtuneTarget } from './devtune-login';
import { callApi } from './upload';

const idSlug = z.object({ id: z.string(), slug: z.string() });

/** A setup's success check as the setup and job routes take and return it. */
export const devtuneCheckSchema = z.object({
  default: z.boolean(),
  command: z.string().nullable(),
  timeout: z.number().int().nullable(),
  /** The files the command uses; absent when it lists none, or from a DevTune from before checks listed files. */
  files: z.array(z.string()).optional(),
  /** The test keys its use runs get, by name; absent from a DevTune from before test keys. */
  keys: z.array(z.string()).optional(),
  /** Its finish line, null for none; absent from a DevTune from before finish lines. */
  finish_line: z
    .object({
      label: z.string(),
      host: z.string(),
      method: z.enum(FINISH_LINE_METHODS).nullable(),
      path_prefix: z.string().nullable(),
      status: z.union([z.literal('2xx'), z.int()]),
      counts: z.enum(['run', 'check']),
    })
    .nullable()
    .optional(),
});

export type DevtuneCheck = z.infer<typeof devtuneCheckSchema>;

const devtuneSetupSchema = z.object({
  id: z.string(),
  category_id: z.string().optional(),
  category_slug: z.string(),
  name: z.string(),
  kind: z.enum(['job', 'copy', 'category']),
  source_category_slug: z.string().nullable(),
  source_category_id: z.string().nullable().optional(),
  snapshot_digest: z.string(),
  requests: z.record(z.string(), z.string().nullable()),
  tools: z.array(
    z.object({
      tool_key: z.string(),
      display_name: z.string(),
      brand_domain: z.string().nullable(),
      signals: z.record(z.string(), z.unknown()).nullable(),
    }),
  ),
  own_tool_key: z.string().nullable(),
  competitor_tool_keys: z.array(z.string()),
  environments: z.array(idSlug),
  agent_models: z.array(z.object({ agent: z.string(), model: z.string() })),
  building_blocks: z.record(z.string(), z.unknown()).nullable(),
  /** The setup's success check; absent from a DevTune that doesn't hold checks yet. */
  check: devtuneCheckSchema.nullable().optional(),
});

const setupListSchema = z.object({
  setups: z.array(devtuneSetupSchema),
  catalogue: z.object({
    categories: z.array(idSlug),
    environments: z.array(idSlug),
    agents: z.array(
      z.object({
        agent: z.string(),
        models: z.array(z.string()),
        included_in_plan: z.boolean(),
      }),
    ),
  }),
});

/** One of the project's DevTune setups, as GET agent-picks/setup returns it. */
export type DevtuneSetup = z.infer<typeof devtuneSetupSchema>;
export type DevtuneSetupList = z.infer<typeof setupListSchema>;

const savedSchema = z.object({
  setup: z.object({ id: z.string(), category_slug: z.string() }).nullable(),
  snapshot_digest: z.string(),
});

const setupUrl = (target: DevtuneTarget) =>
  `${target.baseUrl}/projects/${target.projectId}/agent-picks/setup`;

/** The project's setups and the catalogue a save names its ids from. */
export function readDevtuneSetups(target: DevtuneTarget) {
  return callApi(target, setupListSchema, setupUrl(target), {
    method: 'GET',
  });
}

/** Saves a setup file's content, as a job or a setup on a template; resolves to the setup it saved and its digest. */
export async function saveDevtuneSetup(
  target: DevtuneTarget,
  body: Record<string, unknown>,
) {
  const saved = await callApi(target, savedSchema, setupUrl(target), {
    method: 'PUT',
    body: JSON.stringify(body),
  });
  return { setup: saved.setup, snapshotDigest: saved.snapshot_digest };
}
