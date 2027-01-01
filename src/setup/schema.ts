/**
 * ABOUTME: The setup file's format, `agentpicks/<name>.yaml`: what the app keeps per setup (the job
 * line, a request per intent, the customer's tool and competitors with the signals that recognise
 * each, stacks or the repository, agents and runs), plus `from`, the built-in template the setup started from,
 * `id`, the DevTune setup it is linked to, `synced`, what pull or push last saw, and `check`, the success check a Use
 * your tool run runs. The zod schema parses a file and is the source of the
 * JSON Schema published as `schema/setup.v1.json`.
 */
import { z } from 'zod';

import { CATEGORY_REQUESTS } from '../catalogue/categories';
import { activeEnvironments } from '../catalogue/environments';
import { SELF_RUN_AGENTS } from '../cli/self-run-agents';
import {
  checkRunInputs,
  runValuesSchema,
  mcpKeyProblem,
  mcpWorkingCallProblem,
  mcpServerSchema,
  workingCallSchema,
  setupTestKeySchema,
  TEST_KEY_FORMS,
  TEST_KEYS_MAX,
  testKeyEntryName,
} from '../run/test-keys';
import { toolSignalFields } from './pattern-rules';
import {
  ASSET_DELIVERIES,
  CHECK_FILES_MAX,
  CHECK_FILES_NEED_COMMAND,
  CHECK_TIMEOUT_NEEDS_COMMAND,
  checkCommandSchema,
  checkFilesSchema,
  checkTimeoutSchema,
  CUSTOM_CHECK_COMMAND_MAX,
  CUSTOM_CHECK_LIMIT_SEC,
  CUSTOM_CHECK_MIN_LIMIT_SEC,
  domainSchema,
  ONE_LINE,
  REQUEST_PROBLEM_MESSAGES,
  SETUP_JOB_LINE_MIN_LENGTH,
  SETUP_MAX_RECORDED_TOOLS,
  SETUP_REQUEST_MIN_LENGTH,
  SETUP_TEXT_MAX_LENGTH,
  TEXT_PROBLEM_MESSAGES,
  toolKeySchema,
  toolNameSchema,
  tooShortMessage,
} from './rules';

/** The agents a setup can name, by the name `--agent` takes first. */
export const SETUP_AGENTS = SELF_RUN_AGENTS.map(
  (agent) => agent.aliases[0]!,
) as [string, ...string[]];

/** A SHA-256 digest in hex, as DevTune's job snapshot digest and a file's content digest are. */
const sha256 = z.string().regex(/^[a-f0-9]{64}$/, {
  message: 'agentpicks writes this digest. Pull the job again to restore it.',
});

/** One line of text, at least `min` characters; the request guard is `resolveSetup`'s, to name the field it refuses. */
const text = (min: number) =>
  z
    .string({ error: 'Write it as one line of text.' })
    .trim()
    .min(min, { message: tooShortMessage(min) })
    .max(SETUP_TEXT_MAX_LENGTH, { message: TEXT_PROBLEM_MESSAGES.too_long })
    .regex(ONE_LINE, { message: REQUEST_PROBLEM_MESSAGES.multiline });

const line = text(SETUP_JOB_LINE_MIN_LENGTH);
const request = text(SETUP_REQUEST_MIN_LENGTH);

const signalFields = toolSignalFields();

/**
 * How a tool is recognised, in the shape of the catalogue's tool signals, every field optional. A
 * tool may give only a name, aliases and brand domains.
 */
export const toolSignalsSchema = z
  .object({
    ...signalFields,
    packages: signalFields.packages.optional(),
    configNames: signalFields.configNames.optional(),
    importPatterns: signalFields.importPatterns.optional(),
    brandDomains: signalFields.brandDomains.optional(),
  })
  .strict();

/** A tool with its own signals, for a tool the catalogue doesn't hold or one recognised differently. */
export const toolEntrySchema = z
  .object({
    key: toolKeySchema,
    name: toolNameSchema,
    domain: domainSchema.optional(),
    signals: toolSignalsSchema,
  })
  .strict();

export type SetupToolEntry = z.infer<typeof toolEntrySchema>;

/** A tool of DevTune's catalogue by key, or a full entry. */
const toolRef = z.union([toolKeySchema, toolEntrySchema]);

export type SetupToolRef = z.infer<typeof toolRef>;

const stackSlugs = activeEnvironments().map((env) => env.slug) as [
  string,
  ...string[],
];

const categorySlugs = CATEGORY_REQUESTS.map((c) => c.slug) as [
  string,
  ...string[],
];

export const setupFileSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .optional()
      .describe('The DevTune job this file is linked to.'),
    synced: z
      .object({
        setup: sha256,
        file: sha256,
      })
      .strict()
      .optional()
      .describe(
        "What agentpicks pull or push last saw: the DevTune job's snapshot digest (setup) and this file's content digest (file). agentpicks writes it; leave it as it is.",
      ),
    from: z
      .enum(categorySlugs, {
        error: `Use a built-in common job: ${categorySlugs.join(', ')}.`,
      })
      .optional()
      .describe(
        "The built-in common job the job started from, which agentpicks init --from writes with the common job's line, requests and tools. A run takes the tools it measures from the file's own tools, and the stacks it may name from this common job. A job line, request or tools.others the file leaves out is filled from the common job, and push writes what it filled into the file; that filling is deprecated.",
      ),
    job: line
      .optional()
      .describe(
        'The job line, which labels the job; a run asks requests.add. Required without from.',
      ),
    requests: z
      .object({
        add: request.nullable().optional(),
        recommend: request.nullable().optional(),
        hosted: request.nullable().optional(),
        improve: request.nullable().optional(),
        use: request
          .optional()
          .describe(
            'The Integrate request: the add request with your tool named, such as "Add error tracking with Acme". It names tools.own and no competitor. agentpicks run --only use asks it. Needs agentpicks 0.5.0 or later.',
          ),
      })
      .strict()
      .optional()
      .describe(
        "One request per intent. A run asks the add request, which a job without from must give, run --only use asks the use request, and run --full asks them all. With from, null leaves out the common job's request of that intent.",
      ),
    mcp_server: mcpServerSchema
      .optional()
      .describe(
        'Remote MCP server for hosted Integrate tests. Choose a bearer key from check.keys. The agent can call every tool the token allows. Use a test account or a token limited to safe tools.',
      ),
    check: z
      .object({
        default: z
          .boolean()
          .optional()
          .describe(
            "Run the test app's own build and typecheck. Default true.",
          ),
        command: checkCommandSchema
          .optional()
          .describe(
            `A self-contained command of up to ${CUSTOM_CHECK_COMMAND_MAX} characters, run from the test app's root after the test app's own check, or instead of it in an empty folder, such as node -e "require('@acme/node')". After the agent it sees the keys' placeholders; any other key isn't available, so a step that needs one reads Unmeasured.`,
          ),
        timeout: checkTimeoutSchema
          .optional()
          .describe(
            `Seconds the command may take, from ${CUSTOM_CHECK_MIN_LIMIT_SEC} to ${CUSTOM_CHECK_LIMIT_SEC}, with a command only. Default ${CUSTOM_CHECK_LIMIT_SEC}.`,
          ),
        files: checkFilesSchema
          .optional()
          .describe(
            `Files your check command uses, up to ${CHECK_FILES_MAX}, each a path from the test app's root such as test/smoke.js, with a command only. Listed for the run's check-edited detection. Needs agentpicks 0.11.0 or later.`,
          ),
        values: runValuesSchema
          .optional()
          .describe(
            'Literal environment strings for the Integrate agent and the check after it. Project readers, file readers and the agent can read them. Put secrets in test keys. Quote numeric IDs. Omit to keep saved values on push or use {} to clear them. Needs agentpicks 0.22.0 or later.',
          ),
        keys: z
          .array(setupTestKeySchema)
          .min(1, { message: 'List a key, or leave keys out.' })
          .max(TEST_KEYS_MAX, {
            message: `Attach up to ${TEST_KEYS_MAX} keys.`,
          })
          .refine(
            (keys) => new Set(keys.map(testKeyEntryName)).size === keys.length,
            { message: 'Name each key once.' },
          )
          .optional()
          .describe(
            `Test keys for a use run, up to ${TEST_KEYS_MAX}, each by the variable it is read from, never its value: a key defined here with its hosts, or a key stored in DevTune by its name alone. A self-run reads each defined key from the environment it runs in and passes it only to a relay container outside the agent's, which adds it to requests to the key's hosts; the agent and the check after it see a placeholder. A key that isn't set, or one stored in DevTune, leaves a self-run's working call Unmeasured. push sends every key's name; hosted tests add the key the project stores under it. Needs agentpicks 0.15.0 or later.`,
          ),
        working_call: workingCallSchema
          .optional()
          .describe(
            "The live call that proves the job is done, graded from the relay's records of the run's calls to the keys' hosts, never by a model. Needs agentpicks 0.16.0 or later; 0.15.0 names it finish_line.",
          ),
        finish_line: workingCallSchema
          .optional()
          .meta({ deprecated: true })
          .describe(
            'working_call as agentpicks 0.15.0 names it, read as working_call. agentpicks writes it as working_call when it next writes the file.',
          ),
      })
      .strict()
      .superRefine((check, ctx) =>
        checkRunInputs(
          { values: check.values, keys: check.keys?.map(testKeyEntryName) },
          ctx,
        ),
      )
      // The check DevTune's saves take (`setupCheckSchema`), its omissions filled in.
      .refine(
        (check) => check.timeout === undefined || check.command !== undefined,
        { message: CHECK_TIMEOUT_NEEDS_COMMAND, path: ['timeout'] },
      )
      .refine((check) => !check.files?.length || check.command !== undefined, {
        message: CHECK_FILES_NEED_COMMAND,
        path: ['files'],
      })
      // A file agentpicks 0.15.0 pulled holds finish_line, the same field under its old name.
      .refine(
        (check) =>
          check.finish_line === undefined ||
          check.working_call === undefined ||
          JSON.stringify(check.finish_line) ===
            JSON.stringify(check.working_call),
        {
          message:
            'Give working_call alone: finish_line, its name in agentpicks 0.15.0, names a different call.',
          path: ['finish_line'],
        },
      )
      .transform(({ finish_line, ...check }) =>
        finish_line === undefined || check.working_call !== undefined
          ? check
          : { ...check, working_call: finish_line },
      )
      .optional()
      .describe(
        'The success check an Integrate run (run --only use) runs before the agent starts and after it exits. Needs agentpicks 0.5.0 or later.',
      ),
    tools: z
      .object({
        own: toolRef.optional(),
        competitors: z.array(toolRef).max(SETUP_MAX_RECORDED_TOOLS).optional(),
        others: z
          .array(toolRef)
          .max(SETUP_MAX_RECORDED_TOOLS)
          .optional()
          .describe(
            'The other tools the job measures, neither yours nor a competitor, in the same forms. agentpicks init --from writes every other tool of the common job. Needs agentpicks 0.14.0 or later.',
          ),
      })
      .strict()
      .optional()
      .describe(
        "The tools the job measures: yours (own), its competitors, and the others it measures, each the key of a tool in DevTune's catalogue (such as sentry), or a full entry with key, name and signals, and optionally domain.",
      ),
    asset_delivery: z
      .enum(ASSET_DELIVERIES)
      .optional()
      .describe(
        "Set images or fonts when the job is to deliver a page's images through an image CDN, or its fonts through a font service. DevTune then counts a host the agent's code loads them from as a pick. Omit it to keep DevTune's setting on push, or use none to turn it off. Local runs don't use it. Needs agentpicks 0.26.0 or later.",
      ),
    stacks: z
      .array(
        z.enum(stackSlugs, {
          error: ({ input }) =>
            typeof input === 'string'
              ? `This version of agentpicks doesn't know ${input}. Use a stack: ${stackSlugs.join(', ')}. Or, for a newer one, update agentpicks.`
              : `Use a stack: ${stackSlugs.join(', ')}.`,
        }),
      )
      .min(1)
      .max(20)
      .optional()
      .describe('Starter apps to test in. Give stacks or repo, not both.'),
    repo: z
      .union([
        z.string().min(1),
        z
          .object({
            path: z.string().min(1),
            ref: z.string().min(1).optional(),
          })
          .strict(),
      ])
      .optional()
      .describe(
        'Your repository, relative to the repository root this file is in, in place of stacks: a path, or a path and a commit (ref).',
      ),
    agents: z
      .array(
        z.enum(SETUP_AGENTS, {
          error: `Use an agent: ${SETUP_AGENTS.join(', ')}.`,
        }),
      )
      .min(1)
      .max(SETUP_AGENTS.length)
      .optional()
      .describe(
        'The agents to test, each installed on the machine that runs it. Without agents, the one installed agent runs.',
      ),
    runs: z
      .number()
      .int()
      .min(1)
      .max(100)
      .optional()
      .describe('How many runs per agent and stack. Default 1.'),
  })
  .strict()
  .superRefine((file, ctx) => {
    if (!file.mcp_server) return;
    const overlap = mcpWorkingCallProblem(
      file.mcp_server,
      file.check?.working_call,
    );
    if (overlap)
      ctx.addIssue({
        code: 'custom',
        path: ['check', 'working_call'],
        message: overlap,
      });
    const problem = mcpKeyProblem(file.mcp_server, file.check?.keys ?? []);
    if (problem)
      ctx.addIssue({
        code: 'custom',
        path: ['mcp_server', 'key'],
        message: problem,
      });
  });

export type SetupFile = z.infer<typeof setupFileSchema>;

/** What to write where a value has the wrong type. */
const TYPE_MESSAGES: Partial<Record<string, string>> = {
  object: 'Write its fields on the lines under it, each as name: value.',
  record: 'Write its entries on the lines under it, each as name: value.',
  array: 'Write it as a list, each entry on its own line after a dash.',
  string: 'Write it as text, in quotes if it is only digits, true or false.',
  number: 'Write it as a whole number.',
  int: 'Write it as a whole number.',
  boolean: 'Write true or false.',
};

/** What to write where the schema takes more than one shape. */
function unionShapes([top, part]: readonly PropertyKey[]) {
  if (top === 'repo')
    return 'Give a path, such as ., or path and optionally ref.';
  if (top === 'tools')
    return "Give a catalogue tool's key, or a full entry with key, name and signals, and optionally domain.";
  if (top === 'check' && part === 'keys')
    return `Give a test key's name alone when DevTune stores the key, or its name and a list of hosts, and optionally header and form (${TEST_KEY_FORMS.join(', ')}).`;
  return undefined;
}

/** What to write in a field whose schema has no message of its own for the issue. */
function fieldMessage(issue: z.core.$ZodRawIssue): string | undefined {
  switch (issue.code) {
    case 'invalid_type': {
      if (!issue.path?.length)
        return 'Write the job as fields, each on its own line as name: value.';
      const message = TYPE_MESSAGES[issue.expected];
      if (issue.input === undefined) return `It is missing. ${message}`;
      return issue.input === null ? `It is empty. ${message}` : message;
    }
    case 'too_small':
      if (issue.origin === 'array') return 'List at least one, or remove it.';
      if (issue.origin === 'string')
        return issue.input
          ? tooShortMessage(Number(issue.minimum))
          : 'It is empty. Write it as text.';
      return `Write ${issue.minimum} or more.`;
    case 'too_big':
      if (issue.origin === 'array') return `List up to ${issue.maximum}.`;
      if (issue.origin === 'string')
        return `Write up to ${issue.maximum} characters.`;
      return `Write ${issue.maximum} or less.`;
    case 'invalid_value':
      return `Write one of: ${issue.values.join(', ')}.`;
    // A union's own issue says only that no shape fits, so each gets the shapes it takes.
    case 'invalid_union':
      return unionShapes(issue.path ?? []);
    case 'unrecognized_keys':
      return `${issue.keys.join(', ')} ${issue.keys.length === 1 ? "isn't a" : "aren't"} job field${issue.keys.length === 1 ? '' : 's'} here. Check the spelling, or remove ${issue.keys.length === 1 ? 'it' : 'them'}.`;
    default:
      return undefined;
  }
}

/** `value` checked against the setup file's schema, each problem saying what to write. */
export function parseSetupFile(value: unknown) {
  return setupFileSchema.safeParse(value, { error: fieldMessage });
}

/** The first agentpicks version that reads each recently added setup feature. */
export const SETUP_FIELD_NEEDS = {
  'check.values': '0.22.0',
  mcp_server: '0.22.0',
  'stacks.empty-any': '0.25.0',
  asset_delivery: '0.26.0',
} as const;

/** A version's major and minor as one comparable number: `0.7.0` reads 7, `1.2.3` reads 1002. */
const minorOf = (version: string) => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major * 1000 + minor;
};

/**
 * The setup's minimum CLI version when a feature it uses is new in `version`'s minor release: the previous minor
 * release and every one before it read the rest. Null otherwise.
 */
export function newestSetupNeed(
  file: SetupFile,
  version: string,
): string | null {
  const newest = newerSetupFields(file).at(-1);
  if (!newest) return null;
  const needs = SETUP_FIELD_NEEDS[newest];
  return minorOf(needs) >= minorOf(version) ? needs : null;
}

/** `newestSetupNeed` as validate and pull say it after the file: `needs agentpicks 0.22.0 or later to run`. */
export function newerFieldsNote(
  file: SetupFile,
  version: string,
): string | null {
  const needs = newestSetupNeed(file, version);
  return needs ? `needs agentpicks ${needs} or later to run` : null;
}

/** The fields of `file` an older agentpicks refuses, ordered by minimum CLI version. */
export function newerSetupFields(
  file: SetupFile,
): (keyof typeof SETUP_FIELD_NEEDS)[] {
  return [
    ...(file.check?.values !== undefined ? (['check.values'] as const) : []),
    ...(file.mcp_server ? (['mcp_server'] as const) : []),
    ...(file.stacks?.includes('empty-any')
      ? (['stacks.empty-any'] as const)
      : []),
    ...(file.asset_delivery ? (['asset_delivery'] as const) : []),
  ];
}

/** The JSON Schema editors and CI validate a setup file with; `schema/setup.v1.json` holds it. */
export function setupJsonSchema() {
  return {
    ...z.toJSONSchema(setupFileSchema, { io: 'input' }),
    title: 'Agent Picks job',
    description:
      'What agentpicks run tests: a job, its requests, your tool and its competitors, stacks or your repository, agents and runs. See https://www.npmjs.com/package/@devtune/agentpicks.',
  };
}
