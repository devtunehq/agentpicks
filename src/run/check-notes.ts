/**
 * ABOUTME: What a success check notes beside its result: things a person should know of the run that didn't decide its
 * status, each a kind and up to five lines of detail in the check's own words. A reader skips a kind it doesn't know.
 */

/** One note. The detail is the agent's code or a tool's output about it: untrusted text, redacted before it is kept. */
export type CheckNote = {
  /**
   * `style_rules`: a step of the default check passed once TypeScript's style rules were off; the detail is what they said.
   * `made_up_secret`: the check set a random value for a secret the app says to make up; the detail is where it says so.
   * `second_try`: the check failed, and again on a clean machine it didn't, so it has no result; the detail is what each
   * go said and the last lines of the first.
   * `edited_config`: the agent edited config files the check depends on, adding nothing found to switch the check off and
   * dropping nothing it relies on; the detail is the files.
   */
  kind: string;
  detail: string[];
};

export const CHECK_NOTE_KIND = '^[a-z][a-z_]{0,39}$';
export const CHECK_NOTES_MAX = 10;
export const CHECK_NOTE_LINES_MAX = 5;
export const CHECK_NOTE_LINE_MAX = 300;

/**
 * Notes with each detail line through `redact`, then cut to its limit, so no cut hides part of a secret from it. A cut
 * through a character that takes two code units leaves half of one, which Postgres refuses, so it is replaced.
 */
export const redactedNotes = (
  notes: readonly CheckNote[],
  redact: (text: string) => string,
): CheckNote[] =>
  notes.map(({ kind, detail }) => ({
    kind,
    detail: detail.flatMap(
      (line) =>
        redact(line).slice(0, CHECK_NOTE_LINE_MAX).toWellFormed().trim() || [],
    ),
  }));
