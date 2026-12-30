/**
 * ABOUTME: Docker's free disk space, read before the sandbox image is built, so a disk too full for any run refuses
 * before a build whose image no run could use. It is read with `df` in the shipped Dockerfile's own base image (its
 * digest-pinned FROM) when Docker's image store already has it, never pulled, since Docker's disk is not the host's
 * on Docker Desktop or a remote daemon. The container carries the invocation's session label, so an interrupt removes
 * it. The sandbox's own check (`assertFreeSpace` on `FREE_SPACE_COMMAND`) decides; with no number read in time (no
 * base image, an error, a timeout), the build goes ahead and that check refuses the run instead.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  assertFreeSpace,
  DockerDiskSpaceError,
  docker,
  FREE_SPACE_COMMAND,
  ownContainerName,
} from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import type { HostIo } from './host';
import { SESSION_LABEL, type DockerRun } from './image';

/** How long a local `df` may take before the build goes ahead without it. */
export const DISK_PROBE_TIMEOUT_MS = 15_000;

/** Refuses with `DockerDiskSpaceError`, as a sandbox does, when Docker's disk has less free than a run needs. */
export async function assertDockerDiskFree({
  dockerfileDir,
  platform,
  session,
  env,
  run = (args) => docker(args, { timeoutMs: DISK_PROBE_TIMEOUT_MS }),
}: {
  dockerfileDir: string;
  platform: SandboxPlatform;
  session: string;
  env?: HostIo['env'];
  run?: DockerRun;
}): Promise<void> {
  const image = baseImage(dockerfileDir);
  if (!image) return;
  const df = await run(freeSpaceProbe(image, platform, session));
  try {
    assertFreeSpace(df, `a container from ${image}`, undefined, env);
  } catch (error) {
    // Only too little room refuses: an unreadable result, a deadline that ran out (exit -1) included, lets the
    // build go ahead.
    if (error instanceof DockerDiskSpaceError) throw error;
  }
}

/**
 * The `docker` arguments that read Docker's free disk space with `df` in a container from `image`, never pulled, with
 * no network, labelled with the invocation's session so an interrupt removes it.
 */
export function freeSpaceProbe(
  image: string,
  platform: SandboxPlatform,
  session: string,
): string[] {
  const [command = 'df', ...args] = FREE_SPACE_COMMAND;
  return [
    'run',
    '--rm',
    '--pull',
    'never',
    '--network',
    'none',
    '--platform',
    platform,
    '--name',
    ownContainerName(),
    '--label',
    `${SESSION_LABEL}=${session}`,
    '--entrypoint',
    command,
    image,
    ...args,
  ];
}

/**
 * The image the shipped Dockerfile builds from: its first FROM, read only as `FROM <image>@sha256:<digest>`, with an
 * optional `AS <name>`. Null for anything else (a tag alone, a flag, a line continued) or a file that can't be read.
 */
function baseImage(dockerfileDir: string): string | null {
  let text: string;
  try {
    text = readFileSync(join(dockerfileDir, 'Dockerfile'), 'utf8');
  } catch {
    return null;
  }
  const from = /^FROM\b.*$/im.exec(text)?.[0] ?? '';
  return (
    /^FROM\s+([^\s@-][^\s@]*@sha256:[0-9a-f]{64})(?:\s+AS\s+\S+)?\s*$/i.exec(
      from,
    )?.[1] ?? null
  );
}
