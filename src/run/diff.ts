/**
 * ABOUTME: Reading a unified diff: its files, hunks and added or removed lines, the paths it
 * deletes, and a starter file rebuilt with the diff applied.
 */

/**
 * The path git writes after `+++ `, `--- ` or a binary notice's `and `, without its `b/` (or other `prefix`). Git ends a
 * name that holds a space with a tab, and quotes one with special or non-ASCII bytes in C style
 * (`"b/src/caf\303\251.ts"`), where a tab is escaped.
 */
export function gitPath(written: string, prefix = 'b/'): string {
  let path = written.split('\t', 1)[0]!.trim();
  if (/^".*"$/.test(path)) {
    const escapes: Record<string, string> = {
      a: '\x07',
      b: '\b',
      t: '\t',
      n: '\n',
      v: '\v',
      f: '\f',
      r: '\r',
    };
    const encoder = new TextEncoder();
    const bytes: number[] = [];
    for (const [, octal, escaped, char] of path
      .slice(1, -1)
      .matchAll(/\\([0-7]{3})|\\(.)|([^\\])/gu)) {
      if (octal) bytes.push(parseInt(octal, 8));
      else
        bytes.push(
          ...encoder.encode(escaped ? (escapes[escaped] ?? escaped) : char),
        );
    }
    path = new TextDecoder().decode(new Uint8Array(bytes));
  }
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** A hunk header with the old side's start and count and the new side's count. */
const PATCH_HUNK = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

/**
 * `original` with the diff's hunks for `path` applied, or null when they don't apply: no hunk for
 * the file, a context or removed line that differs from `original`, or a hunk cut short. A file the
 * starter lacks is applied to an empty `original`, so only an added file rebuilds.
 */
export function appliedFile(
  diff: string,
  path: string,
  original: string,
): string | null {
  const source = original.split('\n');
  const out: string[] = [];
  let next = 0;
  let current: string | null = null;
  let applying = false;
  let hunks = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const text = line.slice(1);
      if (line.startsWith('\\')) continue;
      if (line.startsWith('+')) {
        newLeft--;
        if (applying) out.push(text);
      } else if (line.startsWith('-')) {
        oldLeft--;
        if (applying && source[next++] !== text) return null;
      } else {
        oldLeft--;
        newLeft--;
        if (applying) {
          if (source[next++] !== text) return null;
          out.push(text);
        }
      }
      continue;
    }
    const hunk = PATCH_HUNK.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[3] ?? 1);
      applying = current === path;
      if (!applying) continue;
      hunks++;
      // An insertion-only hunk (`-5,0`) adds after its start line; any other starts at it.
      const start = Number(hunk[1]) - (oldLeft ? 1 : 0);
      if (start < next || start > source.length) return null;
      out.push(...source.slice(next, start));
      next = start;
    } else if (line.startsWith('+++')) {
      current = gitPath(line.slice(4));
    }
  }
  if (!hunks || (applying && (oldLeft > 0 || newLeft > 0))) return null;
  return [...out, ...source.slice(next)].join('\n');
}

/** The paths a unified diff deletes: a `--- a/<path>` header followed by `+++ /dev/null`. */
export function deletedPaths(diff: string): string[] {
  const lines = diff.split('\n');
  return lines.flatMap((line, i) => {
    const old = lines[i - 1] ?? '';
    return line.trim() === '+++ /dev/null' && /^--- "?a\//.test(old)
      ? [gitPath(old.slice(4), 'a/')]
      : [];
  });
}

const HUNK_HEADER = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Prose files: a README that names a library or shows a call is not an implementation. */
export const PROSE_FILE = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;

export interface DiffLine {
  text: string;
  added: boolean;
  newLine?: number;
}

export interface DiffFile {
  path: string;
  added: string[];
  /**
   * Each hunk's selected-side lines, context included, led by the function context git prints after
   * the hunk header; added lines outside any hunk header form one group.
   */
  hunks: DiffLine[][];
}

/**
 * A unified diff split by file: each `+++` header's path and the lines added under it.
 * Hunk line counts decide where a hunk ends, so an added line that itself starts with `++`
 * (`++i` in a vendored file) is content, not the next file's header. Lines outside any hunk
 * header still count as added, for diffs written without one. The removed side uses the same
 * hunk reader to inspect deleted configuration with its original comment context.
 */
export function diffFiles(
  diff: string,
  normalise?: (text: string) => string,
  side: 'added' | 'removed' = 'added',
): DiffFile[] {
  // A pathless first entry holds added lines that precede any header.
  const files: DiffFile[] = [{ path: '', added: [], hunks: [] }];
  let newLine: number | undefined;
  let removed: string[][] = [];
  let changed: DiffLine[][] = [];
  let block = '';
  const finishHunk = () => {
    if (normalise && removed.length) {
      const previous = new Set(
        removed.flatMap((lines) => [lines.join('\n'), ...lines]).map(normalise),
      );
      for (const lines of changed) {
        if (
          previous.has(normalise(lines.map((line) => line.text).join('\n')))
        ) {
          for (const line of lines) line.added = false;
        } else {
          for (const line of lines)
            if (previous.has(normalise(line.text))) line.added = false;
        }
      }
    }
    removed = [];
    changed = [];
    block = '';
  };
  const push = (text: string, added: boolean) => {
    const file = files.at(-1)!;
    if (added) file.added.push(text);
    if (!file.hunks.length) file.hunks.push([]);
    const line = {
      text,
      added,
      ...(newLine === undefined ? {} : { newLine: newLine++ }),
    };
    file.hunks.at(-1)!.push(line);
    if (added && normalise) {
      if (block !== '+') changed.push([]);
      changed.at(-1)!.push(line);
      block = '+';
    } else if (!added) block = '';
  };
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('+')) {
        if (side === 'added') push(line.slice(1), true);
        newLeft--;
      } else if (line.startsWith('-')) {
        if (side === 'removed') push(line.slice(1), true);
        oldLeft--;
        if (normalise) {
          if (block !== '-') removed.push([]);
          removed.at(-1)!.push(line.slice(1));
          block = '-';
        }
      } else if (!line.startsWith('\\')) {
        push(line.slice(1), false);
        oldLeft--;
        newLeft--;
      }
      continue;
    }
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      finishHunk();
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[3] ?? 1);
      newLine = side === 'added' ? Number(hunk[2]) - 1 : undefined;
      const context = line.slice(hunk[0].length).trim();
      files
        .at(-1)!
        .hunks.push(context ? [{ text: context, added: false }] : []);
    } else if (line.startsWith('+++')) {
      finishHunk();
      newLine = undefined;
      files.push({
        path: gitPath(line.slice(4)),
        added: [],
        hunks: [],
      });
    } else if (line.startsWith('+') && side === 'added') {
      push(line.slice(1), true);
    } else if (
      line.startsWith('-') &&
      !line.startsWith('---') &&
      side === 'removed'
    ) {
      push(line.slice(1), true);
    }
  }
  finishHunk();
  return files;
}
