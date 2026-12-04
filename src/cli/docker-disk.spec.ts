/**
 * ABOUTME: Which Dockerfile FROM lines the disk check reads Docker's disk in: only a digest-pinned image, with an
 * optional stage name; a tag alone, a flag before the image or a continued line skips the check. Also that the
 * sandbox's own free-space check decides: it runs `FREE_SPACE_COMMAND` and refuses only too little room.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, expect, it } from 'vitest';

import type { DockerResult } from '../sandbox/docker';
import { assertDockerDiskFree } from './docker-disk';

const DIGEST = `sha256:${'a'.repeat(64)}`;

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'agentpicks-disk-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The image the check runs `df` in for a Dockerfile starting with `from`, or null when it runs none. */
async function probed(from: string): Promise<string | null> {
  writeFileSync(
    join(dir, 'Dockerfile'),
    `# syntax=docker/dockerfile:1\n${from}\nRUN true\n`,
  );
  let image: string | null = null;
  await assertDockerDiskFree({
    dockerfileDir: dir,
    platform: 'linux/amd64',
    session: 'session',
    run: async (args) => {
      image = args[args.indexOf('df') + 1]!;
      return { exitCode: 0, stdout: 'Avail\n50000000000\n', stderr: '' };
    },
  });
  return image;
}

it('reads the disk in a digest-pinned FROM, with or without a stage name', async () => {
  expect(await probed(`FROM almalinux:9.8@${DIGEST}`)).toBe(
    `almalinux:9.8@${DIGEST}`,
  );
  expect(await probed(`from almalinux@${DIGEST} AS base`)).toBe(
    `almalinux@${DIGEST}`,
  );
});

it('skips the check for a FROM it would have to guess at', async () => {
  for (const from of [
    'FROM almalinux:9.8',
    `FROM --platform=linux/amd64 almalinux:9.8@${DIGEST}`,
    `FROM almalinux:9.8@${DIGEST} \\\n  AS base`,
    `FROM almalinux:9.8@sha256:${'a'.repeat(63)}`,
  ])
    expect(await probed(from), from).toBeNull();
});

/** The check against a digest-pinned Dockerfile, with Docker answering `df` with `reply`. */
async function checked(reply: DockerResult): Promise<string[]> {
  writeFileSync(join(dir, 'Dockerfile'), `FROM almalinux:9.8@${DIGEST}\n`);
  let ran: string[] = [];
  await assertDockerDiskFree({
    dockerfileDir: dir,
    platform: 'linux/amd64',
    session: 'session',
    run: async (args) => {
      ran = args;
      return reply;
    },
  });
  return ran;
}

it("runs the sandbox's own df command and refuses a disk with less free than a run needs", async () => {
  await expect(
    checked({ exitCode: 0, stdout: 'Avail\n3000000000\n', stderr: '' }),
  ).rejects.toThrow(
    "Docker's disk has 3 GB free, and a sandbox needs 20 GB. Run agentpicks cleanup to remove what agentpicks created, or docker system prune for unused Docker data.",
  );
  const ran = await checked({
    exitCode: 0,
    stdout: 'Avail\n50000000000\n',
    stderr: '',
  });
  expect(ran.slice(-5)).toEqual([
    'df',
    `almalinux:9.8@${DIGEST}`,
    '-B1',
    '--output=avail',
    '/',
  ]);
});

it('lets the build go ahead when it reads no number', async () => {
  for (const reply of [
    { exitCode: -1, stdout: '', stderr: '' },
    { exitCode: 125, stdout: '', stderr: 'Unable to find image' },
    { exitCode: 0, stdout: 'Avail\n-\n', stderr: '' },
  ])
    await expect(checked(reply)).resolves.toBeDefined();
});
