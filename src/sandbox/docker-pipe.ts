/**
 * ABOUTME: Pipes one `docker` client's output into another's input, through a filter when given one, for copying a tree
 * between two containers without it touching the host's disk, bounded by a time limit that kills both clients.
 */
import { type ChildProcess, spawn as spawnProcess } from 'node:child_process';
import type { Transform } from 'node:stream';

/**
 * `docker <from> | through | docker <to>`, each client in a process group of its own as `docker` runs it: true when
 * both exit 0 within `timeoutMs` and `through` read the stream to its end, else false, with both clients killed.
 * Nothing of the stream is kept.
 */
export function dockerPipe(
  from: string[],
  to: string[],
  timeoutMs: number,
  through?: Transform,
): Promise<boolean> {
  return new Promise((resolve) => {
    const source = spawnProcess('docker', from, {
      detached: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const sink = spawnProcess('docker', to, {
      detached: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const kill = (child: ChildProcess) => {
      try {
        if (child.pid === undefined) child.kill('SIGKILL');
        else process.kill(-child.pid, 'SIGKILL');
      } catch {
        // The group already exited.
      }
    };
    let ok = true;
    const fail = () => {
      ok = false;
      kill(source);
      kill(sink);
    };
    const timer = setTimeout(fail, timeoutMs);
    // A client that fails to start may also close; each counts once.
    const ended = new Set<ChildProcess>();
    const end = (child: ChildProcess) => (code: number | null) => {
      if (ended.has(child)) return;
      ended.add(child);
      if (code !== 0) fail();
      if (ended.size === 2) {
        clearTimeout(timer);
        resolve(ok);
      }
    };
    if (through) {
      // A filter that can't read the stream ends the copy as failed.
      through.on('error', fail);
      source.stdout.pipe(through).pipe(sink.stdin);
    } else source.stdout.pipe(sink.stdin);
    // A sink that stops reading ends the copy as failed, not this process.
    sink.stdin.on('error', fail);
    source.on('error', () => end(source)(-1));
    sink.on('error', () => end(sink)(-1));
    source.on('close', end(source));
    sink.on('close', end(sink));
  });
}
