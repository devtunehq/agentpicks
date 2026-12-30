/**
 * ABOUTME: A failed success check's credential wall, read the same way by a hosted run and a self-run: whether the run's
 * change reads a variable the failing step named as missing, or gives one to the call it says lacked a value
 * (`missingValues`), or the check's proxy saw the tool's brand domains refuse it (`isCredentialWall`), with no rule per
 * vendor.
 */
import { commentFreeLines } from './comments';
import { diffFiles, type DiffLine } from './diff';
import {
  type Kind,
  KIND_NAMES,
  kindsIn,
  MAX_LINE,
  type Missing,
  type MissingAt,
} from './missing-values';

/** Whether `host` is `domain` or a subdomain of it, without case or a leading www. */
export const onDomain = (host: string, domain: string) => {
  const bare = domain.toLowerCase().replace(/^www\./, '');
  return Boolean(bare) && (host === bare || host.endsWith(`.${bare}`));
};

/** Whether each kind in `wanted` can have a value of its own from those given, so that one value stands for only one. */
const eachHasOwn = (wanted: Kind[], given: Kind[][]) =>
  Array.from({ length: 2 ** wanted.length }, (_, set) =>
    wanted.filter((_kind, i) => set & (2 ** i)),
  ).every(
    (some) =>
      given.filter((kinds) => some.some((kind) => kinds.includes(kind)))
        .length >= some.length,
  );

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
 * The variables the run's change references on the lines it adds, read by the diff's grammar (`diffFiles`)
 * with comments removed in each file's own language (`commentFreeLines`). A source line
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
    const { path } = file;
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

/** How many lines a call's arguments are read over. */
const MAX_CALL_LINES = 20;

/** An environment variable's place in code read by `plain`. */
const HELD = /^§(\w+)§$/;

/** The environment reads of `ENV_READS` with what leads one and what closes one made by call. Calls come first. */
const NAMED_READS = ENV_READS.map(
  ({ source }) =>
    new RegExp(
      String.raw`(?:[\w$.:]{0,40}[.:])?${source}(\s*(?:,\s*(?:""|'')\s*)?\))?`,
      'g',
    ),
).reverse();

/**
 * `code` with each environment read as a mark holding its name, each quoted key bare, each string as `""` or `"x"`,
 * and without what leaves a missing value missing: a type assertion, an empty default, or `?.trim()`.
 */
const plain = (code: string) =>
  NAMED_READS.reduce(
    (text, form) =>
      text.replace(form, (read, ...groups) => {
        const close = (groups.findLast(
          (group, i) => i < groups.length - 2 && /\)$/.test(group ?? ''),
        ) ?? '') as string;
        const name = groups.find((group) => /^\w+$/.test(group ?? ''));
        const call = read.slice(0, read.length - close.length).includes('(');
        if (call) return close ? `§${name}§` : read;
        return `§${name}§${close}`;
      }),
    code,
  )
    .replace(
      /(?<=[{,]\s{0,20})(["'])([\w-]{1,80})\1(?=\s{0,9}:)/g,
      (_, _quote, key) => key.replaceAll('-', '_'),
    )
    .replace(/(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g, (_, _quote, text) =>
      text ? '"x"' : '""',
    )
    .replace(/(?<=[\w§])\?\.trim\(\)/g, '')
    .replace(/(?<=[\w§])!(?!=)|\s{1,9}as\s+string\b/g, '')
    .replace(/\s{0,9}(?:\?\?|\|\||\bor\b)\s*""/g, '');

/** The call that starts `code`, through the end of its arguments: `new Client(…)`, `require('client')(…)`. */
function callAt(code: string) {
  let open = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === '(') open++;
    else if (code[i] === ')' && --open <= 0 && code[i + 1] !== '(')
      return code.slice(0, i + 1);
  }
  return code;
}

/** `text` from the bracket at `start` through the one that closes it, as far as a destructuring goes. */
function enclosed(text: string, start: number) {
  let open = 0;
  const end = Math.min(text.length, start + MAX_LINE);
  for (let i = start; i < end; i++) {
    if (/[{[]/.test(text[i]!)) open++;
    else if (/[}\]]/.test(text[i]!) && --open === 0)
      return text.slice(start, i);
  }
  return text.slice(start, end);
}

/** The value a statement gives, up to where it ends. */
const alone = (value: string) => plain(value).split(/[;,]/)[0]!.trim();

/** A line that gives a variable of the app's own its value: group 1 is the variable, group 2 the value. */
const DECLARATION =
  /^\s*(?:export\s+)?(?:(?:const|let|var)\s+)?([A-Za-z_]\w*)\s*(?::[^=]+)?=(?![=>])(.*)/;

/** Parentheses, with what makes them a condition's (group 1) or a function's parameters (groups 2 and 4). */
const PARAMETERS =
  /(\b(?:if|while|switch)\s*)?(\b(?:def|function)(?:\s+\w+)?\s*)?\(([^()]*)\)(\s*(?::[^=(){}]{0,80})?(?:=>|\{))?/g;

/**
 * The app's own variables that hold an environment variable, by name: those the file binds once, to a read of one and
 * nothing else. A name it binds again, or gives a parameter, can be another value where it is used.
 */
function heldVariables(code: string[]): Map<string, string> {
  const bound = new Map<string, string[]>();
  const bind = (variable: string, name = '') =>
    bound.set(variable, [...(bound.get(variable) ?? []).slice(0, 1), name]);
  for (const line of code) {
    const [, variable, value] = DECLARATION.exec(line) ?? [];
    if (variable) bind(variable, HELD.exec(alone(value!))?.[1]);
  }
  const text = code.join('\n');
  const lists = ENV_LISTS.flatMap((list) => [...text.matchAll(list)]);
  for (const [, entries] of lists)
    for (const entry of entries!.split(',')) {
      const [, name, alias, otherwise = ''] =
        /^\s*(\w+)(?:\s*(?::|\bas\b)\s*(\w+))?\s*(?:=([\s\S]*))?/.exec(entry) ??
        [];
      if (name)
        bind(
          alias ?? name,
          /^(?:""|'')?$/.test(otherwise.trim()) ? name : undefined,
        );
    }
  // Every name in any other destructuring can be bound by it.
  const environment = new Set(lists.map(({ index }) => index));
  for (const { index, 0: opening } of text.matchAll(
    /\b(?:const|let|var)\s*[{[]/g,
  )) {
    const start = index + opening.length - 1;
    if (environment.has(start)) continue;
    for (const [name] of enclosed(text, start).matchAll(/\w+/g)) bind(name);
  }
  for (const [, condition, named, parameters, body] of text.matchAll(
    PARAMETERS,
  ))
    if (!condition && (named || body))
      for (const [parameter] of parameters!.matchAll(/\w+/g)) bind(parameter);
  for (const [, parameter] of text.matchAll(/\b(\w{1,80})\s*=>/g))
    bind(parameter!);
  return new Map(
    [...bound].flatMap(([variable, names]) =>
      names.length === 1 && names[0] ? [[variable, names[0]]] : [],
    ),
  );
}

/**
 * The values a call is given, each with its name when it has one, leaving out those of the calls inside it. `nested`
 * are those an option of its own holds: `{ auth: { storageKey } }`. `boxed` are those in any object.
 */
function givenValues(call: string) {
  const values: {
    label: string;
    value: string;
    nested: boolean;
    boxed: boolean;
  }[] = [];
  let depth = 0;
  let start = 0;
  // A call of what another call returned is given its own arguments: `require("client")(key)`.
  for (let i = 0; i < call.length; i++) {
    if (call[i] === '(' && depth++ === 0) start = i + 1;
    else if (call[i] === ')') depth--;
  }
  let inner = 0;
  let objects = 0;
  let before = '';
  for (const token of call.slice(start).split(/([,()[\]{}])/)) {
    if (/^[([{]$/.test(token)) {
      if (inner || (token !== '{' && /[\w$\])]\s*$/.test(before))) inner++;
      else objects++;
    } else if (/^[)\]}]$/.test(token)) {
      if (inner) inner--;
      else objects--;
    } else if (!inner && token !== ',') {
      const [, label = '', value = ''] =
        /^\s*(?:(?:([\w$]+)|"x")\s*[:=](?![=>]))?([\s\S]*)/.exec(token) ?? [];
      const own = value.split(';')[0]!.trim();
      if (own)
        values.push({
          label,
          value: own,
          nested: objects > 1,
          boxed: objects > 0,
        });
    }
    before = token;
  }
  return values;
}

/**
 * The environment variables that can be the value missing at `at`, read in the change's own file. When the error read a
 * property off undefined, it is the variable it read that property from. Otherwise it is one of the kind the error
 * names, passed whole to the call it was thrown at (`new Client(process.env.API_KEY)`) or through a variable that holds
 * nothing else (`heldVariables`). When the call is also given another value of that kind, or an empty one, the error can
 * be about that, so there is none.
 */
function namesReadAt(change: string, at: MissingAt): string[] {
  const file = diffFiles(change).find(({ path }) => path === at.path);
  if (!file) return [];
  const hunks = file.hunks.map((hunk) => {
    const established = establishedLines(at.path, hunk);
    return commentFreeLines(at.path, established).map(({ text }, i) => ({
      text: text.slice(0, MAX_LINE),
      line: established[i]!.newLine,
    }));
  });
  // A diff's lines are numbered from zero, a stack's from one.
  const isAt = ({ line }: { line?: number }) => line === at.line - 1;
  const hunk = hunks.find((lines) => lines.some(isAt));
  if (!hunk) return [];
  const start = hunk.findIndex(isAt);
  const line = hunk[start]!.text;
  const held = heldVariables(hunks.flat().map(({ text }) => text));
  const nameOf = (value: string) => HELD.exec(value)?.[1] ?? held.get(value);
  if (at.property) {
    const [read = '', ...others] = plain(line).split(
      new RegExp(String.raw`\.${at.property}\b`),
    );
    const value = /(?:^|[^\w$.?§])(§\w+§|[A-Za-z_]\w*)$/.exec(read)?.[1];
    const name = value && !others[1] ? nameOf(value) : undefined;
    return name && others.length === 1 ? [name] : [];
  }
  // The app's own check failed there, which can be about any value.
  if (/\b(?:throw|raise|Error)\b/.test(line)) return [];
  const lines = [
    line.slice(at.column ? at.column - 1 : 0),
    ...hunk.slice(start + 1, start + MAX_CALL_LINES).map(({ text }) => text),
  ];
  const found: { name?: string; kinds: Kind[]; nested: boolean }[] = [];
  let unknown = false;
  const values = givenValues(callAt(plain(lines.join('\n'))));
  // A call can lack several values for being given one object instead of them, which reads the same.
  if (at.wanted && values.every(({ boxed }) => boxed)) return [];
  for (const { label, value, nested, boxed } of values) {
    const name = nameOf(value);
    const empty = /^(?:""|undefined|null|None|nil)$/.test(value);
    const literal = /^(?:"x"|true|false|True|False|[\d.]+)$/.test(value);
    if (name) found.push({ name, kinds: kindsIn(`${label} ${name}`), nested });
    // A string given by its place can be any of the values.
    else if (value === '"x"')
      found.push({
        kinds: boxed || label ? kindsIn(label) : KIND_NAMES,
        nested,
      });
    else if (
      (empty && !label) ||
      (!literal &&
        kindsIn(`${label} ${value.replace(/^[\s\S]*\./, '')}`).some((kind) =>
          at.kinds?.includes(kind),
        ))
    )
      return [];
    else if (!literal && !empty && !label) unknown = true;
  }
  // An argument that can't be read is likelier what is missing than an option of an option.
  const given = found.filter(({ nested }) => !(nested && unknown));
  // An error that wants two values can be about one the call wasn't given, which no key would fix.
  if (
    at.wanted &&
    !eachHasOwn(
      at.wanted,
      given.map(({ kinds }) => kinds),
    )
  )
    return [];
  return given.flatMap(({ name, kinds }) =>
    name && kinds.some((kind) => at.kinds?.includes(kind)) ? [name] : [],
  );
}

/**
 * Whether a failed check hit a credential wall: its failing step named a missing variable that a line the run's
 * change adds reads from the environment or assigns in a dotenv file (`referencedNames`), or said a value was missing
 * at each call it says so of, which the change gives such a variable (`namesReadAt`), or its proxy saw a 401 or 403 from one of the tool's
 * brand domains. A name the change only mentions (in prose, a comment or docstring, or as
 * an identifier), or names only on a removed line, in context or in a file header, is no reference, since the change
 * did not introduce it. Neither clear is a plain failure, so a broken build is never hidden as Unmeasured.
 */
export function isCredentialWall(input: {
  missing: readonly Missing[];
  change: string;
  refused: readonly { host: string; status: number }[];
  brandDomains: readonly string[];
}): boolean {
  if (input.missing.length) {
    const referenced = referencedNames(input.change);
    const isReferenced = (one: Missing) =>
      ('at' in one ? namesReadAt(input.change, one.at) : one.names).some(
        (name) => referenced.has(name),
      );
    if (input.missing.every(isReferenced)) return true;
  }
  return input.refused.some(
    ({ host, status }) =>
      (status === 401 || status === 403) &&
      input.brandDomains.some((domain) => onDomain(host.toLowerCase(), domain)),
  );
}
