/**
 * ABOUTME: A failed success check's credential wall, read the same way by a hosted run and a self-run: the
 * environment variables the failing step's runtime error names as missing (`missingEnvironmentNames`), and whether the
 * run's change reads one of them, or the check's proxy saw the tool's brand domains refuse it (`isCredentialWall`),
 * with no rule per vendor.
 */
import { commentFreeLines } from './comments';
import { diffFiles, type DiffLine } from './diff';

/** Whether `host` is `domain` or a subdomain of it, without case or a leading www. */
export const onDomain = (host: string, domain: string) => {
  const bare = domain.toLowerCase().replace(/^www\./, '');
  return Boolean(bare) && (host === bare || host.endsWith(`.${bare}`));
};

/** An environment variable's name as runtimes print it. */
const NAME = String.raw`[A-Z][A-Z0-9_]{2,}`;

/** A variable named in a message. */
const MESSAGE_NAME = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

/** What a message names a variable as, beside its name. */
const CREDENTIAL = String.raw`(?:environment variable|env var|api[ _-]?key|secret|token)`;

/** Words that say a named variable has no value, read only right beside its name. */
const LACKS = String.raw`(?:missing|not set|isn't set|not defined|undefined|empty|required|no value|unset|must be set|not provided|not configured)`;

/** A name as a message prints it: bare, quoted, or as the process.env expression that read it. */
const QUOTED_NAME = String.raw`['"\x60]?(?:process\.env\.)?(${NAME})['"\x60]?`;

/** What can lead an error's label at the start of its line: a marker such as `⨯`, and `Uncaught`. */
const LABEL_LEAD = String.raw`^\s*(?:[^\w\s]{1,2}\s+)?(?:Uncaught\s+)?`;

/** An error's label: `Error:`, `TypeError:`, `Error [CODE]:`, `error:`, `fatal:`. */
const LABEL = String.raw`(?:[\w.]*(?:Error|Exception)|error|ERROR|fatal|FATAL)(?:\s*\[[^\]]*\])?:`;

/**
 * The forms of an error message that say its one named variable has no value, each binding the missing word to that
 * name: `environment variable X is not set`, `X API key is not set`, `missing environment variable X`, each with its
 * credential word, or `Error: X is not set` with the name the whole message opens on and the clause ending at the
 * missing word (`Error: X is missing its host` is about its value, not its absence). A missing word after `not`,
 * `n't` or `non-` reverses nothing it is part of (`non-empty`), since the forms need it straight after the name and
 * its credential word. A ReferenceError's `X is not defined` is an undeclared identifier, never an unset variable.
 */
const LACKING_NAME = [
  new RegExp(
    String.raw`${CREDENTIAL}:?\s+${QUOTED_NAME}\s+(?:is\s+|was\s+)?${LACKS}\b`,
    'i',
  ),
  new RegExp(
    String.raw`${QUOTED_NAME}\s+${CREDENTIAL}\s+(?:is\s+|was\s+)?${LACKS}\b`,
    'i',
  ),
  new RegExp(
    String.raw`(?<![\w-])(?<!not\s)(?<!n't\s)(?:missing|required|unset|undefined)\s+(?:the\s+)?${CREDENTIAL}:?\s+${QUOTED_NAME}`,
    'i',
  ),
  new RegExp(
    String.raw`${LABEL_LEAD}(?![\w.]*ReferenceError)${LABEL}\s*${QUOTED_NAME}\s+(?:is\s+|was\s+)?${LACKS}\s*(?:[.!;:,]|$)`,
    'i',
  ),
];

/** A process.env read at the end of the text before V8's caret: `process.env.NAME.` or `process.env['NAME']?.`. */
const NODE_ENV_READ = new RegExp(
  String.raw`process\.env(?:\.(${NAME})|\[['"](${NAME})['"]\])\??\.\s*$`,
);

/** A variable the output names as missing, at the line of the error that names it. */
interface MissingRead {
  at: number;
  name: string;
}

/**
 * Node's uncaught error, read off an unset process.env value: V8 prints the failing source line with a caret under
 * the property it read, and the error names that property, so the read must be of the env value itself
 * (`process.env.SESSION_SECRET.trim()`), not anything else on the line.
 */
function nodeEnvReads(lines: string[]) {
  const reads: MissingRead[] = [];
  for (let i = 1; i < lines.length; i++) {
    const caret = /^(\s*)\^\s*$/.exec(lines[i]!);
    if (!caret) continue;
    const source = lines[i - 1]!;
    const at = caret[1]!.length;
    const errorAt = lines
      .slice(i + 1, i + 4)
      .findIndex((line) =>
        /^TypeError: Cannot read propert(?:y|ies) of undefined \(reading '[^']+'\)/.test(
          line,
        ),
      );
    if (errorAt < 0) continue;
    const read = /\(reading '([^']+)'\)/.exec(lines[i + 1 + errorAt]!)![1]!;
    const env = NODE_ENV_READ.exec(source.slice(0, at));
    if (env && source.slice(at).startsWith(read))
      reads.push({ at: i + 1 + errorAt, name: (env[1] ?? env[2])! });
  }
  return reads;
}

/**
 * Python's KeyError from os.environ: the traceback's last frame is the os mapping's __getitem__ (`<frozen os>`, or
 * os.py) and the frame that called it subscripts environ with the key the error reports. A KeyError from any other
 * mapping names none, whatever else in the traceback mentions os.environ.
 */
function pythonEnvReads(lines: string[]) {
  const reads: MissingRead[] = [];
  for (let i = 0; i < lines.length; i++) {
    const error = new RegExp(`^KeyError: '(${NAME})'\\s*$`).exec(lines[i]!);
    if (!error) continue;
    const frames = lines
      .slice(0, i)
      .flatMap((line, at) =>
        /^\s*File "[^"]*", line \d+, in /.test(line) ? [at] : [],
      );
    const last = frames.at(-1);
    const caller = frames.at(-2);
    if (last === undefined || caller === undefined) continue;
    if (
      !/^\s*File "(?:<frozen os>|[^"]*\/os\.py)", line \d+, in __getitem__\s*$/.test(
        lines[last]!,
      )
    )
      continue;
    const name = error[1]!;
    const called = lines.slice(caller + 1, last).join('\n');
    if (new RegExp(`environ\\[\\s*['"]${name}['"]\\s*\\]`).test(called))
      reads.push({ at: i, name });
  }
  return reads;
}

/**
 * A line that reads as an error message: an error's label where it starts (`Error:`, `TypeError:`, `error:`,
 * `fatal:`, after a marker such as `⨯`), or a Ruby error's class where it ends (`(RuntimeError)`). A warning, a
 * notice or a line of progress is none.
 */
const ERROR_MESSAGE = new RegExp(
  String.raw`${LABEL_LEAD}${LABEL}|\((?:\w+::)*\w*(?:Error|Exception)\)\s*$`,
);

/** A compiler's or bundler's error, which names no variable but is a failure after any message before it. */
const BUILD_ERROR =
  /^\s*(?:Type error|Failed to compile|error during build)\b|\berror TS\d+:|\[ERROR\]/i;

/** Words that say a named variable is not needed, which no missing word beside them reverses. */
const NOT_NEEDED =
  /\b(?:not|never|no longer)\s+(?:be\s+)?(?:required|needed)\b|n't\s+(?:be\s+)?(?:required|needed)\b|\boptional\b/i;

/**
 * Whether line `i` is source code a runtime printed beside its error: a code frame (`> 3 | …`), the line above V8's
 * caret or Python's `~~~^^^` marker, or the line under a Python traceback frame.
 */
function isSourceEcho(lines: string[], i: number) {
  const line = lines[i]!;
  const next = lines[i + 1] ?? '';
  const previous = lines[i - 1] ?? '';
  return (
    /^\s*>?\s*\d+\s*\|/.test(line) ||
    /^\s*[~^]*\^[~^]*\s*$/.test(next) ||
    /^\s*File "[^"]*", line \d+, in /.test(previous)
  );
}

/**
 * The environment variables a failed step's output names as missing or empty, only from its last error, the one it
 * failed on, and only where that error itself is the environment read: Node reading a property of an unset
 * process.env value, Python's KeyError raised by os.environ on that key, Ruby's ENV.fetch naming the key, or an error
 * message naming one variable in a form that binds a word saying it has no value to that name, with "environment
 * variable", "API key", "secret" or "token" beside it or the name opening the message (`Error: X is not set`), and
 * nothing saying it is not needed. Anything less certain names none, so
 * the check reads `failed` and a broken build is never hidden as Unmeasured: a warning or notice about an unset
 * variable, a missing variable caught before another error, a message naming two variables, or one whose credential
 * word is about something else names none. A type error about a possibly undefined variable names none: the value
 * was never read.
 */
export function missingEnvironmentNames(output: string): string[] {
  const lines = output.split('\n');
  const reads = [...nodeEnvReads(lines), ...pythonEnvReads(lines)];
  let last = -1;
  for (const [i, line] of lines.entries()) {
    const fetched = new RegExp(
      `in [\`']ENV\\.fetch': key not found: "(${NAME})" \\(KeyError\\)`,
    ).exec(line);
    if (fetched) reads.push({ at: i, name: fetched[1]! });
    const error = ERROR_MESSAGE.test(line);
    if (error || BUILD_ERROR.test(line)) last = i;
    // Source lines a runtime echoes are code, not a message: a read like `process.env.SESSION_SECRET || "not
    // configured"` beside an unrelated error names nothing.
    if (!error || isSourceEcho(lines, i) || NOT_NEEDED.test(line)) continue;
    const named = new Set([...line.matchAll(MESSAGE_NAME)].map((m) => m[1]!));
    if (named.size !== 1) continue;
    const name = [...named][0]!;
    if (LACKING_NAME.some((form) => form.exec(line)?.[1] === name))
      reads.push({ at: i, name });
  }
  return [
    ...new Set(
      reads.filter((read) => read.at === last).map((read) => read.name),
    ),
  ];
}

/** A source file whose added lines can reference a variable the change needs. */
const SOURCE_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|py|rb|rake|erb|go|rs|java|kts?|php|exs?)$/;

/** A dotenv file or example, whose added assignments declare a variable the change needs. */
const DOTENV_FILE = /(?:^|\/)\.env(?:\.[^/]*)?$|\.env$/;

/** A language with C-style block comments, which a hunk can begin inside. */
const BLOCK_COMMENT_FILE =
  /\.(?:[cm]?[jt]sx?|vue|svelte|astro|go|rs|java|kts?|php)$/;

/** A language whose triple-quoted strings (docstrings) open and close with the same delimiter. */
const TRIPLE_QUOTED_FILE = /\.(?:py|exs?)$/;

/**
 * A hunk's lines from where it establishes they are outside a block comment or docstring, since it starts at an
 * unknown point in its file. A hunk whose first block delimiter closes a comment began inside it, so everything
 * through that line goes. A hunk whose triple quotes do not pair could have begun inside a docstring, so all of it
 * goes; one whose quotes pair loses the lines from each opening quote through its close.
 */
function establishedLines(path: string, hunk: DiffLine[]): DiffLine[] {
  if (BLOCK_COMMENT_FILE.test(path)) {
    const first = hunk.findIndex((line) => /\/\*|\*\//.test(line.text));
    const closes = first >= 0 && /^(?:(?!\/\*).)*?\*\//.test(hunk[first]!.text);
    return closes ? hunk.slice(first + 1) : hunk;
  }
  if (!TRIPLE_QUOTED_FILE.test(path)) return hunk;
  const quotes = hunk.map((line) => line.text.match(/"""|'''/g)?.length ?? 0);
  if (quotes.reduce((sum, count) => sum + count, 0) % 2) return [];
  let inside = false;
  return hunk.filter((_, i) => {
    const keep = !inside && !quotes[i];
    if (quotes[i]! % 2) inside = !inside;
    return keep;
  });
}

/**
 * Git's C-style quoted path (`"b/src/caf\303\251.ts"`, for a name with special or non-ASCII bytes) decoded to the
 * path itself; any other path unchanged.
 */
export function gitPath(path: string): string {
  if (!/^".*"$/.test(path)) return path;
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
  return new TextDecoder().decode(new Uint8Array(bytes)).replace(/^b\//, '');
}

/** A quoted environment variable name, as a read passes it: group 1. */
const KEY = String.raw`\s*["'\`]([A-Za-z_]\w*)["'\`]`;

/** Not the operand of a delete: JavaScript's `delete process.env.X`, Python's `del os.environ["X"]`, PHP's `unset(`. */
const NOT_DELETED = String.raw`(?<!\b(?:delete|del)\s+[\w$.]*|\bunset\(\s*)`;

/**
 * Not the target of an assignment, `=`, `??=` or `||=` (`process.env.X = "test"`, `ENV["X"] ||= "dev"`), which sets
 * the variable rather than needing it; a comparison (`==`, `===`, `!=`) or an arrow (`=>`) is no assignment.
 */
const NOT_ASSIGNED = String.raw`(?![\w$])(?!\s*(?:\?\?|\|\|)?=(?![=>]))`;

/** A read of the environment in `form`, unless it is deleted or assigned. */
const envRead = (form: string) =>
  new RegExp(String.raw`${NOT_DELETED}${form}${NOT_ASSIGNED}`, 'g');

/**
 * The environment reads a source line can make, each capturing the name it reads: JavaScript's `env` objects by
 * property or key (`process.env`, `import.meta.env`, `Bun.env`, a Worker's or SvelteKit's `env`) and `Deno.env.get`,
 * Python's `os.environ` and `getenv`, Ruby's `ENV`, Go's `os.Getenv` and `os.LookupEnv`, Java's and Kotlin's
 * `System.getenv`, Rust's `env::var` and `env!`, PHP's `getenv`, `$_ENV`, `$_SERVER` and Laravel's `env`, and
 * Elixir's `System.get_env` and `System.fetch_env!`. A form deleted or assigned to is no read (`NOT_DELETED`,
 * `NOT_ASSIGNED`).
 */
const ENV_READS = [
  envRead(String.raw`\benv(?:\??\.([A-Za-z_]\w*)|\[${KEY}\s*\])`),
  envRead(String.raw`\bDeno\.env\.get\(${KEY}`),
  envRead(String.raw`\benviron(?:\.get\(${KEY}|\[${KEY}\s*\])`),
  envRead(String.raw`\bENV(?:\.fetch\(${KEY}|\[${KEY}\s*\])`),
  envRead(
    String.raw`\b(?:getenv|Getenv|LookupEnv|get_env|fetch_env!?|env::var(?:_os)?|(?:option_)?env!?)\(${KEY}`,
  ),
  envRead(String.raw`\$_(?:ENV|SERVER)\[${KEY}\s*\]`),
];

/**
 * A destructured read from an `env` object (`const { SESSION_SECRET } = process.env`) or a SvelteKit `$env/static`
 * import, on one line or spread over several: group 1 lists the names, inside the innermost braces.
 */
const ENV_LISTS = [
  /\{([^{}]*)\}\s*=\s*(?:[\w$.]*\.)?env\b/g,
  /\bimport\s*\{([^{}]*)\}\s*from\s*["']\$env\/static\/(?:private|public)["']/g,
];

/** A dotenv assignment at the start of its line: group 1 is the name it declares. */
const DOTENV_ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=/;

/** The names a comment-free source line reads from the environment, in the forms `ENV_READS` lists. */
function envReads(line: string): string[] {
  return ENV_READS.flatMap((read) =>
    [...line.matchAll(read)].flatMap((match) => match[1] ?? match[2] ?? []),
  );
}

/** The names comment-free consecutive added source lines, joined, destructure from the environment (`ENV_LISTS`). */
function envLists(lines: string): string[] {
  return ENV_LISTS.flatMap((list) =>
    [...lines.matchAll(list)].flatMap((match) =>
      match[1]!
        .split(',')
        .flatMap((entry) => /^\s*([A-Za-z_]\w*)/.exec(entry)?.[1] ?? []),
    ),
  );
}

/**
 * The variables the run's change references on the lines it adds, read by the diff's grammar (`diffFiles`, its
 * quoted paths decoded) with comments removed in each file's own language (`commentFreeLines`). A source line
 * references a name only through an environment read (`envReads`), and consecutive added lines of one hunk through a
 * destructuring of the environment they hold whole (`envLists`), so a destructuring whose other lines are context
 * names nothing. A dotenv file or example references one only through an assignment at the start of a line, so a bare
 * mention, prose, or an identifier elsewhere is none, nor is `# Optional: SESSION_SECRET=`. Because a read can be quoted in a doc comment as an example, a line its hunk shows
 * inside a block comment or docstring is none (`establishedLines`), nor is one that reads as a block comment's
 * continuation (a leading `*`). Removed lines, context and file headers are never added ones.
 */
function referencedNames(change: string): Set<string> {
  const names = new Set<string>();
  for (const file of diffFiles(change)) {
    const path = gitPath(file.path);
    const dotenv = DOTENV_FILE.test(path);
    if (!dotenv && !SOURCE_FILE.test(path)) continue;
    const continuation = BLOCK_COMMENT_FILE.test(path) ? /^\s*\*/ : null;
    for (const hunk of file.hunks) {
      // The comment-free text of the added lines since the last context line, a continuation or the hunk's start.
      let added: string[] = [];
      const endAdded = () => {
        for (const name of envLists(added.join('\n'))) names.add(name);
        added = [];
      };
      for (const line of commentFreeLines(path, establishedLines(path, hunk))) {
        if (dotenv) {
          const name = line.added && DOTENV_ASSIGNMENT.exec(line.text)?.[1];
          if (name) names.add(name);
        } else if (!line.added || continuation?.test(line.text)) endAdded();
        else {
          added.push(line.text);
          for (const name of envReads(line.text)) names.add(name);
        }
      }
      endAdded();
    }
  }
  return names;
}

/**
 * Whether a failed check hit a credential wall: its failing step named a missing variable that a line the run's
 * change adds reads from the environment or assigns in a dotenv file (`referencedNames`), or its proxy saw a 401 or
 * 403 from one of the tool's brand domains. A name the change only mentions (in prose, a comment or docstring, or as
 * an identifier), or names only on a removed line, in context or in a file header, is no reference, since the change
 * did not introduce it. Neither clear is a plain failure, so a broken build is never hidden as Unmeasured.
 */
export function isCredentialWall(input: {
  missingNames: readonly string[];
  change: string;
  refused: readonly { host: string; status: number }[];
  brandDomains: readonly string[];
}): boolean {
  const referenced = input.missingNames.length
    ? referencedNames(input.change)
    : new Set<string>();
  const named = input.missingNames.some((name) => referenced.has(name));
  if (named) return true;
  return input.refused.some(
    ({ host, status }) =>
      (status === 401 || status === 403) &&
      input.brandDomains.some((domain) => onDomain(host.toLowerCase(), domain)),
  );
}
