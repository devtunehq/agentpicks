/**
 * ABOUTME: Records every sandbox a `run` command creates, so an interrupt can remove them all: those running, those
 * still being created, and the image builds in progress.
 */

import { removeSandboxNetworks } from '../sandbox/docker';
import type { Sandbox, SandboxProvider } from '../sandbox/provider';
import {
  removeSessionContainers,
  SESSION_LABEL,
  type DockerRun,
} from './image';

/**
 * Removes every sandbox an interrupted invocation made: stops an agent image build in progress (`builds`), then
 * removes the ones it tracked for each agent (waiting for any still being created), then any other container
 * or network carrying its session label.
 */
export async function cancelSandboxes(
  tracked: ReturnType<typeof trackSandboxes>[],
  builds: AbortController,
  session: string,
  run?: DockerRun,
): Promise<void> {
  // First, or waiting for a creation would wait for its build to finish.
  builds.abort();
  await Promise.all(tracked.map((each) => each.destroyAll()));
  await removeSessionContainers(session, run);
  await removeSandboxNetworks(
    { sessionLabel: `${SESSION_LABEL}=${session}` },
    run,
  );
}

/**
 * The provider, recording every sandbox from the moment its creation starts until its destroy
 * succeeds, so an interrupt can remove it: `destroyAll` waits for creations in flight, then
 * destroys every sandbox still recorded, including one whose own destroy failed or is running.
 */
export function trackSandboxes(inner: SandboxProvider) {
  const creating = new Set<Promise<Sandbox>>();
  const live = new Set<Sandbox>();
  const provider: SandboxProvider = {
    name: inner.name,
    create(options) {
      const created = inner.create(options).then((box) => {
        const tracked: Sandbox = {
          ...box,
          async destroy() {
            await box.destroy();
            live.delete(tracked);
          },
        };
        live.add(tracked);
        return tracked;
      });
      creating.add(created);
      void Promise.allSettled([created]).then(() => creating.delete(created));
      return created;
    },
    get: (id) => inner.get(id),
  };
  return {
    provider,
    async destroyAll() {
      await Promise.allSettled([...creating]);
      return Promise.allSettled([...live].map((box) => box.destroy()));
    },
  };
}
