/**
 * ABOUTME: A machine for CLI tests: the files, commands on PATH (with their `--version` output),
 * environment and platform a test gives it, at a fixed clock; and a Docker whose image builds land
 * the sandbox image and each agent's image in it.
 */
import type { HostIo } from './host';

export const FAKE_HOME = '/home/dev';
export const FAKE_NOW = Date.parse('2026-11-11T12:00:00Z');

export function fakeHost({
  files = {},
  commands = {},
  env = {},
  platform = 'linux',
}: {
  files?: Record<string, string>;
  /** Command name to its `--version` output. */
  commands?: Record<string, string>;
  env?: Record<string, string>;
  platform?: NodeJS.Platform;
} = {}): HostIo {
  return {
    env,
    home: FAKE_HOME,
    platform,
    arch: 'x64',
    which: (command) =>
      Object.hasOwn(commands, command) ? `/usr/local/bin/${command}` : null,
    version: (path) => commands[path.split('/').at(-1)!] ?? null,
    readFile: (path) => files[path] ?? null,
    now: () => FAKE_NOW,
  };
}

/**
 * `docker` and `docker build` for CLI tests: every command succeeds, `image inspect` finds an image
 * (`sha256:image`) for `platform` once a build has tagged it (the sandbox image's through `build`, an agent's through
 * `docker build`), as it does on a machine whose builds load into its own Docker, and a container's `df` finds
 * 50 GB free. `record` sees each command.
 */
export function fakeImageDocker(
  platform: string,
  record: (args: string[]) => void = () => {},
) {
  const tags = new Set<string>();
  const tagOf = (args: string[]) => args[args.indexOf('--tag') + 1] ?? '';
  return {
    run: async (args: string[]) => {
      record(args);
      if (args[0] === 'build') tags.add(tagOf(args));
      const found =
        args[0] === 'image' &&
        args[1] === 'inspect' &&
        tags.has(args.at(-1) ?? '');
      return {
        exitCode: 0,
        stdout:
          args[0] === 'run'
            ? '50000000000\n'
            : found && args[3] !== '{{.Id}}'
              ? `${platform}\n`
              : 'sha256:image\n',
        stderr: '',
      };
    },
    build: async (args: string[]) => (
      tags.add(tagOf(args)),
      { exitCode: 0, output: '' }
    ),
  };
}
