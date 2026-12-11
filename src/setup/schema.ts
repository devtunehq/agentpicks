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
  finishLineSchema,
  setupTestKeySchema,
  TEST_KEYS_MAX,
  testKeyEntryName,
} from '../run/test-keys';
import { toolSignalFields } from './pattern-rules';
import {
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

/** A SHA-256 digest in hex, as DevTune's setup snapshot digest and a file's content digest are. */
const sha256 = z.string().regex(/^[a-f0-9]{64}$/, {
  message: 'agentpicks writes this digest. Pull the setup again to restore it.',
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
      .describe('The DevTune setup this file is linked to.'),
    synced: z
      .object({
        setup: sha256,
        file: sha256,
      })
      .strict()
      .optional()
      .describe(
        "What agentpicks pull or push last saw: the DevTune setup's snapshot digest (setup) and this file's content digest (file). agentpicks writes it; leave it as it is.",
      ),
    from: z
      .enum(categorySlugs, {
        error: `Use a built-in template: ${categorySlugs.join(', ')}.`,
      })
      .optional()
      .describe(
        "The built-in template the setup started from, which agentpicks init --from writes with the template's job line, requests and tools. A run takes the tools it measures from the file's own tools, and the stacks it may name from this template. A job line, request or tools.others the file leaves out is filled from the template, and push writes what it filled into the file; that filling is deprecated and stops after agentpicks 0.14.",
      ),
    job: line
      .optional()
      .describe(
        'The job line, which labels the setup; a run asks requests.add. Required without from.',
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
            'The Use your tool request: the add request with your tool named, such as "Add error tracking with Acme". It names tools.own and no competitor. agentpicks run --only use asks it. Needs agentpicks 0.5.0 or later.',
          ),
      })
      .strict()
      .optional()
      .describe(
        "One request per intent. A run asks the add request, which a setup without from must give, and run --only use asks the use request. With from, null leaves out the template's request of that intent.",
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
            `A self-contained command of up to ${CUSTOM_CHECK_COMMAND_MAX} characters, run from the test app's root after the test app's own check, such as node -e "require('@acme/node')". After the agent it sees the keys' placeholders; any other key isn't available, so a step that needs one reads Unmeasured.`,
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
            `Test keys for a use run, up to ${TEST_KEYS_MAX}, each by the variable it is read from, never its value: a key defined here with its hosts, or a key stored in DevTune by its name alone. A self-run reads each defined key from the environment it runs in and passes it only to a relay container outside the agent's, which adds it to requests to the key's hosts; the agent and the check after it see a placeholder. A key that isn't set, or one stored in DevTune, leaves a self-run's finish line Unmeasured. push sends every key's name; hosted tests add the key the project stores under it. Needs agentpicks 0.15.0 or later.`,
          ),
        finish_line: finishLineSchema
          .optional()
          .describe(
            "The live call that proves the job is done, graded from the relay's records of the run's calls to the keys' hosts, never by a model. Needs agentpicks 0.15.0 or later.",
          ),
      })
      .strict()
      // The check DevTune's saves take (`setupCheckSchema`), its omissions filled in.
      .refine(
        (check) => check.timeout === undefined || check.command !== undefined,
        { message: CHECK_TIMEOUT_NEEDS_COMMAND, path: ['timeout'] },
      )
      .refine((check) => !check.files?.length || check.command !== undefined, {
        message: CHECK_FILES_NEED_COMMAND,
        path: ['files'],
      })
      .optional()
      .describe(
        'The success check a Use your tool run (run --only use) runs before the agent starts and after it exits. Needs agentpicks 0.5.0 or later.',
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
            'The other tools the setup measures, neither yours nor a competitor, in the same forms. agentpicks init --from writes every other tool of the template. Needs agentpicks 0.14.0 or later.',
          ),
      })
      .strict()
      .optional()
      .describe(
        "The tools the setup measures: yours (own), its competitors, and the others it measures, each the key of a tool in DevTune's catalogue (such as sentry), or a full entry with key, name and signals, and optionally domain.",
      ),
    stacks: z
      .array(
        z.enum(stackSlugs, {
          error: `Use a stack: ${stackSlugs.join(', ')}.`,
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
  .strict();

export type SetupFile = z.infer<typeof setupFileSchema>;

/** The first agentpicks version that reads each setup feature added after 0.4. */
export const SETUP_FIELD_NEEDS = {
  'requests.use': '0.5.0',
  check: '0.5.0',
  'agents: antigravity': '0.6.0',
  'agents: muse-code': '0.7.0',
  'check.files': '0.11.0',
  'tools.others': '0.14.0',
  'check.keys': '0.15.0',
  'check.finish_line': '0.15.0',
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

/** `newestSetupNeed` as validate and pull say it after the file: `needs agentpicks 0.8.0 or later to run`. */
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
    ...(file.requests?.use !== undefined ? (['requests.use'] as const) : []),
    ...(file.check !== undefined ? (['check'] as const) : []),
    ...(file.agents?.includes('antigravity')
      ? (['agents: antigravity'] as const)
      : []),
    ...(file.agents?.includes('muse-code')
      ? (['agents: muse-code'] as const)
      : []),
    ...(file.check?.files !== undefined ? (['check.files'] as const) : []),
    ...(file.tools?.others !== undefined ? (['tools.others'] as const) : []),
    ...(file.check?.keys !== undefined ? (['check.keys'] as const) : []),
    ...(file.check?.finish_line !== undefined
      ? (['check.finish_line'] as const)
      : []),
  ];
}

/** The JSON Schema editors and CI validate a setup file with; `schema/setup.v1.json` holds it. */
export function setupJsonSchema() {
  return {
    ...z.toJSONSchema(setupFileSchema, { io: 'input' }),
    title: 'Agent Picks setup',
    description:
      'What agentpicks run tests: a job, its requests, your tool and its competitors, stacks or your repository, agents and runs. See https://www.npmjs.com/package/@devtune/agentpicks.',
  };
}
