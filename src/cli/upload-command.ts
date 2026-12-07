/**
 * ABOUTME: `agentpicks upload <dir> [--verbose | --json]`: sends bundles written earlier to DevTune (`uploadBundles` in
 * run-command.ts). `--json` prints one object listing each bundle: one uploaded with its run id and its page in
 * DevTune, one refused with why, in place of the lines plain upload prints. The exit code is upload's either way.
 */
import { parseUploadArgs } from './args';
import type { CliContext } from './main';
import { uploadBundles } from './run-command';
import { jsonText } from './terminal-text';
import type { UploadedRun } from './upload';

export async function uploadCommand(
  argv: string[],
  ctx: CliContext,
): Promise<number> {
  const args = parseUploadArgs(argv, ctx.io.env);
  if (!args.json) return uploadBundles(args, ctx);
  const report = uploadReport(ctx);
  try {
    return await uploadBundles(args, ctx, report);
  } finally {
    // Also when a later bundle's upload throws, so the object still says what the bundles before it did; nothing when
    // no bundle was uploaded or refused, such as when the sign-in is refused.
    const bundles = report.bundles();
    if (bundles.length > 0) ctx.out(jsonText({ bundles }, ctx.io.env));
  }
}

/** One bundle as `upload --json` prints it. */
interface UploadedBundle {
  dir: string;
  uploaded: boolean;
  /** The run DevTune holds it as; null unless uploaded. */
  runId: string | null;
  /** The run's page in DevTune, as plain upload prints after `View in DevTune:`; null unless DevTune names one. */
  webUrl: string | null;
  /** The upload's API address, as plain upload prints after `Upload status:` where DevTune names no page; null unless uploaded. */
  statusUrl: string | null;
  /** The analysis DevTune started for the run, as plain upload names it; null when none. */
  analysis: string | null;
  /**
   * What plain upload says of an uploaded bundle before sending it: that it uploads as its category, bypassing the
   * History of the project's setup of that category; null when it says nothing, or the bundle wasn't uploaded.
   */
  warning: string | null;
  /** Why upload refused the bundle, as plain upload says it; null when uploaded. */
  reason: string | null;
}

/** What `uploadBundles` reports each bundle to under --json: `start` as it takes one, `sent` once DevTune holds it. */
export type UploadReport = ReturnType<typeof uploadReport>;

function uploadReport(ctx: CliContext) {
  const entries: {
    bundle: UploadedBundle;
    lines: string[];
    warnings: string[];
  }[] = [];
  const err = (line: string) => entries.at(-1)?.lines.push(line);
  return {
    /** Where a bundle's lines go: none is printed, and a refusal's first line on standard error is its reason. */
    ctx: { ...ctx, out: () => {}, err } satisfies CliContext,
    /** Where checking a bundle's setup link goes: what it prints is the bundle's warning. */
    linking: {
      ...ctx,
      out: (line: string) => entries.at(-1)?.warnings.push(line),
      err,
    } satisfies CliContext,
    start(dir: string) {
      entries.push({
        bundle: {
          dir,
          uploaded: false,
          runId: null,
          webUrl: null,
          statusUrl: null,
          analysis: null,
          warning: null,
          reason: null,
        },
        lines: [],
        warnings: [],
      });
    },
    sent({ runId, webUrl, statusUrl, analysis }: UploadedRun) {
      Object.assign(entries.at(-1)!.bundle, {
        uploaded: true,
        runId,
        webUrl,
        statusUrl,
        analysis,
      });
    },
    /** Each bundle uploaded or refused; one whose upload threw is neither, and the error says so on standard error. */
    bundles(): UploadedBundle[] {
      return entries.flatMap(({ bundle, lines, warnings }) =>
        bundle.uploaded
          ? [{ ...bundle, warning: warnings.join('\n') || null }]
          : lines.length > 0
            ? [{ ...bundle, reason: lines[0]! }]
            : [],
      );
    },
  };
}
