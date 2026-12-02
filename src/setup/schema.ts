/**
 * ABOUTME: The setup file's format, `agentpicks/<name>.yaml`: what the app keeps per setup (the job
 * line, a request per intent, the customer's tool and competitors with the signals that recognise
 * each, stacks or the repository, agents and runs), plus `from`, a built-in category it inherits,
 * `id`, the DevTune setup it is linked to, `synced`, what pull or push last saw, and `check`, the success check a Use
 * your tool run runs. The zod schema parses a file and is the source of the
 * JSON Schema published as `schema/setup.v1.json`.
 */
import { z } from 'zod';

import { CATEGORY_REQUESTS } from '../catalogue/categories';
import { activeEnvironments } from '../catalogue/environments';
import { SELF_RUN_AGENTS } from '../cli/self-run-agents';
import { toolSignalFields } from './pattern-rules';
import {
  CHECK_TIMEOUT_NEEDS_COMMAND,
  checkCommandSchema,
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
        error: `Use a built-in category: ${categorySlugs.join(', ')}.`,
      })
      .optional()
      .describe(
        'A built-in category whose job, requests and tools the setup inherits.',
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
        "One request per intent. A run asks the add request, which a setup without from must give, and run --only use asks the use request. With from, null leaves out the category's request of that intent.",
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
            `A self-contained command of up to ${CUSTOM_CHECK_COMMAND_MAX} characters, run from the test app's root after the test app's own check, such as node -e "require('@acme/node')". Keys aren't available, so a step that needs one reads Unmeasured.`,
          ),
        timeout: checkTimeoutSchema
          .optional()
          .describe(
            `Seconds the command may take, from ${CUSTOM_CHECK_MIN_LIMIT_SEC} to ${CUSTOM_CHECK_LIMIT_SEC}, with a command only. Default ${CUSTOM_CHECK_LIMIT_SEC}.`,
          ),
      })
      .strict()
      // The check DevTune's saves take (`setupCheckSchema`), its omissions filled in.
      .refine(
        (check) => check.timeout === undefined || check.command !== undefined,
        { message: CHECK_TIMEOUT_NEEDS_COMMAND, path: ['timeout'] },
      )
      .optional()
      .describe(
        'The success check a Use your tool run (run --only use) runs before the agent starts and after it exits. Needs agentpicks 0.5.0 or later.',
      ),
    tools: z
      .object({
        own: toolRef.optional(),
        competitors: z.array(toolRef).max(SETUP_MAX_RECORDED_TOOLS).optional(),
      })
      .strict()
      .optional()
      .describe(
        "Your tool and its competitors: the key of a tool in DevTune's catalogue (such as sentry), or a full entry with key, name and signals, and optionally domain.",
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

/**
 * The first agentpicks version that reads each setup field, or agent, added since 0.4: an older one refuses a file that
 * uses it, so validate and pull name the version a file needs.
 */
export const SETUP_FIELD_MIN_VERSIONS = {
  'requests.use': '0.5.0',
  check: '0.5.0',
  'agents: antigravity': '0.6.0',
} as const;

/**
 * How a file's newer fields read in validate and pull: each with the first version that reads it, such as
 * "requests.use needs agentpicks 0.5.0 or later". Null for a file every 0.4 agentpicks reads.
 */
export function newerFieldsNote(file: SetupFile): string | null {
  const fields = newerSetupFields(file);
  if (fields.length === 0) return null;
  return `${fields.map(({ field, version }) => `${field} needs agentpicks ${version} or later`).join(', and ')}; an older one refuses the file, so pin at least that version where a workflow runs it.`;
}

/** The fields of `file` an older agentpicks refuses, each with the first version that reads it. */
export function newerSetupFields(
  file: SetupFile,
): { field: string; version: string }[] {
  return [
    ...(file.requests?.use !== undefined
      ? [
          {
            field: 'requests.use',
            version: SETUP_FIELD_MIN_VERSIONS['requests.use'],
          },
        ]
      : []),
    ...(file.check !== undefined
      ? [{ field: 'check', version: SETUP_FIELD_MIN_VERSIONS.check }]
      : []),
    ...(file.agents?.includes('antigravity')
      ? [
          {
            field: 'agents: antigravity',
            version: SETUP_FIELD_MIN_VERSIONS['agents: antigravity'],
          },
        ]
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
