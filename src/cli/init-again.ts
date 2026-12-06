/**
 * ABOUTME: What `agentpicks init` derives from the setup it wrote: the `agentpicks init` command that writes the
 * same category setup again with no questions, and the use request it drafts for a setup with a tool of your own.
 */
import { shellArg } from '../assets/script';
import { findCategoryRequests } from '../catalogue/categories';
import { toolNames } from '../setup/resolve';
import { draftUseRequest } from '../setup/rules';
import type { SetupFile } from '../setup/schema';

/**
 * The `agentpicks init` command that writes a category setup `file` again with no questions: each
 * answer as its flag, with `--yes`, in any repository. It leaves out --competitors for all and
 * --runs for 1, and gives no tool as --tool none, since --yes would take a tool the repository
 * names, and no use request as --use none, since --yes would draft one. Every value is a key, slug, alias, number or
 * setup name, so it pastes into a shell as printed, as are check files, whose characters a shell takes as they are, but a
 * use request other than the draft and a check command, which are quoted for the shell.
 */
export function initAgain(file: SetupFile, name: string, invocation: string) {
  const { own, competitors } = file.tools ?? {};
  const use = file.requests?.use;
  const draft = draftedUseRequest(file);
  return [
    `${invocation} init`,
    `--category ${file.from}`,
    `--tool ${typeof own === 'string' ? own : 'none'}`,
    ...(competitors ? [`--competitors ${competitors.join(',')}`] : []),
    ...(file.repo
      ? ['--repo .']
      : (file.stacks ?? []).map((stack) => `--stack ${stack}`)),
    ...(file.agents ?? ['any']).map((agent) => `--agent ${agent}`),
    ...(file.runs ? [`--runs ${file.runs}`] : []),
    ...(draft === null || use === draft
      ? []
      : [`--use ${use === undefined ? 'none' : shellArg(use)}`]),
    ...(file.check?.command ? [`--check ${shellArg(file.check.command)}`] : []),
    ...(file.check?.files?.length
      ? [`--check-files ${file.check.files.join(',')}`]
      : []),
    `--name ${name}`,
    '--yes',
  ].join(' ');
}

/**
 * The use request init drafts for a setup with a tool of your own, from its add request (draftUseRequest). Null without
 * a tool of your own, which a use request must name.
 */
export function draftedUseRequest(file: SetupFile): string | null {
  const own = file.tools?.own;
  const add =
    file.requests?.add ??
    findCategoryRequests(file.from ?? '')?.prompts[0].text;
  if (own === undefined || !add) return null;
  return draftUseRequest(add, toolNames(own));
}
