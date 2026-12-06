/**
 * ABOUTME: Opens DevTune's page for a local run. Successful uploads leave a receipt so the link
 * works after sign-out and without a connection to DevTune. A receipt is opened only when its page
 * is on the DevTune address agentpicks uses (DEVTUNE_API_BASE_URL, or devtune.ai), as when it was
 * written: a bundle copied from elsewhere carries its own receipt.
 */

import { randomUUID } from 'node:crypto';
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { z } from 'zod';

import { shellArg } from '../assets/script';
import { BUNDLE_PATHS } from '../bundle/schema';
import { apiBaseUrl } from './devtune-login';
import { BundleError, parseArgsError, UsageError } from './errors';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { isTrustedUrl, openBrowser } from './oauth';
import { DEFAULT_RUNS_DIR } from './results';
import { findBundles, readJson, type UploadedRun } from './upload';

const RECEIPT = '.devtune-upload.json';
const receiptSchema = z.object({
  runId: z.string(),
  uploadedAt: z.number(),
  webUrl: z.string().transform(trustedPage),
});
const runSchema = z.object({
  runId: z.uuid(),
  finishedAt: z.iso.datetime({ offset: true }),
});

/** Saves a same-origin page after upload completion, outside the manifest and artifact list. */
export function rememberUpload(
  dir: string,
  sent: UploadedRun,
  baseUrl: string,
  ctx: CliContext,
) {
  const { runId, webUrl } = sent;
  const page = webUrl && trustedPage(webUrl);
  if (!page || page.origin !== new URL(baseUrl).origin) return;
  const uploadedAt = ctx.io.now();
  const temp = join(dir, `${RECEIPT}.${randomUUID()}`);
  try {
    writeFileSync(
      temp,
      JSON.stringify({ runId, webUrl: page.href, uploadedAt }),
      { flag: 'wx', mode: 0o600 },
    );
    renameSync(temp, join(dir, RECEIPT));
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {
      // The incomplete receipt is ignored by open.
    }
    ctx.err(`Couldn't save the DevTune link in ${dir}. Use the link above.`);
  }
}

export async function openCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  const invocation = agentpicksInvocation(ctx.io.env);
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { dir: { type: 'string', default: DEFAULT_RUNS_DIR } },
    });
  } catch (error) {
    throw parseArgsError(
      error,
      'open',
      'one run id and --dir <dir>',
      ctx.io.env,
    );
  }
  const [id, ...extra] = parsed.positionals;
  if (extra.length)
    throw new UsageError(
      `Pass one run id: ${invocation} open [<run id>] [--dir <dir>].`,
    );
  const root = resolve(ctx.cwd, parsed.values.dir);
  const runs = findBundles(root, ctx.io.env, { allowEmpty: true }).flatMap(
    (dir) => {
      const run = readMetadata(dir, BUNDLE_PATHS.manifest, runSchema);
      if (!run) return [];
      const receipt = readMetadata(dir, RECEIPT, receiptSchema);
      return [
        {
          dir,
          ...run,
          receipt:
            receipt?.runId === run.runId && receipt.webUrl
              ? { ...receipt, webUrl: receipt.webUrl }
              : null,
        },
      ];
    },
  );
  if (!runs.length) {
    ctx.err(
      `No runs found in ${root}. Run ${invocation} run <setup> to create a bundle.`,
    );
    return 1;
  }
  const matches = id ? runs.filter(({ runId }) => runId.startsWith(id)) : runs;
  if (!matches.length) {
    ctx.err(
      `No run in ${root} starts with ${id}. Run ${invocation} results ${shellArg(root)} to list runs.`,
    );
    return 1;
  }
  if (id && matches.length > 1) {
    ctx.err(`Several runs start with ${id}. Pass more of the run id.`);
    return 1;
  }

  const newestRun = matches.sort(
    (a, b) => Date.parse(b.finishedAt) - Date.parse(a.finishedAt),
  )[0]!;
  const receipts = matches
    .flatMap((run) => (run.receipt ? [{ ...run, receipt: run.receipt }] : []))
    .sort(
      (a, b) =>
        b.receipt.uploadedAt - a.receipt.uploadedAt ||
        Date.parse(b.finishedAt) - Date.parse(a.finishedAt),
    );
  const latestReceipt = receipts[0];
  if (latestReceipt) {
    const page = latestReceipt.receipt.webUrl;
    const devtune = new URL(apiBaseUrl(ctx.io.env));
    if (page.origin === devtune.origin) return showPage(page, ctx);
    // A host alone can't tell http://localhost:3000 from https://localhost:3000.
    const [theirs, ours] =
      page.host === devtune.host
        ? [page.origin, devtune.origin]
        : [page.host, devtune.host];
    ctx.err(
      `The saved page for run ${latestReceipt.runId} is on ${theirs}, not the DevTune address agentpicks uses (${ours}), so agentpicks doesn't open it.`,
    );
    return 1;
  }
  ctx.err(
    `No saved DevTune page for run ${newestRun.runId}. Run ${invocation} upload ${shellArg(newestRun.dir)} to upload it or print its page.`,
  );
  return 1;
}

function readMetadata<T>(
  dir: string,
  file: string,
  schema: z.ZodType<T>,
): T | null {
  try {
    return schema.safeParse(readJson(dir, file)).data ?? null;
  } catch (error) {
    if (!(error instanceof BundleError)) throw error;
    return null;
  }
}

/** A receipt URL when it is https, or http on loopback; `rememberUpload` and `openCommand` also check its origin. */
function trustedPage(value: string): URL | null {
  try {
    const url = new URL(value);
    return isTrustedUrl(url) ? url : null;
  } catch {
    return null;
  }
}

async function showPage(url: URL, ctx: CliContext): Promise<number> {
  ctx.out(`  View in DevTune: ${url.href}`);
  try {
    await (ctx.openBrowser ?? openBrowser)(url.href);
  } catch {
    // The URL is already printed for terminals without a browser.
  }
  return 0;
}
