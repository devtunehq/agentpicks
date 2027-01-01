/**
 * ABOUTME: The project's DevTune jobs over API v2, for list, pull, push and run by name: read them
 * with their snapshot digests and the catalogue a save names (GET agent-picks/jobs), and save any
 * job, with its line or on a common job (PUT agent-picks/jobs), with the digest the file last
 * saw, which DevTune refuses as job_changed when the job changed since, and answers with the
 * digest of the job the save committed. A job's `check` is read when DevTune sends it.
 */
import { z } from 'zod';

import {
  runValuesSchema,
  mcpServerSchema,
  WORKING_CALL_METHODS,
} from '../run/test-keys';
import type { DevtuneTarget } from './devtune-login';
import { callApi } from './upload';

const idSlug = z.object({ id: z.string(), slug: z.string() });

/** A job's success check as the jobs route takes and returns it. */
export const devtuneCheckSchema = z.object({
  default: z.boolean(),
  command: z.string().nullable(),
  timeout: z.number().int().nullable(),
  /** The files the command uses; absent when it lists none, or from a DevTune from before checks listed files. */
  files: z.array(z.string()).optional(),
  values: runValuesSchema.optional(),
  /** The test keys its use runs get, by name; absent from a DevTune from before test keys. */
  keys: z.array(z.string()).optional(),
  /** Its working call, null for none; absent from a DevTune from before working calls. */
  working_call: z
    .object({
      label: z.string(),
      host: z.string(),
      method: z.enum(WORKING_CALL_METHODS).nullable(),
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
  /** What the job selector and an upload's request.category take beside the id. */
  slug: z.string(),
  name: z.string(),
  /** own: a job of the project's own; copy: its copy of a common job; common: one saved on a common job itself. */
  kind: z.enum(['own', 'copy', 'common']),
  /** The common job a copy or common job is of; null for a job of the project's own. */
  common_job: z.string().nullable(),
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
  /** The job's success check; absent from a DevTune that doesn't hold checks yet. */
  check: devtuneCheckSchema.nullable().optional(),
  mcp_server: mcpServerSchema.nullish(),
  /** Which page asset the job is about delivering, read as any text: the job file says which it can hold. */
  asset_delivery: z.string().optional(),
});

const setupListSchema = z.object({
  jobs: z.array(devtuneSetupSchema),
  catalogue: z.object({
    common_jobs: z.array(z.object({ slug: z.string() })),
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

/** One of the project's DevTune jobs, as GET agent-picks/jobs returns it. */
export type DevtuneSetup = z.infer<typeof devtuneSetupSchema>;
export type DevtuneSetupList = z.infer<typeof setupListSchema>;

const savedSchema = z.object({
  warnings: z
    .array(z.object({ code: z.literal('possible_secret'), name: z.string() }))
    .optional(),
  job: z.object({ id: z.string(), slug: z.string() }).nullable(),
  snapshot_digest: z.string(),
});

const setupUrl = (target: DevtuneTarget) =>
  `${target.baseUrl}/projects/${target.projectId}/agent-picks/jobs`;

/** The project's jobs and the catalogue a save names. */
export function readDevtuneSetups(target: DevtuneTarget) {
  return callApi(target, setupListSchema, setupUrl(target), {
    method: 'GET',
  });
}

/** Saves a job file's content, with its line or on a common job; resolves to the job it saved and its digest. */
export async function saveDevtuneSetup(
  target: DevtuneTarget,
  body: Record<string, unknown>,
) {
  const saved = await callApi(target, savedSchema, setupUrl(target), {
    method: 'PUT',
    body: JSON.stringify(body),
  });
  return {
    setup: saved.job,
    snapshotDigest: saved.snapshot_digest,
    warnings: saved.warnings ?? [],
  };
}
