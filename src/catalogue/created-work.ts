/**
 * ABOUTME: What the check of an app that started empty can say, and where its scripts live: the words for what a passing
 * check covered and for why one can't read what the agent left. The scripts print them and the CLI repeats them. The
 * scripts themselves are `created-work-scripts.ts`'s, so client code can load this module without them.
 */
import { SANDBOX_ROOT } from '../assets/script';
import { CHECKED_KINDS, CHECKED_WORK, type CheckedWork } from './checked-work';

export { CHECKED_KINDS, CHECKED_WORK, type CheckedWork };

/** Where the check's scripts live in the sandbox, beside check.sh. */
const CHECK_SCRIPTS = `${SANDBOX_ROOT}/check`;
export const CREATED_WORK_PATH = `${CHECK_SCRIPTS}/created-work.py`;
export const CREATED_WORK_JS_PATH = `${CHECK_SCRIPTS}/created-work.cjs`;

/** The check's variable holding what the host decided about the agent's work before the check ran (`CreatedWork`), as JSON. */
export const CREATED_WORK_ENV = 'AGENT_PICKS_CREATED_WORK';

/**
 * Why the check can't read what the agent left, by the exit code its step ends with, which the run's row keeps beside
 * `not_configured`. None is a code a shell or a build of the agent's can end the step with: the script ends a failed
 * build with 1.
 */
export const CREATED_WORK_UNMEASURED = {
  language: 70,
  several: 71,
  hidden: 72,
  unread: 73,
  framework: 74,
} as const;

/** Each of those reasons in words, by exit code: what the step prints, and what every reader of the row says. */
export const CREATED_WORK_REASONS: Readonly<Record<number, string>> = {
  70: "The agent wrote files in a language the check can't read.",
  71: "The agent created more than one app or package, so the check can't tell which one to check.",
  72: "The web app's config lets its build pass over errors, so a build proves nothing.",
  73: "The check can't tell whether an import resolves, or can't read a file.",
  74: "The web app uses a framework the check can't build.",
};

/** Why the check couldn't read what the agent left, from a run's record of it; undefined for any other check. */
export const unreadWork = (check: {
  status: string;
  exitCode: number | null;
}) =>
  check.status === 'not_configured'
    ? CREATED_WORK_REASONS[check.exitCode ?? 0]
    : undefined;

/** What the check does, in the words a report gives beside its command, which names scripts only the sandbox has. */
export const CREATED_WORK_WORDS =
  'Builds the web app the agent created. With no web app, compiles its Python files, parses its JavaScript and TypeScript files, and looks for the packages they import.';

/** How many of a failed check's problems its reason names. */
const REASONS_SHOWN = 3;

/**
 * Why the files failed, read from what the check printed: its first few problems, each with its file, such as
 * `main.py:3 imports rich, which isn't installed.` Null for output that names none.
 */
export function failedWork(output: string): string | null {
  const lines = output.split('\n');
  const problems = lines.flatMap((line, i) => {
    if (!line.startsWith('error: ')) return [];
    const at = lines[i - 1] ?? '';
    const said = line.slice('error: '.length).trim();
    return [/.:\d+$/.test(at) ? `${at} ${said}` : said];
  });
  if (!problems.length) return null;
  const more = problems.length > REASONS_SHOWN ? '; and more' : '';
  return `${problems.slice(0, REASONS_SHOWN).join('; ')}${more}.`;
}

/**
 * What a passing check covered, read from what it printed: the last such line, since a build of the agent's prints
 * before the step's own. Null for output without one, as from another app's check, which says nothing more than passed.
 */
export function checkedWork(output: string): CheckedWork | null {
  const lines = output.split('\n').map((line) => line.trim());
  const said = lines.findLast((line) =>
    Object.values<string>(CHECKED_WORK).includes(line),
  );
  return CHECKED_KINDS.find((kind) => CHECKED_WORK[kind] === said) ?? null;
}
