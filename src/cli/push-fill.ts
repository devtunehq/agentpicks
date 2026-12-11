/**
 * ABOUTME: What push does with a `from:` file, whose template is lineage: it refuses a linked file whose `from:` isn't
 * the template its DevTune setup started from, and for the one deprecated release that fills an older file's left-out
 * job line, requests and `tools.others` (`fillFromTemplate`), it fills them, a linked file's `tools.others` from what
 * its DevTune setup measures, and writes them into a file it links or finds in sync without saving.
 */
import { relative } from 'node:path';

import { fileDigest } from '../setup/digest';
import { setupsRoot, type SetupOnDisk } from '../setup/files';
import { setupOthers } from '../setup/link';
import type { SetupFile } from '../setup/schema';
import { fillFromTemplate } from '../setup/template';
import type { DevtuneSetup } from './devtune-setups';
import { agentpicksInvocation } from './invocation';
import type { CliContext } from './main';
import { writeLink } from './setup-links';

/**
 * Why push refuses to save `content` onto its linked setup `current`, or null: a linked setup's template is fixed, so
 * a file whose `from:` names another template, or names one where the setup is a job of its own, can't save onto it.
 */
export function fromConflict(
  content: SetupFile,
  current: DevtuneSetup | null | undefined,
  shown: string,
  name: string | undefined,
  env: CliContext['io']['env'],
): string | null {
  if (!current || !content.from) return null;
  const started = current.kind === 'job' ? null : current.source_category_slug;
  if (started === content.from) return null;
  const fix = `remove id and synced to push ${shown} as a new setup`;
  return started
    ? `${shown} says from: ${content.from}, and its DevTune setup ${name ?? current.id} started from ${started}. A linked setup's template is fixed: set from: back to ${started}, or ${fix}. push saved nothing.`
    : `${shown} says from: ${content.from}, and its DevTune setup ${name ?? current.id} is a job of its own, which started from no template. Remove from:, or ${fix}; then run ${agentpicksInvocation(env)} push again. push saved nothing.`;
}

/**
 * `content` with what an older `from:` file leaves to its template filled in, and the parts filled. A linked file's
 * `tools.others` is what its DevTune setup measures beside the file's own tool and competitors, so a fill never adds or
 * drops a tool the setup holds, and its job line is the setup's. A file linked to a job saves as the job and takes
 * nothing.
 */
export function templateFill(
  content: SetupFile,
  current: DevtuneSetup | null | undefined,
): { file: SetupFile; filled: string[] } {
  if (current?.kind === 'job' || !content.from)
    return { file: content, filled: [] };
  // A linked file that leaves out its job line keeps the one its DevTune setup holds, not the template's name.
  const named =
    current && content.job === undefined
      ? { ...content, job: current.name }
      : content;
  const held =
    current && named.tools?.others === undefined
      ? {
          ...named,
          tools: {
            ...content.tools,
            // The file's own tool and competitors, which it may have moved since DevTune saved them, stay its own.
            others: setupOthers(
              current,
              [
                ...(content.tools?.own !== undefined
                  ? [content.tools.own]
                  : []),
                ...(content.tools?.competitors ?? []),
              ].map((ref) => (typeof ref === 'string' ? ref : ref.key)),
            ),
          },
        }
      : named;
  const { file, filled } = fillFromTemplate(held);
  return {
    file,
    filled: [
      ...(named === content ? [] : ['job']),
      ...filled,
      ...(held === named ? [] : ['tools.others']),
    ],
  };
}

/** The line push prints after writing the parts `filled` into the file. */
export function filledLine(
  filled: readonly string[],
  from: string | undefined,
  shown: string,
) {
  return `Wrote ${filled.join(', ')} from ${from} into ${shown}, which left ${filled.length === 1 ? 'it' : 'them'} to its template.`;
}

/**
 * Writes what `templateFill` fills into a linked file push finds in sync and saves nothing for, keeping what the file
 * and its DevTune setup last matched as its link recorded, and says so.
 */
export function fillInSync(
  file: SetupOnDisk,
  content: SetupFile,
  current: DevtuneSetup,
  ctx: CliContext,
) {
  const { file: filledContent, filled } = templateFill(content, current);
  if (!filled.length) return;
  const shown = (path: string) => relative(ctx.cwd, path) || path;
  // A link records the file's digest without its check when DevTune doesn't hold it.
  const checkHeld = fileDigest(content) === content.synced!.file;
  writeLink(
    file.path,
    filledContent,
    { id: content.id!, setupDigest: content.synced!.setup, checkHeld },
    shown,
    setupsRoot(ctx.cwd),
    filled,
  );
  ctx.out(filledLine(filled, content.from, shown(file.path)));
}
