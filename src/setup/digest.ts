/**
 * ABOUTME: The digest of what a setup file says DevTune holds: its content without the fields that
 * stay on this machine, as canonical JSON. Sync states compare it with what pull or push last saw,
 * and resolve uses it to tell a linked file's job line apart from one edited since. The digest of
 * what a run tests is narrower, so a kept run still matches once a push has filled in the rest.
 */
import { createHash } from 'node:crypto';

import type { RequestIntent } from '../catalogue/prompt-intents';
import type { SetupFile } from './schema';
import { templateContent, templateOthers } from './template';

/** Fields that stay on this machine: DevTune setups test stacks, and a run's count is the runner's. */
export const LOCAL_ONLY = ['id', 'synced', 'repo', 'runs'] as const;

/** JSON with keys sorted at every depth, so a digest doesn't depend on the order a file lists them in. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`,
      )
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * A check as digests take it: its working call under finish_line, its name when digests were first taken, so a file
 * agentpicks 0.15.0 pulled and the runs it kept keep their digests.
 */
function digestCheck(check: SetupFile['check']) {
  if (check?.working_call === undefined) return check;
  const { working_call, ...rest } = check;
  return { ...rest, finish_line: working_call };
}

/**
 * The digest of what a file says DevTune holds: its parsed content without id, synced, repo and
 * runs, so formatting, comments and local-only fields don't count as a change. A check's test keys and working call
 * count: push sends them.
 */
export function fileDigest(file: SetupFile): string {
  const content: Record<string, unknown> = { ...file };
  if (file.check) content.check = digestCheck(file.check);
  for (const key of LOCAL_ONLY) delete content[key];
  return createHash('sha256').update(canonical(content)).digest('hex');
}

/**
 * Whether a linked file says what its link last saw (`synced.file`), or, `apartFromCheck`, that with a check DevTune
 * doesn't hold, which a link leaves out of what it saw: such a file reads local_changed until DevTune holds its check.
 */
export function saysWhatLinkSaw(
  file: SetupFile,
  apartFromCheck: boolean,
): boolean {
  const seen = file.synced?.file;
  return (
    seen !== undefined &&
    (fileDigest(file) === seen ||
      (apartFromCheck && fileDigest({ ...file, check: undefined }) === seen))
  );
}

/**
 * The digest of what a run of the file tests: the template it started from, its tools, and the request it asked, with a
 * `use` run's success check. `upload` compares a kept run's with its file's once
 * pushed, so what push needs and a run doesn't, such as the recommend request, the job line, agents or stacks, can be
 * added in between. An add run's digest is the one it was before setups held a use request or a check.
 */
export function runDigest(
  file: SetupFile,
  intent: RequestIntent = 'add',
): string {
  const tested =
    intent === 'use'
      ? {
          from: file.from,
          use: file.requests?.use,
          check: digestCheck(file.check),
          tools: testedTools(file),
        }
      : {
          from: file.from,
          // The template's request, written out or left to the template, is one request.
          [intent]:
            file.from &&
            file.requests?.[intent] ===
              templateContent(file.from)?.requests[intent]
              ? undefined
              : file.requests?.[intent],
          tools: testedTools(file),
        };
  return createHash('sha256').update(canonical(tested)).digest('hex');
}

/**
 * The tools a run measures, as its digest covers them: its own tool, competitors and `tools.others`. A `tools.others`
 * that is exactly the rest of its template's tools by key, as `init --from` writes it and an older file leaves to the
 * template, is left out, so a file gives the digest it gave before the list was written into it; any other list,
 * shorter, longer or with full entries and their signals, is covered.
 */
function testedTools(file: SetupFile): SetupFile['tools'] {
  if (file.tools?.others === undefined || !file.from) return file.tools;
  const { others, ...rest } = file.tools;
  const implied = templateOthers(file.from, file.tools);
  const keys = others.filter((ref) => typeof ref === 'string');
  const asImplied =
    keys.length === others.length &&
    canonical(keys.toSorted()) === canonical(implied.toSorted());
  if (!asImplied) return file.tools;
  return Object.keys(rest).length ? rest : undefined;
}
