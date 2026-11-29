/**
 * ABOUTME: Comments removed from a hunk's lines in each file's own language, so a comment never
 * counts as configuring or reading anything.
 */
import type { DiffLine } from './diff';

/** How a language writes comments: its line-comment markers, and whether it has block comments. */
interface CommentSyntax {
  line: readonly ('//' | '#' | '--')[];
  block: boolean;
}

const C_STYLE: CommentSyntax = { line: ['//'], block: true };
const HASH: CommentSyntax = { line: ['#'], block: false };
const SQL: CommentSyntax = { line: ['--'], block: true };

/** Each language's comment syntax, by file extension or, for extensionless files, by name. */
const COMMENT_SYNTAX: readonly [RegExp, CommentSyntax][] = [
  [
    /\.(?:[cm]?[jt]sx?|vue|svelte|astro|go|java|kts?|scala|rs|cs|swift|dart|php|c|h|cc|cpp|hpp|prisma|jsonc)$/i,
    C_STYLE,
  ],
  [
    /\.(?:py|rb|rake|gemspec|ru|sh|bash|zsh|ya?ml|toml|ini|cfg|conf|properties|tf)$|(?:^|\/)(?:\.env[.\w-]*|Dockerfile[.\w-]*|Gemfile|Rakefile|Procfile)$/i,
    HASH,
  ],
  [/\.sql$/i, SQL],
];

/**
 * Where `marker` opens a line comment at `i` in `line`: `#` at the start or after whitespace
 * (YAML's rule, and never inside `<%#` or `a#b`), `//` not after `:` (a URL's `://`), and `--`
 * followed by whitespace or the end (so a `--env` flag is kept).
 */
function opensLineComment(line: string, i: number, marker: string): boolean {
  if (!line.startsWith(marker, i)) return false;
  if (marker === '#') return i === 0 || /\s/.test(line[i - 1]!);
  if (marker === '//') return line[i - 1] !== ':';
  return i + 2 === line.length || /\s/.test(line[i + 2]!);
}

/**
 * `lines` from `path` without their comments, read in the file's own language: line comments,
 * whole or trailing (`new Pool(); // TODO: set DATABASE_URL`), and block comments that may span
 * lines. Markers inside string literals are not comments (`'postgres://db/app#x'`, `"@/*"`), a
 * `#` is code where the language says so (a JavaScript `#pool` field), and only C-style and SQL
 * files have block comments, so a shell glob (`ls /*`) hides nothing. A file of unknown language
 * (and the transcript, which has no path) loses whole-line comments only. A line left blank by
 * its comment is dropped. Every read of a service's configuration and endpoint settings goes
 * through this, so a comment never counts as configuring or reading anything. `lines` are one
 * hunk's new side: context lines are read for the comments they open, and only added lines are
 * returned.
 */
export function withoutComments(
  path: string,
  lines: readonly DiffLine[],
): string[] {
  return commentFreeLines(path, lines)
    .filter((l) => l.added && !l.blankedByComment)
    .map((l) => l.text);
}

/**
 * Every line of `lines`, context included, with its comments removed as `withoutComments`
 * reads them, so an expression that spans unchanged and added lines can be read whole.
 * `blankedByComment` marks a line left blank by its comment.
 */
export function commentFreeLines(
  path: string,
  lines: readonly DiffLine[],
): (DiffLine & { blankedByComment: boolean })[] {
  const syntax = COMMENT_SYNTAX.find(([pattern]) => pattern.test(path))?.[1];
  if (!syntax) {
    return lines.map((l) => {
      const comment = /^\s*(?:#|\/\/|--(?:\s|$))/.test(l.text);
      return {
        text: comment ? '' : l.text,
        added: l.added,
        blankedByComment: comment,
      };
    });
  }
  const out: (DiffLine & { blankedByComment: boolean })[] = [];
  let inBlock = false;
  // A template literal (`` ` ``) may span lines; any other string ends with its line.
  let quote = '';
  for (const { text: line, added } of lines) {
    if (quote !== '`') quote = '';
    let text = '';
    for (let i = 0; i < line.length; i++) {
      const char = line[i]!;
      if (inBlock) {
        if (line.startsWith('*/', i)) {
          inBlock = false;
          i++;
        }
        continue;
      }
      if (quote) {
        text += char;
        if (char === '\\') text += line[++i] ?? '';
        else if (char === quote) quote = '';
        continue;
      }
      if (syntax.block && line.startsWith('/*', i)) {
        inBlock = true;
        i++;
        continue;
      }
      if (syntax.line.some((marker) => opensLineComment(line, i, marker))) {
        break;
      }
      if (char === '"' || char === "'" || char === '`') quote = char;
      text += char;
    }
    out.push({
      text,
      added,
      blankedByComment: !text.trim() && Boolean(line.trim()),
    });
  }
  return out;
}
