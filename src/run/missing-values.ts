/**
 * ABOUTME: What a failed step's output says was missing: the environment variables its error names (`missingValues`,
 * `missingEnvironmentNames`), or the line of the app it was thrown at and the kind of value it lacked, with no rule per
 * vendor. Whether the run's change needs what was missing is `isCredentialWall`'s to say.
 */
/** An environment variable's name as runtimes print it. */
const NAME = String.raw`[A-Z][A-Z0-9_]{2,}`;

/** A variable named in a message. */
const MESSAGE_NAME = /\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g;

/** What a message names a variable as, beside its name. */
const CREDENTIAL = String.raw`(?:environment variable|env var|api[ _-]?key|secret|token)`;

/** Words that say a named variable has no value, read only right beside its name. */
const LACKS = String.raw`(?:missing|not set|isn't set|not defined|undefined|empty|required|no value|unset|(?:must|needs to|has to) be (?:configured|defined|provided|set)|not provided|not configured)`;

/** A name as a message prints it: bare, quoted, or as the process.env expression that read it. */
const QUOTED_NAME = String.raw`['"\x60]?(?:process\.env\.)?(${NAME})['"\x60]?`;

/**
 * What can lead an error's label at the start of its line: a marker such as `⨯`, `Uncaught`, and the `[cause]:` Node
 * prints before the error another was thrown for.
 */
const LABEL_LEAD = String.raw`^\s*(?:[^\w\s]{1,2}\s+)?(?:\[cause\]:\s+)?(?:Uncaught\s+)?`;

/** An error's label: `Error:`, `TypeError:`, `Error [CODE]:`, `error:`, `fatal:`. */
const LABEL = String.raw`(?:[\w.]*(?:Error|Exception)|error|ERROR|fatal|FATAL)(?:\s*\[[^\]]*\])?:`;

/** Where an error's message opens: after its label, or after the file, line and method Ruby prints first. */
const OPENING = String.raw`(?:${LABEL_LEAD}(?![\w.]*ReferenceError)${LABEL}|^\S+:\d+:in [\x60'][^']*':)\s*`;

/** Where a clause ends: at punctuation, at the class Ruby prints after a message, or with the line. */
const CLAUSE_END = String.raw`\s*(?:[.!;:,(]|$)`;

/** Where a variable is read from, as a message says it: `from the environment`, `in your .env.local file`. */
const FROM_ENVIRONMENT = String.raw`(?:to|in|inside|from)\s+(?:the\s+|your\s+)?(?:env|environment|\S{0,20}\.env)\b`;

/** What a missing variable is for: `required to send email`, but not `required to be a URL`, which is about its value. */
const PURPOSE = String.raw`(?:for|to|when)\s+(?!(?:be|begin|contain|end|have|include|match|start)\b)\w`;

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
    String.raw`${OPENING}${QUOTED_NAME}\s+(?:is\s+|was\s+)?${LACKS}(?:\s+${FROM_ENVIRONMENT}|\s+${PURPOSE}|${CLAUSE_END})`,
    'i',
  ),
];

/** What a message tells its reader to do once a variable is set: `Set X and restart the server`. */
const THEN = String.raw`(?:re-?run|redeploy|restart|try)\b`;

/** One name or several: `X`, `X or Y`, `X, Y and Z`. */
const NAMES = String.raw`${QUOTED_NAME}(?:(?:\s*[,/]\s*(?:and\s+|or\s+)?|\s+(?:and|or)\s+(?!${THEN}))${QUOTED_NAME}){0,9}`;

/** Where a message that names variables ends or turns to where they are read from, what they are for, or advice. */
const NAMES_END = String.raw`(?:\s+(?:${CREDENTIAL}s?\b|${FROM_ENVIRONMENT}|${PURPOSE}|and\s+${THEN}|to be (?:defined|set)\b|(?:before|found|provided)\b|[-–—]\s)|${CLAUSE_END})`;

/** Where such a message opens, after a short label of the app's own: `[tool] `, `Startup failed: `. */
const NAMES_LEAD = String.raw`${OPENING}(?:[^.!?]{0,40}[:\]]\s+)?`;

/**
 * Messages that say variables are missing, or tell their reader to set them, in the ways people write a check of their
 * own: `Missing X`, `X and Y are required`, `Please define X in .env.local`, `Environment variable not found: X`. The
 * names can be anything's (`Missing PRIMARY_KEY`), so they count only for a change that reads them from the environment.
 * Group 1 is the names.
 */
const ASKED_NAMES = [
  String.raw`(?:you\s+(?:must|need\s+to)\s+|please\s+)?(?:add|configure|define|expected|export|missing|no|provide|set)\s+(?:(?:a|the|your|required)\s+){0,2}(?:${CREDENTIAL}s?:?\s+)?(${NAMES})${NAMES_END}`,
  String.raw`(?:the\s+)?(${NAMES})(?:\s+${CREDENTIAL}s?)?\s+(?:(?:are|is|was|were)\s+)?(?:${LACKS}|not\s+found|(?:can't|cannot|must\s+not)\s+be\s+empty)${NAMES_END}`,
  String.raw`${CREDENTIAL}s?\s+(?:(?:are|is)\s+)?(?:missing|not\s+(?:defined|found|provided|set)|required):?\s+(${NAMES})${NAMES_END}`,
].map((form) => new RegExp(NAMES_LEAD + form, 'i'));

/**
 * Everything a list of `NAMES` says is missing, whatever it is, so one that isn't an environment variable is held
 * against the change like the rest: `TOOL_API_KEY and priceId`. What the app does next is no name:
 * `Missing TOOL_API_KEY, exiting`.
 */
const membersOf = (names: string) =>
  names
    .replace(/,\s*(?:abort|exit|quit|stopp)ing$/i, '')
    .split(/\s*[,/]\s*(?:(?:and|or)\s+)?|\s+(?:and|or)\s+/i)
    .map((member) => member.replace(/^\W*(?:process\.env\.)?|\W+$/g, ''));

/** The variables a message offers as alternatives: ``set the `X` or `Y` environment variable``. */
const ALTERNATIVES = new RegExp(
  String.raw`\b(?:define|provide|set)\s+(?:the\s+)?(${QUOTED_NAME}(?:(?:,|,?\s+or)\s+${QUOTED_NAME})+)\s+(?:environment variable|env var)`,
);

/** Words that say a value is missing, whatever they call it: `Missing API key`, `supabaseUrl is required.` */
const LACKS_VALUE =
  /\b(?:missing|required|not provided|not set|must be (?:provided|set))\b/i;

/** What a missing value is called, in an error's words and in an app's names for it. */
const KINDS = {
  key: /key/,
  token: /token/,
  secret: /secret/,
  password: /password/,
  address: /url|uri|dsn|host|endpoint|connection/,
  id: /id/,
} as const;
export type Kind = keyof typeof KINDS;
export const KIND_NAMES = Object.keys(KINDS) as Kind[];

/** `text` with the words inside its names apart: `supabaseUrl`, `TOOL_SECRET_KEY`. */
const spaced = (text: string) =>
  text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replaceAll('_', ' ');

const ANY_KIND = Object.values(KINDS)
  .map(({ source }) => source)
  .join('|');

/** Two kinds of value a message says are both missing: `URL and API key are required`. */
const BOTH = new RegExp(
  `(${ANY_KIND})s?\\s+and\\s+(?:\\w+\\s+){0,3}(?!\\1)(?:${ANY_KIND})s?\\b`,
  'i',
);

/** What a phrase calls one value, whose last word is its kind: `secret key`, `access key id`. */
const VALUE_NAME = new RegExp(
  `(?:\\b(?:${ANY_KIND})s?\\s+){0,4}(?:${ANY_KIND})s?\\b`,
  'i',
);

/** The kinds of value `text` speaks of: `supabaseUrl`, `API key` and `TOOL_SECRET_KEY` each end a word on theirs. */
export function kindsIn(text: string): Kind[] {
  const words = spaced(text);
  if (/\bcredentials?\b/i.test(words))
    return ['key', 'token', 'secret', 'password'];
  return KIND_NAMES.filter((kind) =>
    new RegExp(
      `${kind === 'id' ? '\\b' : ''}(?:${KINDS[kind].source})s?\\b`,
      'i',
    ).test(words),
  );
}

/** The kind of each value an error says it lacks all of: an address and a key for `URL and API key are required`. */
function wantedKinds(error: string): Kind[] {
  const sentence = spaced(error)
    .split(/[.!?](?:\s|$)/)
    .find((text) => BOTH.test(text));
  return (sentence?.split(/,|\band\b/) ?? []).flatMap((phrase) => {
    const last = VALUE_NAME.exec(phrase)?.[0].split(/\s+/).at(-1);
    return last ? kindsIn(last).slice(0, 1) : [];
  });
}

/** Whether an error message says a value is missing. A call written with too few arguments lacks no value. */
const lacksValue = (error: string) =>
  !/\bargument/i.test(error) &&
  (LACKS_VALUE.test(error) ||
    (/\b(?:no|neither)\b/i.test(error) && /\bprovided\b/i.test(error)));

/** An error in the code itself, which no value would fix. */
const CODE_ERROR = /\b(?:Reference|Syntax)Error\b/;

/** A process.env read at the end of the text before V8's caret: `process.env.NAME.` or `process.env['NAME']?.`. */
const NODE_ENV_READ = new RegExp(
  String.raw`process\.env(?:\.(${NAME})|\[['"](${NAME})['"]\])\??\.\s*$`,
);

/** A variable the output names as missing, at the line of the error that names it. */
interface MissingRead {
  at: number;
  name: string;
  /** From a form that can name anything (`ASKED_NAMES`), where the error lacks each it names rather than any. */
  asked?: boolean;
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

/** A Python traceback's frame: its file and line. */
const PYTHON_FRAME = /^\s*File "([^"]+)", line (\d+)/;
const PYTHON_ENVIRON_FRAME =
  /^\s*File "(?:<frozen os>|[^"]*\/os\.py)", line \d+, in __getitem__\s*$/;
const PYTHON_KEY_ERROR = new RegExp(`^KeyError: '(${NAME})'\\s*$`);

/**
 * Python's KeyError from os.environ: the traceback's last frame is the os mapping's __getitem__ (`<frozen os>`, or
 * os.py) and the frame that called it subscripts environ with the key the error reports. A KeyError from any other
 * mapping names none, whatever else in the traceback mentions os.environ.
 */
function pythonEnvReads(lines: string[]) {
  const reads: MissingRead[] = [];
  let caller = -1;
  let last = -1;
  for (const [i, line] of lines.entries()) {
    if (PYTHON_FRAME.test(line)) [caller, last] = [last, i];
    const name = PYTHON_KEY_ERROR.exec(line)?.[1];
    if (!name) continue;
    if (caller >= 0 && PYTHON_ENVIRON_FRAME.test(lines[last]!)) {
      const called = lines.slice(caller + 1, last).join('\n');
      if (new RegExp(`environ\\[\\s*['"]${name}['"]\\s*\\]`).test(called))
        reads.push({ at: i, name });
    }
    // Another error's frames are not this one's.
    [caller, last] = [-1, -1];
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

/**
 * An error that only says which page's build failed. Next.js prints it after the error that failed the page, as the
 * build's own last error.
 */
const RESTATED = /\bFailed to collect (?:configuration|page data) for\b/;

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

/** Where the app is in its sandbox. */
const APP_ROOT = '/work/app/';

/** Where a stack puts code the app installed, built or runs on, whose lines aren't the app's. */
const LIBRARY = /(?:^|\/)(?:node_modules|site-packages|\.next)\/|^[</[]|^node:/;

/** A stack frame's file, line and column, as JavaScript runtimes, Python and Ruby print one. */
const JS_FRAME =
  /^\s+at (?:.*?\s\()?(?:file:\/\/)?([^\s"]+?):(\d+):(\d+)\)?\s*$/;
const RUBY_FRAME = /^\s*(?:from )?([^\s:]+):(\d+):in /;

/** The app's own line an error was thrown at, and the property it read off undefined when that is the error. */
export interface MissingAt {
  /** From the app's root. */
  path: string;
  line: number;
  column?: number;
  property?: string;
  /** What the error calls the value it lacks, when it read no property. */
  kinds?: Kind[];
  /** The kind of each value it lacks, when it lacks several rather than any of them. */
  wanted?: Kind[];
}

/** What one error lacked: a variable it names, or any of those it offers, or the line it was thrown at. */
export type Missing = { names: string[] } | { at: MissingAt };

/** The app's own line nearest to where the error at `at` was thrown: Python's last frame, any other's first. */
function thrownAt(lines: string[], at: number): MissingAt | null {
  const after = lines.slice(at + 1);
  const end = after.findIndex((line) => ERROR_MESSAGE.test(line));
  const traceback = lines.findLastIndex(
    (line, i) => i < at && line.startsWith('Traceback'),
  );
  const frames = [
    ...[lines[at]!, ...(end < 0 ? after : after.slice(0, end))].map(
      (line) => JS_FRAME.exec(line) ?? RUBY_FRAME.exec(line),
    ),
    ...(traceback < 0 ? [] : lines.slice(traceback, at))
      .map((line) => PYTHON_FRAME.exec(line))
      .reverse(),
  ];
  for (const frame of frames) {
    const path = frame?.[1]!.replace(APP_ROOT, '');
    if (!frame || !path || LIBRARY.test(path)) continue;
    return {
      path,
      line: Number(frame[2]),
      ...(frame[3] ? { column: Number(frame[3]) } : {}),
    };
  }
  return null;
}

/** More pages than a build fails on at once: each of its workers stops at the first. */
const MAX_STOPS = 20;

/** More values than one call is told it lacks. */
const MAX_WANTED = 6;

/** The longest part of a line that is read. No message, frame or call is longer, and a sandbox can write any line. */
export const MAX_LINE = 2000;

/**
 * What a failed step's output shows was missing, only from the errors it failed on: its last, and each a Next.js build
 * prints for a page (`RESTATED`), since one page's missing key hides nothing about another's. When any of them lacks no
 * value, nothing is shown.
 *
 * `missingNames` are the environment variables that error names as missing or empty, and only where it itself is the
 * environment read: Node reading a property of an unset process.env value, Python's KeyError raised by os.environ on
 * that key, Ruby's ENV.fetch naming the key, or an error message naming one variable in a form that binds a word saying
 * it has no value to that name (`LACKING_NAME`, `ASKED_NAMES`), or offering several to set (`ALTERNATIVES`), and nothing
 * saying it is not needed. Anything less certain names none, so the check reads `failed` and a broken build is never hidden as
 * Unmeasured: a warning or notice about an unset variable, a missing variable caught before another error, a message
 * naming two variables, or one whose credential word is about something else names none. A type error about a possibly
 * undefined variable names none: the value was never read.
 *
 * `missing` has what each of those errors lacked, since every one must be for a missing key. It has the app's line an
 * error was thrown at when that error says a value is missing without naming a variable, as a library does for the key
 * it was passed (`Missing API key`), or read a string's property off undefined. A line shows nothing until the change
 * is found to pass that call an environment variable (`isCredentialWall`).
 */
export function missingValues(output: string): {
  missingNames: string[];
  missing: Missing[];
} {
  const { reads, lines, stops } = readMissing(output);
  const missing = new Map<string, Missing>();
  const none = { missingNames: [], missing: [] };
  if (stops.length > MAX_STOPS) return none;
  for (const stop of stops) {
    const named = reads.filter((read) => read.at === stop);
    const at = named.length ? null : missingAt(lines, stop);
    if (!named.length && !at) return none;
    const names = [...new Set(named.map(({ name }) => name))];
    const lacked: Missing[] = at
      ? [{ at }]
      : named.every(({ asked }) => asked)
        ? names.map((name) => ({ names: [name] }))
        : [{ names }];
    for (const one of lacked) missing.set(JSON.stringify(one), one);
  }
  const all = [...missing.values()];
  return {
    missingNames: [
      ...new Set(all.flatMap((one) => ('names' in one ? one.names : []))),
    ],
    missing: all,
  };
}

/**
 * The environment variables a failed command's output names as missing or empty, for a reader with no change to hold a
 * name against: only in the forms that say it is one or say it is not set.
 */
export function missingEnvironmentNames(output: string) {
  const { reads, stops } = readMissing(output);
  return [
    ...new Set(
      reads.flatMap(({ at, name, asked }) =>
        asked || at !== stops.at(-1) ? [] : [name],
      ),
    ),
  ];
}

function readMissing(output: string) {
  const lines = output
    .split('\n')
    .map((line) => line.slice(0, MAX_LINE).replace(/\r$/, ''));
  const reads = [...nodeEnvReads(lines), ...pythonEnvReads(lines)];
  const stops: number[] = [];
  let last = -1;
  let page = false;
  for (const [i, line] of lines.entries()) {
    const fetched = new RegExp(
      `in [\`']ENV\\.fetch': key not found: "(${NAME})" \\(KeyError\\)`,
    ).exec(line);
    if (fetched) reads.push({ at: i, name: fetched[1]! });
    if (RESTATED.test(line)) {
      page = true;
      continue;
    }
    const error = ERROR_MESSAGE.test(line);
    if (error || BUILD_ERROR.test(line)) {
      last = i;
      if (page) stops.push(i);
      page = false;
    }
    // Source lines a runtime echoes are code, not a message: a read like `process.env.SESSION_SECRET || "not
    // configured"` beside an unrelated error names nothing.
    if (!error || isSourceEcho(lines, i) || NOT_NEEDED.test(line)) continue;
    const named = new Set([...line.matchAll(MESSAGE_NAME)].map((m) => m[1]!));
    const offered = lacksValue(line) && ALTERNATIVES.exec(line)?.[1];
    if (offered)
      for (const [, name] of offered.matchAll(MESSAGE_NAME))
        reads.push({ at: i, name: name! });
    const asked = ASKED_NAMES.flatMap(
      (form) => form.exec(line)?.[1] ?? [],
    ).find((names) => names.search(MESSAGE_NAME) >= 0);
    const members = asked ? membersOf(asked) : [];
    const [only = ''] = named.size === 1 && members.length < 2 ? named : [];
    if (only && LACKING_NAME.some((form) => form.exec(line)?.[1] === only)) {
      reads.push({ at: i, name: only });
      continue;
    }
    for (const name of members) reads.push({ at: i, name, asked: true });
  }
  if (last >= 0 && stops.at(-1) !== last) stops.push(last);
  return { reads, lines, stops };
}

function missingAt(lines: string[], last: number): MissingAt | null {
  const error = lines[last];
  if (
    !error ||
    !ERROR_MESSAGE.test(error) ||
    CODE_ERROR.test(error) ||
    NOT_NEEDED.test(error)
  )
    return null;
  const property =
    /TypeError: Cannot read propert(?:y|ies) of undefined \(reading '([^']+)'\)/.exec(
      error,
    )?.[1];
  const noUrl =
    /TypeError(?: \[[^\]]*\])?: Invalid URL\s*$/.test(error) &&
    lines.slice(last).some((line) => /^\s*input: 'undefined'/.test(line));
  // An environment variable is a string, so nothing else's property was read off one.
  if (property ? !(property in String.prototype) : !noUrl && !lacksValue(error))
    return null;
  const kinds = property ? [] : kindsIn(error);
  if (!property && !kinds.length) return null;
  const wanted = property ? [] : wantedKinds(error).slice(0, MAX_WANTED);
  const at = thrownAt(lines, last);
  return (
    at && {
      ...at,
      ...(property
        ? { property }
        : { kinds, ...(wanted.length ? { wanted } : {}) }),
    }
  );
}

/** What a phase's failing step lacked, read from that step's own output. */
export interface FailingStep {
  missingNames: string[];
  /** What each error the step stopped on lacked. A step read before this was kept has only the names. */
  missing?: Missing[];
  incomplete: boolean;
}
