/**
 * ABOUTME: Scrubs a run's trace text on the server before it is broadcast or stored: first the
 * run's own secrets exactly (and their encoded forms), then credential-bearing structures,
 * then the pinned gitleaks signatures and the model proxy's token shape. Artifacts a reader
 * still parses (a diff, a transcript's token counts) take the value-based rules only.
 */
import { RE2JS } from 're2js';

import { keepLabelledSentences, restoreLabels } from './labelled-sentences';
import { redactModelProxyTokens } from './model-proxy-token';
import {
  holdsMark,
  isWrittenOnce,
  keepPackageVersions,
  packageVersions,
  restoreSeparators,
} from './package-versions';
import {
  literalEnd,
  maskDatabasePasswords,
  optionValueEnd,
} from './quoted-values';
import {
  maskCookieArgument,
  maskSessionFields,
  maskSessionText,
} from './session-values';
import {
  fieldPattern,
  mask,
  redactCredentialValues,
  sensitive,
  validator,
} from './trace-credentials';
import { GITLEAKS_RULES } from './trace-rules.generated';
import { traceJson, traceString } from './trace-text';

type Signature = (typeof GITLEAKS_RULES)[number] & {
  pattern: RE2JS;
  head: RegExp | null;
};
let compiledSignatures: Signature[] | undefined;

/** What a rule that reads a named field expects between the name and its value. */
const FIELD_OPERATOR = String.raw`(?:=|>|:{1,3}=|\|\||:|=>|\?=|,)`;

/** Right after a line's start, or after its `export`. */
const LINE_OPENS = /(?<=(?:^|\n)[ \t]*(?:export[ \t]+)?)/y;

/** Whether a rule is several alternatives, any of which matches alone, rather than one with alternatives inside it. */
function hasAlternatives(regex: string): boolean {
  // Without its escapes and character classes, every bracket left is a group's.
  let outside = regex.replace(/\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]/g, '');
  while (/\([^()]*\)/.test(outside))
    outside = outside.replace(/\([^()]*\)/g, '');
  return outside.includes('|');
}

/** What the other alternative of a rule starts with, where it matches a token with no field before it. */
const STANDALONE_TOKENS: Record<string, string> = {
  'atlassian-api-token': 'ATATT3',
};

/**
 * What every match of a rule that reads a named field holds: the start of the rule, up to its operator, or the start
 * of a token the rule also matches alone. A text without either needs no pass of the rule. RE2JS takes most of a second
 * per MiB of base64 on each such rule, and base64 that size holds most short vendor names by chance. Null for any other
 * rule, and for one with an alternative `STANDALONE_TOKENS` doesn't list, which always runs.
 */
export function fieldHead({ id, regex }: { id: string; regex: string }) {
  const operator = regex.indexOf(FIELD_OPERATOR);
  if (operator < 0) return null;
  const standalone = STANDALONE_TOKENS[id];
  if (hasAlternatives(regex) && !standalone) return null;
  const head = regex
    .slice(0, operator + FIELD_OPERATOR.length)
    // What may come before the name may also be nothing.
    .replaceAll(String.raw`[\w.-]{0,50}?`, '')
    // Any case, which only adds matches.
    .replace(/^\(\?i\)/, '')
    .replaceAll(/\(\?-?i:/g, '(?:');
  return new RegExp(standalone ? `${head}|${standalone}` : head, 'iu');
}

/**
 * The gitleaks rules, compiled on first use: compiling all of them takes tens of
 * milliseconds, which every importer of this package would otherwise pay at load.
 */
const credentialSignatures = () =>
  (compiledSignatures ??= GITLEAKS_RULES.map((rule) => ({
    ...rule,
    pattern: RE2JS.compile(rule.regex),
    head: fieldHead(rule),
  })));

/**
 * The run's secret values: provider keys, the proxy token and any other value the runner
 * dispatched to the sandbox. Values under eight characters are ignored, as main's redactor does.
 */
export type TraceSecrets = Record<string, string | null | undefined>;

const databaseBinary = /(?:^|\/)(?:mysql\w*|mariadb[\w-]*)$/;

/**
 * Written `{24}` then `*`, not `{24,}`: V8 keeps a stack entry for each character that `{24,}`, or a repeated group,
 * takes, and throws on a run of a few million. It keeps none for a repeated character class.
 */
const base64Run = /[A-Za-z0-9+/_-]{24}[A-Za-z0-9+/_-]*={0,2}/g;
const proxyTokenShape = /apm1\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/;

/**
 * A JSON web token anywhere in a text, after `$1`, what runs into its start. The pinned signature needs a quote, space
 * or line end after one, so it misses a URL's. The lookahead finds the token's end first, from the start of a run of
 * its characters only, so a run that repeats a token's start is read once, not once from each.
 */
const webToken =
  /(?<![\w-])(?=[\w-]+\.eyJ[\w-]{10}[\w-]*\.)([\w-]*?)\beyJ[\w-]{10}[\w-]*\.eyJ[\w-]{10}[\w-]*\.[\w-]*/g;

/**
 * Masks a base64 or base64url run that decodes to text holding a model proxy token, for a
 * caller that cannot supply the exact token (a release reading a run's sandbox).
 */
function redactEncodedProxyTokens(text: string) {
  return text.replace(base64Run, (run) =>
    proxyTokenShape.test(Buffer.from(run, 'base64').toString('latin1'))
      ? mask(run)
      : run,
  );
}

/**
 * The characters of a value's base64 and base64url encodings that do not depend on what
 * surrounds it, at each of the three byte alignments it can sit at inside a longer encoded
 * text. A secret printed base64-encoded, alone or within other bytes, holds one of these.
 */
function alignedBase64(value: string): string[] {
  const bytes = Buffer.from(value);
  return [0, 1, 2].flatMap((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]);
    const start = Math.ceil((offset * 8) / 6);
    const end = Math.floor(((offset + bytes.length) * 8) / 6);
    return [
      encoded.toString('base64').slice(start, end),
      encoded.toString('base64url').slice(start, end),
    ];
  });
}

const base64Char = /[A-Za-z0-9+/_=-]/;
/** A run of base64 characters, possibly broken by whitespace (wrapped at 76 columns, say). */
const wrappedBase64Run = /[A-Za-z0-9+/_-][A-Za-z0-9+/_=\s-]*[A-Za-z0-9+/_=-]/g;

/**
 * Masks every span of `text` that holds one of `cores` once the whitespace inside a base64
 * run is removed, mapping each match back to the original characters it covers.
 */
function redactWrappedBase64(text: string, cores: readonly string[]) {
  if (!cores.length) return text;
  const shortest = cores.at(-1)!.length;
  return text.replace(wrappedBase64Run, (run) => {
    if (run.length < shortest) return run;
    // Whitespace is the only thing in a run besides base64 characters.
    const compact = run.replace(/[\t-\r ]/g, '');
    const held = cores.filter((core) => compact.includes(core));
    if (!held.length) return run;
    /** Where each character of `compact` sits in `run`. */
    const at = new Uint32Array(compact.length);
    for (let i = 0, kept = 0; i < run.length; i++)
      if (run.charCodeAt(i) > 32) at[kept++] = i;
    const spans: [number, number][] = [];
    for (const core of held) {
      let covered = 0;
      for (
        let found = compact.indexOf(core);
        found >= 0;
        found = compact.indexOf(core, found + core.length)
      ) {
        // Out to the encoded word's ends, so no part of the blob stays decodable.
        let start = at[found]!;
        let stop = at[found + core.length - 1]! + 1;
        if (stop <= covered) continue;
        while (start > 0 && base64Char.test(run[start - 1]!)) start--;
        while (stop < run.length && base64Char.test(run[stop]!)) stop++;
        spans.push([start, stop]);
        covered = stop;
      }
    }
    spans.sort((a, b) => a[0] - b[0]);
    let out = '';
    let end = 0;
    for (const [start, stop] of spans) {
      if (stop <= end) continue;
      const from = Math.max(start, end);
      out += run.slice(end, from) + mask(run.slice(from, stop));
      end = stop;
    }
    return out + run.slice(end);
  });
}

/** Masks every PEM private key block, to its end or the end of the text. */
function maskPrivateKeys(text: string) {
  return text.replace(
    /-----BEGIN ([A-Z ]*PRIVATE KEY(?: BLOCK)?)-----[\s\S]*?(?:-----END \1-----|$)/g,
    (match) => mask(match),
  );
}

/**
 * Masks every PEM private key block in one bounded text (a JSON string's content, or the lines
 * between JSON lines): to its END marker, of any label (documentation elides `BEGIN RSA … END
 * DSA`), or, for a key cut short (`head -n 20 key.pem`), to the first blank line or the end of
 * that text, never further.
 */
function maskBoundedPrivateKeys(text: string) {
  return text.replace(
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|(?=\n[ \t]*\n)|$)/g,
    (match) => mask(match),
  );
}

/** Whether two JSON values have the same keys, in the same order, and the same kinds of value. */
function sameShape(one: unknown, other: unknown): boolean {
  // A list of what is left, not recursion: JSON nests as deep as its text is long.
  const left: [unknown, unknown][] = [[one, other]];
  for (let pair = left.pop(); pair; pair = left.pop()) {
    const [a, b] = pair;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') {
      if (typeof a !== typeof b || (a === null) !== (b === null)) return false;
      continue;
    }
    const keys = Object.keys(a);
    const others = Object.keys(b);
    if (
      Array.isArray(a) !== Array.isArray(b) ||
      keys.length !== others.length ||
      keys.some((key, i) => key !== others[i])
    )
      return false;
    for (const key of keys)
      left.push([
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
      ]);
  }
  return true;
}

function parsed(line: string): { value: unknown } | null {
  const start = line.trimStart()[0];
  if (start !== '{' && start !== '[') return null;
  try {
    return { value: JSON.parse(line) };
  } catch {
    return null;
  }
}

/**
 * Applies `rule` to one JSON line so that it still parses: to the whole line when that keeps its
 * shape (a signature may need a member's name beside its value), otherwise to each string, key or
 * value, alone, masking a string whole when its masked text would not parse.
 */
function maskJsonLine(
  line: string,
  before: unknown,
  rule: (text: string) => string,
): string {
  const whole = rule(line);
  if (whole === line) return line;
  const after = parsed(whole);
  if (after && sameShape(after.value, before)) return whole;
  let out = '';
  let end = 0;
  const quoteOrEscape = /["\\]/g;
  for (let open = line.indexOf('"'); open >= 0; open = line.indexOf('"', end)) {
    quoteOrEscape.lastIndex = open + 1;
    let at = quoteOrEscape.exec(line);
    while (at?.[0] === '\\') {
      quoteOrEscape.lastIndex++;
      at = quoteOrEscape.exec(line);
    }
    if (!at) break;
    const content = line.slice(open + 1, at.index);
    const masked = rule(content);
    out +=
      line.slice(end, open) +
      (masked === content || parsed(`["${masked}"]`)
        ? `"${masked}"`
        : '"[redacted]"');
    end = at.index + 1;
  }
  return out + line.slice(end);
}

/**
 * Masks the credentials in a URL's userinfo (`https://user:pass@host`), keeping the user name. The scheme is looked for
 * backwards from its `://`, so a long run of the characters a scheme takes is read only where one ends it.
 */
function maskUrlCredentials(text: string) {
  return text.replace(
    /(?<=\b[A-Za-z][A-Za-z0-9+.-]*):\/\/([^\s/@]*?)@/g,
    (_whole, userinfo: string) => {
      const colon = userinfo.indexOf(':');
      return `://${colon >= 0 ? userinfo.slice(0, colon + 1) : ''}[redacted]@`;
    },
  );
}

interface TraceRedactionOptions {
  names?: boolean;
  shown?: boolean;
}

/**
 * Values are supplied by the runner, never inferred from the spelling of a secret. With
 * `names: false`, for an artifact a reader still parses, it applies only the rules that read a
 * value itself: the run's secrets and their encodings, private keys within their text, URL
 * credentials, the pinned signatures and the proxy-token shape, and keeps every JSON line
 * parsing with its keys. It then leaves alone what follows a credential-like name (`input_tokens`, a
 * `process.env.SENTRY_AUTH_TOKEN` reference, the `eslint-visitor-keys` package, the line after
 * an empty `TOKEN=`), which the name-based rules mask in a trace and an artifact's reader needs.
 *
 * `shown: false` is for text that is read for a pick, a grade or a fact, and not shown: a rule that masks more or less
 * there would change what an earlier run reads as. It leaves the session values `session-values.ts` finds by their form
 * as they are, and hides a sentence after `Auth:` or `Token:`, which `labelled-sentences.ts` keeps, and the version of a
 * package named like a credential, which `package-versions.ts` keeps.
 */
export function createTraceRedactor(
  secrets: TraceSecrets,
  { names = true, shown = true }: TraceRedactionOptions = {},
) {
  const values = Object.values(secrets).filter(
    (value): value is string => typeof value === 'string' && value.length >= 8,
  );
  const base64Cores = [
    ...new Set(
      values.flatMap(alignedBase64).filter((core) => core.length >= 16),
    ),
  ].sort((a, b) => b.length - a.length);
  const variants = [
    ...new Set(
      values.flatMap((value) => [
        value,
        encodeURIComponent(value),
        JSON.stringify(value).slice(1, -1),
        Buffer.from(value).toString('base64'),
        Buffer.from(value).toString('base64url'),
      ]),
    ),
  ].sort((a, b) => b.length - a.length);
  const exact = (text: string) =>
    redactWrappedBase64(
      variants.reduce((out, value) => out.split(value).join(mask(value)), text),
      base64Cores,
    );

  const structure = (text: string) => {
    text = maskPrivateKeys(text);
    // Consume values only after a sensitive name. Unrelated labels cannot hide nested fields.
    const fields = fieldPattern();
    const header = /[^\r\n]*/y;
    const headerEnd = (start: number) => {
      header.lastIndex = start;
      header.test(text);
      return header.lastIndex;
    };
    const opensLine = (at: number) => {
      LINE_OPENS.lastIndex = at;
      return LINE_OPENS.test(text);
    };
    let end = 0;
    const parts: string[] = [];
    for (let field = fields.exec(text); field; field = fields.exec(text)) {
      if (
        !sensitive.test(field[2]!) ||
        (!field[3]!.trim() && !field[2]!.startsWith('--'))
      )
        continue;
      const start = fields.lastIndex;
      if (
        !field[2]!.startsWith('--') &&
        (validator.test(text.slice(start, start + 100)) ||
          (field[2]!.toLowerCase() === 'key' &&
            /^id\b/.test(text.slice(start, start + 3))))
      )
        continue;
      if (
        text.startsWith('[redacted]', start) ||
        text.startsWith('"[redacted]"', start)
      )
        continue;
      // An unquoted env-file assignment (`API_KEY=two words`) holds the rest of its line.
      const envLine =
        !field[1] &&
        /^[A-Z][A-Z0-9_]*$/.test(field[2]!) &&
        /^[ \t]*=[ \t]*$/.test(field[3]!) &&
        !/^["'`]/.test(text.slice(start)) &&
        opensLine(field.index);
      const stop = field[2]!.startsWith('--')
        ? optionValueEnd(text, start)
        : (field[3]!.includes(':') && !field[1]) || envLine
          ? headerEnd(start)
          : literalEnd(text, start);
      if (stop === start) continue;
      parts.push(text.slice(end, start), mask(text.slice(start, stop)));
      end = fields.lastIndex = stop;
    }
    let safe = parts.length ? parts.join('') + text.slice(end) : text;
    // The short password option is meaningful only inside a MySQL command. It may follow a
    // continued line, raw or JSON-escaped (`\n`).
    safe = maskDatabasePasswords(safe);
    safe = safe.replace(/\bcurl\b[^\r\n;]*/g, (command) => {
      const options =
        /(^|\s)(--(?:proxy-)?user(?:=|[ \t]+)|-[uU](?:=|[ \t]+)?)/g;
      const parts: string[] = [];
      let end = 0;
      for (
        let option = options.exec(command);
        option;
        option = options.exec(command)
      ) {
        const start = options.lastIndex;
        const stop = optionValueEnd(command, start);
        if (stop === start) continue;
        parts.push(command.slice(end, start), '[redacted]');
        end = options.lastIndex = stop;
      }
      return parts.length ? parts.join('') + command.slice(end) : command;
    });
    return maskUrlCredentials(safe);
  };
  /**
   * The pinned signatures and the proxy-token shape over a whole text. Run over serialized
   * JSON too, so a rule that needs a field's name beside its value still matches.
   */
  const sign = (text: string) => {
    let safe = redactEncodedProxyTokens(redactModelProxyTokens(text)).replace(
      webToken,
      '$1[redacted]',
    );
    const lower = safe.toLowerCase();
    for (const rule of credentialSignatures()) {
      if (
        rule.keywords.length &&
        !rule.keywords.some((word) => lower.includes(word))
      )
        continue;
      if (rule.head && !rule.head.test(safe)) continue;
      const matcher = rule.pattern.matcher(safe);
      const spans: [number, number][] = [];
      while (matcher.find()) {
        // Gitleaks names the group holding the secret (its secretGroup, else the first);
        // masking only that keeps a field name and any JSON around it intact.
        const configured =
          'secretGroup' in rule ? (rule.secretGroup as number) : 1;
        const group =
          matcher.groupCount() >= configured &&
          matcher.group(configured) !== null
            ? configured
            : 0;
        const match = matcher.group(group)!;
        const leading = match.match(/^[\s'"`]+/)?.[0].length ?? 0;
        let trailing = 0;
        while (/[\s'"`;]/.test(match.at(-1 - trailing) ?? '')) trailing++;
        if (match.length > leading + trailing)
          spans.push([
            matcher.start(group) + leading,
            matcher.end(group) - trailing,
          ]);
      }
      if (!spans.length) continue;
      let out = '';
      let from = 0;
      for (const [start, end] of spans) {
        out += safe.slice(from, start) + mask(safe.slice(start, end));
        from = end;
      }
      safe = out + safe.slice(from);
    }
    return safe;
  };
  if (!names) {
    const valueRules = (text: string) =>
      sign(maskUrlCredentials(maskBoundedPrivateKeys(exact(text))));
    // A JSON line is masked so it still parses with its keys; the lines between JSON lines are
    // masked together, so a private key spanning them is found.
    return (input: string) => {
      const out: string[] = [];
      let plain: string[] = [];
      const flush = () => {
        if (plain.length) out.push(valueRules(plain.join('\n')));
        plain = [];
      };
      for (const line of traceString(input).split('\n')) {
        const json = parsed(line);
        if (!json) {
          plain.push(line);
          continue;
        }
        flush();
        out.push(maskJsonLine(line, json.value, valueRules));
      }
      flush();
      return out.join('\n');
    };
  }
  // Inputs are already sanitised (see the returned function): removing a character after a
  // pass could rejoin a secret that pass saw split.
  const hide = (text: string) =>
    sign(
      structure(
        exact(
          redactCredentialValues(shown ? maskSessionText(text) : text).text,
        ),
      ),
    );
  const longVariants = variants.filter((variant) => variant.includes('\n'));
  const holdsSecret = (line: string) => exact(line) !== line;
  // Set for each text: one that holds a mark of these rules itself is read without them.
  let keeps = shown;
  const keepReadable = (text: string) =>
    keeps && !longVariants.some((variant) => text.includes(variant))
      ? keepLabelledSentences(
          keepPackageVersions(text, holdsSecret),
          hide,
          holdsSecret,
        )
      : text;
  const scrub = (text: string) => {
    const hidden = hide(keepReadable(text));
    return keeps ? restoreSeparators(restoreLabels(hidden)) : hidden;
  };
  // Whether the record being read holds a version that is kept.
  let keptVersion = false;
  /** Whether a record comes out as it was, so that its own text can be kept. */
  const isUnchanged = (text: string, before: unknown, after: unknown) => {
    const json = JSON.stringify(before);
    return (
      json === JSON.stringify(after) &&
      (!keptVersion || isWrittenOnce(text, json))
    );
  };
  const visit = (value: unknown, depth = 0): unknown => {
    if (depth > 128) throw new Error('Trace redaction nesting limit');
    if (typeof value === 'string') {
      if (variants.includes(value)) return mask(value);
      let decoded: unknown;
      try {
        decoded = JSON.parse(value);
      } catch {
        return scrub(value);
      }
      if (decoded && typeof decoded === 'object') {
        const redacted = visit(traceJson(decoded), depth + 1);
        if (!isUnchanged(value, decoded, redacted))
          return sign(JSON.stringify(redacted));
        const known = exact(value);
        return known === value ? sign(value) : scrub(known);
      }
      return scrub(value);
    }
    if (Array.isArray(value)) {
      let databaseCommand = false,
        curlCommand = false;
      return value.map((item, index) => {
        const previous = value[index - 1];
        const credentialOption =
          typeof previous === 'string' &&
          ((/^--[\w.-]+$/.test(previous) && sensitive.test(previous)) ||
            (databaseCommand && previous === '-p') ||
            (curlCommand && /^(?:--(?:proxy-)?user|-[uU])$/.test(previous)));
        if (typeof item === 'string' && databaseBinary.test(item))
          databaseCommand = true;
        if (typeof item === 'string' && /(?:^|\/)curl$/.test(item))
          curlCommand = true;
        if (databaseCommand && typeof item === 'string' && /^-p.+/.test(item))
          return '-p[redacted]';
        if (
          curlCommand &&
          typeof item === 'string' &&
          /^(?:--(?:proxy-)?user=|-[uU]=?).+/.test(item)
        )
          return item.replace(
            /^(--(?:proxy-)?user=|-[uU]=?).+/,
            '$1[redacted]',
          );
        if (shown && curlCommand && typeof item === 'string')
          item = maskCookieArgument(item, previous);
        return credentialOption ? '[redacted]' : visit(item, depth + 1);
      });
    }
    if (value && typeof value === 'object')
      return Object.fromEntries(
        Object.entries(
          shown ? maskSessionFields(value as Record<string, unknown>) : value,
        ).map(([key, item]) => {
          if (!sensitive.test(key)) return [scrub(key), visit(item, depth + 1)];
          const versions = keeps ? packageVersions(key, item) : null;
          keptVersion ||= versions !== null;
          return [
            scrub(key),
            versions === null ? '[redacted]' : visit(versions, depth + 1),
          ];
        }),
      );
    return value;
  };
  /**
   * Sanitises first, then redacts: NULs and unpaired surrogates, which Postgres cannot
   * store, are removed from the text and from every decoded JSON string and key before any
   * redaction pass sees them.
   */
  return (input: string) => {
    const text = traceString(input);
    keeps = shown && !holdsMark(text);
    const safe: string[] = [],
      plain: string[] = [];
    const flush = () => {
      if (plain.length) {
        safe.push(scrub(plain.join('\n')));
        plain.length = 0;
      }
    };
    for (const line of redactCredentialValues(
      keepReadable(text),
      null,
      true,
    ).text.split('\n')) {
      let decoded: unknown;
      try {
        decoded = JSON.parse(line);
      } catch {
        plain.push(line);
        continue;
      }
      flush();
      try {
        keptVersion = false;
        const redacted = visit(traceJson(decoded));
        const walked = isUnchanged(line, decoded, redacted)
          ? line
          : JSON.stringify(redacted);
        const signed = sign(walked);
        // A mask that split the record's JSON omits the record rather than keep its text.
        if (signed !== walked) JSON.parse(signed);
        safe.push(signed);
      } catch {
        safe.push(
          JSON.stringify({
            type: 'error',
            message: 'Trace record omitted: redaction failed',
          }),
        );
      }
    }
    flush();
    return safe.join('\n');
  };
}

export function redactTrace(
  text: string,
  secrets: TraceSecrets,
  options?: TraceRedactionOptions,
): string {
  return createTraceRedactor(secrets, options)(text);
}
