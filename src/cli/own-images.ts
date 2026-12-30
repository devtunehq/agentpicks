/**
 * ABOUTME: Which Docker images agentpicks made, and their removal. Docker copies an image's labels to every image built
 * or committed from it, so `dev.devtune.agentpicks` only narrows the listing: an image counts as agentpicks' own by the
 * name agentpicks gave it or, untagged, by its last build step. Any other image, someone's own made from one of these
 * included, stays, and so does one a container uses.
 */
import {
  AGENT_IMAGE_INSTALL_SH,
  STARTER_IMAGE_RUN,
} from '../assets/sandbox-assets';
import {
  SANDBOX_IMAGE_STEPS,
  SINGLE_STEP_SANDBOX_IMAGE_RUN,
} from '../sandbox-image/context';
import {
  DOCKER_SANDBOX_LABEL,
  type DockerResult,
  failureReason,
} from '../sandbox/docker';

export const SANDBOX_IMAGE_REPOSITORY = 'agentpicks-sandbox';

/** Where the release publishes the sandbox image. */
export const PUBLISHED_SANDBOX_REPOSITORY =
  'ghcr.io/devtunehq/agentpicks-sandbox';

/**
 * The command an agent image's build runs. BuildKit describes the cache record of that step by it, and no other
 * build's step runs it, so it names the build cache `cleanupDocker` removes.
 */
export const AGENT_IMAGE_RUN = `bash ${AGENT_IMAGE_INSTALL_SH} && rm -rf ~/.npm`;

/** The tags of `sandboxImageTag`, and of `agentImageTag` and `starterImage`, which extend it and end in a digest. */
const OWN_TAG = new RegExp(
  `^${SANDBOX_IMAGE_REPOSITORY}:\\d+\\.\\d+\\.\\d+(?:-[a-z_]+-.+-[0-9a-f]{12})?$`,
);

/** The commands the sandbox image's, the agent images' and the starter images' builds run in steps of their own. */
const OWN_RUNS = [
  ...SANDBOX_IMAGE_STEPS.flatMap((step) => ('run' in step ? [step.run] : [])),
  SINGLE_STEP_SANDBOX_IMAGE_RUN,
  AGENT_IMAGE_RUN,
  STARTER_IMAGE_RUN,
];

type Run = (args: string[]) => Promise<DockerResult>;

/** An image and the names agentpicks gave it, or its id when it has no name at all. */
export interface OwnImage {
  id: string;
  refs: string[];
}

/** Whether `ref` (`<repository>:<tag>`) is a name agentpicks gives an image. */
export function isOwnTag(ref: string): boolean {
  return OWN_TAG.test(ref);
}

/** The containers, running or stopped, made from `image`. */
export function containersFrom(image: string, run: Run): Promise<DockerResult> {
  return run(['ps', '--all', '--quiet', '--filter', `ancestor=${image}`]);
}

/** The images agentpicks made. */
export async function ownImages(run: Run): Promise<OwnImage[]> {
  const named = new Map<string, Set<string>>();
  for (const { id, repository, tag, digest } of await labelledImages(
    run,
    DOCKER_SANDBOX_LABEL,
  )) {
    const refs = named.get(id) ?? new Set();
    named.set(id, refs);
    if (tag !== '<none>') refs.add(`${repository}:${tag}`);
    else if (digest.startsWith('sha256:')) refs.add(`${repository}@${digest}`);
  }
  const own: OwnImage[] = [];
  for (const [id, names] of named) {
    const refs = [...names].filter(
      (ref) =>
        isOwnTag(ref) || ref.startsWith(`${PUBLISHED_SANDBOX_REPOSITORY}@`),
    );
    if (refs.length > 0) own.push({ id, refs });
    else if (names.size === 0 && (await isOwnBuild(id, run)))
      own.push({ id, refs: [id] });
  }
  return own;
}

/**
 * Every name of every image that carries `label` (a key, or `key=value`), someone's own included. Untagged images are
 * listed apart, since Docker 29 leaves them out of a plain listing. The classic builder's intermediate images are in
 * neither: they carry the label too, and Docker removes them with the image built on them.
 */
export async function labelledImages(run: Run, label: string) {
  return [
    ...(await listImages(run, label)),
    ...(await listImages(run, label, ['--filter', 'dangling=true'])),
  ];
}

async function listImages(run: Run, label: string, filter: string[] = []) {
  const r = await run([
    'image',
    'ls',
    '--no-trunc',
    '--digests',
    '--filter',
    `label=${label}`,
    ...filter,
    '--format',
    '{{.ID}} {{.Repository}} {{.Tag}} {{.Digest}}',
  ]);
  if (r.exitCode !== 0)
    throw new Error(`listing agentpicks images failed: ${failureReason(r)}`);
  return r.stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id = '', repository = '', tag = '', digest = ''] = line
        .trim()
        .split(' ');
      return { id, repository, tag, digest };
    });
}

/**
 * Whether the image's last build step is one only agentpicks' builds run. A step added to it, or a container saved as an
 * image, comes after that one. The classic builder records a build's `--label`s as steps of their own, which are
 * skipped. What a failed classic install leaves ends in a `COPY` anyone's could, so it isn't told apart and stays. False
 * when Docker doesn't say.
 */
async function isOwnBuild(id: string, run: Run): Promise<boolean> {
  const history = await run([
    'history',
    '--no-trunc',
    '--format',
    '{{.CreatedBy}}',
    id,
  ]);
  if (history.exitCode !== 0) return false;
  const last = history.stdout
    .split('\n')
    .map((line) => line.trim())
    .find((line) => !/#\(nop\) +LABEL dev\.devtune\.agentpicks/.test(line));
  return OWN_RUNS.some(
    (command) =>
      last === `RUN bash -lc ${command} # buildkit` ||
      last === `bash -lc ${command}`,
  );
}

/**
 * Removes agentpicks' own names from each image, which deletes the image unless it has another name, and reports each by
 * its first name. One a container was made from, running or stopped, is kept. Docker refuses to delete one too,
 * unforced, when the container appears after the check, though the image may have lost one of its names by then.
 */
export async function removeImages(
  images: OwnImage[],
  run: Run,
): Promise<{ removed: string[]; kept: string[] }> {
  const removed: string[] = [];
  const kept: string[] = [];
  for (const { id, refs } of images) {
    const users = await containersFrom(id, run);
    if (users.exitCode !== 0)
      throw new Error(
        `listing the containers of ${refs[0]} failed: ${failureReason(users)}`,
      );
    const rm = users.stdout.trim() ? null : await run(['image', 'rm', ...refs]);
    if (rm === null || /\bconflict\b/i.test(rm.stderr)) kept.push(refs[0]!);
    else if (rm.exitCode === 0 || /no such image/i.test(rm.stderr))
      removed.push(refs[0]!);
    else
      throw new Error(
        `removing agentpicks images failed: ${failureReason(rm)}`,
      );
  }
  return { removed, kept };
}
