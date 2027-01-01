/**
 * ABOUTME: Decides, on the host, how the check of an app that started empty reads what the agent left: which files it
 * holds, the one web app the agent created when there is one, the folder its Node packages reinstall in, and the Python
 * packages to install from PyPI: those the agent had, at the versions it had, and those its project declares. It reads
 * the tree after its import and before anything in it runs.
 */
import { z } from 'zod/v3';

import {
  CREATED_WORK_INVENTORY_PY,
  DECLARED_PY,
} from '../assets/created-work-scripts';
import { shellQuote } from '../assets/script';
import { CREATED_WORK_UNMEASURED } from '../catalogue/created-work';
import type { Sandbox } from '../sandbox/provider';
import {
  createdAppCheck,
  hidesBuildErrors,
  readCreatedApps,
  type CreatedApp,
} from './created-app';
import type { DeclaredRead } from './dependency-sources';

/** The most package.json files the check looks at; an agent that left more left no single app. */
const MAX_MANIFESTS = 50;

/**
 * A Python package the project declares: its name as PyPI compares it, its requirement rebuilt from its parts, and the
 * file of the project that names an index beside PyPI, which may be where it comes from.
 */
export interface DeclaredPackage {
  name: string;
  requirement: string;
  otherIndex?: string;
}

/** What the check's steps are told of the agent's work: the command that builds its one web app, or why it can't be read. */
export type CreatedWork =
  | { build: string }
  | { unmeasured: number }
  | Record<string, never>;

/** The agent's work as the reinstall is decided from it. */
export interface CreatedWorkRead {
  work: CreatedWork;
  /** The folder its Node packages reinstall in, from the app's root; null when nothing needs them. */
  nodeDir: string | null;
  /** The packages its project declares; null when no Python file needs any. */
  declared: DeclaredPackage[] | null;
}

const inventorySchema = z.object({
  python: z.boolean(),
  node: z.boolean(),
  packageJson: z.array(z.string()),
  node_packages: z.array(z.string()),
  python_manifests: z.array(z.string()),
});
const declaredSchema = z.union([
  z.object({ refused: z.string() }),
  z.object({
    requirements: z.array(
      z.object({
        name: z.string(),
        requirement: z.string(),
        otherIndex: z.string().optional(),
      }),
    ),
  }),
]);

/** Runs one of the check's read-only scripts over the imported tree, and reads the JSON it prints. */
async function readTree<T>(
  verifier: Sandbox,
  schema: z.ZodType<T>,
  source: string,
  ...args: string[]
): Promise<T> {
  const { exitCode, stdout } = await verifier.exec(
    `cd /work/app && python3 -I -c ${[source, ...args].map(shellQuote).join(' ')}`,
    { timeoutSec: 120 },
  );
  if (exitCode !== 0) throw new Error("the agent's files couldn't be listed");
  return schema.parse(JSON.parse(stdout));
}

const unmeasured = (
  reason: keyof typeof CREATED_WORK_UNMEASURED,
): CreatedWorkRead => ({
  work: { unmeasured: CREATED_WORK_UNMEASURED[reason] },
  nodeDir: null,
  declared: null,
});

/**
 * Reads the agent's work in the verifier, or why its declared Python packages can't come from the public registry. One
 * web app decides alone: its build is the check, and only its packages are needed. With none, each kind of file it left
 * needs its own packages.
 */
export async function readCreatedWork(
  verifier: Sandbox,
): Promise<CreatedWorkRead | { refused: string }> {
  const found = await readTree(
    verifier,
    inventorySchema,
    CREATED_WORK_INVENTORY_PY,
  );
  if (found.packageJson.length > MAX_MANIFESTS) return unmeasured('several');
  const created = await readCreatedApps(verifier, found.packageJson);
  if (created === null) return unmeasured('unread');
  if (created.apps.length > 1) return unmeasured('several');
  const app: CreatedApp | undefined = created.apps[0];
  if (app) {
    // A Python project, or another package with code of its own, isn't in the web app's build.
    if (
      created.otherBuilders ||
      found.node_packages.some((dir) => dir !== app.dir) ||
      (found.python && found.python_manifests.length)
    )
      return unmeasured('several');
    if (await hidesBuildErrors(verifier, app)) return unmeasured('hidden');
    return {
      work: { build: createdAppCheck(app).steps[0]!.command },
      nodeDir: app.dir,
      declared: null,
    };
  }
  if (created.otherBuilders) return unmeasured('framework');
  // The files' packages come from one project, or the check can't tell which file runs with which.
  if (found.node && found.packageJson.length > 1) return unmeasured('several');
  const manifest = found.node ? found.packageJson[0] : undefined;
  const nodeDir =
    manifest === undefined
      ? null
      : manifest.split('/').slice(0, -1).join('/') || '.';
  if (!found.python) return { work: {}, nodeDir, declared: null };
  const declared = await readDeclared(verifier, found.python_manifests);
  if ('refused' in declared) return declared;
  return { work: {}, nodeDir, declared };
}

async function readDeclared(
  verifier: Sandbox,
  manifests: string[],
  ...only: 'runtime'[]
): Promise<DeclaredRead> {
  if (!manifests.length) return [];
  const read = await readTree(
    verifier,
    declaredSchema,
    DECLARED_PY,
    JSON.stringify(manifests),
    ...only,
  );
  return 'refused' in read ? read : read.requirements;
}

/** The Python packages a test app needs to run, as its requirements.txt and pyproject.toml list them after the agent. */
export async function readDeclaredPackages(
  verifier: Sandbox,
): Promise<DeclaredRead> {
  const { python_manifests } = await readTree(
    verifier,
    inventorySchema,
    CREATED_WORK_INVENTORY_PY,
  );
  return readDeclared(verifier, python_manifests, 'runtime');
}
