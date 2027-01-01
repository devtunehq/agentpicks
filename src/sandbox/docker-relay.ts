/**
 * ABOUTME: The relay container of a self-run with test keys (spec 53 §7): started from the sandbox's own image on the
 * sandbox's bridge network and on an internal network of its own, holding the keys, which reach it only through
 * `docker exec`'s standard input into a tmpfs only it mounts. Setup and the baseline check run on the bridge as every
 * run does; `routeSandbox` then moves the sandbox onto the internal network, where a short-lived helper container
 * that shares the sandbox's network namespace, and holds NET_ADMIN where the sandbox never does, makes the relay its
 * default route, so a client that ignores proxy settings still reaches the relay. It routes the run's verifier the
 * same way once that is set up. The relay records live calls in a host directory no sandbox mounts and takes its
 * phase over a control socket through `docker exec`.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { RELAY_ADDON_PY } from '../assets/relay-addon';
import {
  RELAY_CALLS_FILE,
  RELAY_OUT,
  RELAY_PROBE_ADDRESS,
  RELAY_PY,
  RELAY_PYTHON,
  RELAY_READY_FILE,
  RELAY_ROOT,
  ROUTE_PY,
} from '../assets/relay-scripts';
import { liveCallSchema, type LiveCall, type TestKey } from '../run/test-keys';
import {
  docker,
  DOCKER_SANDBOX_EXPIRES_LABEL,
  DOCKER_SANDBOX_LABEL,
  DOCKER_SANDBOX_NETWORK_LABEL,
  type DockerResult,
  failureReason,
  firstLine,
  ownContainerName,
  removeSandboxNetwork,
} from './docker';

/** Where a relay container starts: its sandbox, the sandbox's bridge network, image, platform, labels and deadline. */
export interface DockerRelayContext {
  sandboxId: string;
  /** The sandbox's bridge network, which the relay joins and the sandbox leaves for the internal one. */
  network: string;
  image: string;
  platform: string;
  /** The provider's own labels, such as the invocation's session, which an interrupt removes by. */
  labels: Record<string, string>;
  /** The unix second the sandbox expires at; the relay ends with it. */
  expires: number;
}

/** A key as the relay holds it: its slot, the placeholder the agent sees, and its value, null when it wasn't set. */
export interface RelayKey extends TestKey {
  placeholder: string;
  value: string | null;
}

export interface DockerRelayOptions {
  keys: RelayKey[];
  /** TCP ports passed through untouched beside 80 and 443: the ports of the agent's own model endpoints. */
  extraPorts?: number[];
  /** Takes a key's host that resolves to a private address. Only tests set it, for a stub on Docker's network. */
  allowPrivateHosts?: boolean;
  /** A CA the relay trusts upstream beside the image's store. Only tests set it, for a stub's certificate. */
  trustedCa?: string;
}

/** The phases the run sets after setup: the agent's, the check's after it, and stopped, which relays nothing more. */
export type RelayPhase = 'agent' | 'check' | 'stopped';

export interface DockerRelay {
  /** The relay's public CA certificate, which the sandbox trusts before setup builds its certificate bundle. */
  caCert: string;
  /**
   * Moves the sandbox off its bridge network onto the internal one, with the relay as its default route and DNS
   * server, and checks a connection reaches the relay that way; throws when it doesn't. `target` is another sandbox of
   * the run's, such as a self-run's verifier, routed the same way off its own bridge network; the relay's by default.
   */
  routeSandbox(
    target?: Pick<DockerRelayContext, 'sandboxId' | 'network'>,
  ): Promise<void>;
  /** False when the relay didn't take the phase, or its mitmdump has stopped. */
  setPhase(phase: RelayPhase): Promise<boolean>;
  /** How many live calls the relay has recorded, for telling the calls of two sandboxes routed in turn apart. */
  recorded(): number;
  /**
   * Stops relaying and reads the live calls. `failed` says the relay can't vouch for them: it stopped or crashed,
   * recorded past its cap, or wrote a line that doesn't parse.
   */
  finish(): Promise<{ calls: LiveCall[]; failed: boolean }>;
  /** Removes the relay, its internal network, the sandbox's bridge network once free, and the calls' directory. */
  destroy(): Promise<void>;
}

/** The relay's mitmdump port, on its loopback only. */
const MITM_PORT = 18443;
/** The most calls the relay records; past it, one overflow line. */
const MAX_CALLS = 10_000;
/** How long the relay may take to start serving. */
const START_TIMEOUT_MS = 60_000;

/** Refuses a run whose relay couldn't start or route the sandbox: an infrastructure failure, never the agent's. */
export class DockerRelayError extends Error {
  override readonly name = 'DockerRelayError';
}

/** `docker` that throws `DockerRelayError`, naming `what`, unless it exits 0. */
async function must(
  what: string,
  args: string[],
  options?: Parameters<typeof docker>[1],
): Promise<DockerResult> {
  const r = await docker(args, options);
  if (r.exitCode !== 0)
    throw new DockerRelayError(
      `${what} failed: ${firstLine(failureReason(r))}`,
    );
  return r;
}

/** Writes `content` to `path` in `container` through standard input, so it never appears in a process listing. */
function writeInto(container: string, path: string, content: string) {
  return must(
    `writing ${path} into the relay`,
    [
      'exec',
      '--interactive',
      container,
      'bash',
      '-c',
      'umask 077 && cat > "$1"',
      'bash',
      path,
    ],
    { input: content },
  );
}

/** The container's address and MAC on `network` (an id), from `docker inspect`. */
async function endpoint(
  container: string,
  network: string,
): Promise<{ ip: string; mac: string }> {
  const r = await must(`inspecting ${container}`, [
    'inspect',
    '--type',
    'container',
    '--format',
    '{{json .NetworkSettings.Networks}}',
    container,
  ]);
  const networks = JSON.parse(r.stdout) as Record<
    string,
    { NetworkID?: string; IPAddress?: string; MacAddress?: string }
  >;
  const found = Object.values(networks).find((n) => n.NetworkID === network);
  if (!found?.IPAddress || !found.MacAddress)
    throw new DockerRelayError(
      `${container} has no address on the relay's internal network`,
    );
  return { ip: found.IPAddress, mac: found.MacAddress };
}

/**
 * Starts the relay beside the sandbox `context` names, serving `options.keys`, and returns once it serves and its
 * CA certificate is read. Removes whatever it made when it can't start.
 */
export async function startDockerRelay(
  context: DockerRelayContext,
  options: DockerRelayOptions,
): Promise<DockerRelay> {
  const outDir = mkdtempSync(join(tmpdir(), 'agentpicks-relay-'));
  const name = ownContainerName('agentpicks-relay');
  const labels = (value: string, extra: Record<string, string> = {}) =>
    Object.entries({
      ...context.labels,
      [DOCKER_SANDBOX_LABEL]: value,
      [DOCKER_SANDBOX_EXPIRES_LABEL]: String(context.expires),
      ...extra,
    }).flatMap(([key, v]) => ['--label', `${key}=${v}`]);
  let internal: string | null = null;
  // The relay, then its network, then (once the sandbox is gone too) the sandbox's bridge, which the relay held.
  const removeAll = async ({ bridge }: { bridge: boolean }) => {
    const rm = await docker(['rm', '--force', name]);
    if (rm.exitCode !== 0 && !/no such container/i.test(rm.stderr))
      throw new DockerRelayError(
        `removing the relay ${name} failed: ${failureReason(rm)}`,
      );
    if (internal) await removeSandboxNetwork(internal);
    if (bridge) await removeSandboxNetwork(context.network);
    rmSync(outDir, { recursive: true, force: true });
  };
  try {
    internal = (
      await must("creating the relay's internal network", [
        'network',
        'create',
        '--internal',
        '--driver',
        'bridge',
        ...labels('network'),
        name,
      ])
    ).stdout.trim();
    const lifetimeSec = Math.max(
      60,
      context.expires - Math.floor(Date.now() / 1000),
    );
    // NET_ADMIN is the relay's own, for its routing rule and IP_TRANSPARENT listeners; the sandbox never holds it.
    await must(`starting the relay from ${context.image}`, [
      'run',
      '--detach',
      '--rm',
      '--name',
      name,
      '--network',
      context.network,
      '--cap-add',
      'NET_ADMIN',
      '--log-driver',
      'none',
      '--pull',
      'never',
      '--platform',
      context.platform,
      '--tmpfs',
      `${RELAY_ROOT}:rw,mode=0700`,
      '--volume',
      `${outDir}:${RELAY_OUT}:z`,
      '--cpus',
      '1',
      '--memory',
      '1g',
      '--memory-swap',
      '1g',
      '--pids-limit',
      '512',
      ...labels('relay', { [DOCKER_SANDBOX_NETWORK_LABEL]: internal }),
      context.image,
      'sleep',
      String(lifetimeSec),
    ]);
    await must('connecting the relay to its internal network', [
      'network',
      'connect',
      internal,
      name,
    ]);
    const relay = await endpoint(name, internal);
    const ports = [...new Set([80, 443, ...(options.extraPorts ?? [])])].filter(
      (port) => port !== 53,
    );
    await writeInto(name, `${RELAY_ROOT}/relay.py`, RELAY_PY);
    await writeInto(name, `${RELAY_ROOT}/relay_addon.py`, RELAY_ADDON_PY);
    await writeInto(
      name,
      `${RELAY_ROOT}/config.json`,
      JSON.stringify({
        internalMac: relay.mac,
        internalIp: relay.ip,
        keys: options.keys,
        ports,
        allowPrivate: options.allowPrivateHosts ?? false,
        extraCa: options.trustedCa ?? '',
        mitmPort: MITM_PORT,
        calls: `${RELAY_OUT}/${RELAY_CALLS_FILE}`,
        maxCalls: MAX_CALLS,
      }),
    );
    await must('starting the relay', [
      'exec',
      '--detach',
      name,
      RELAY_PYTHON,
      '-I',
      `${RELAY_ROOT}/relay.py`,
      'serve',
    ]);
    await waitUntilServing(name, outDir);
    const caCert = (
      await must("reading the relay's CA certificate", [
        'exec',
        name,
        'cat',
        `${RELAY_ROOT}/mitm/mitmproxy-ca-cert.pem`,
      ])
    ).stdout;
    return relayHandle({
      context,
      name,
      internal,
      relay,
      outDir,
      caCert,
      destroy: () => removeAll({ bridge: true }),
    });
  } catch (error) {
    // The sandbox still holds its bridge network, which its own destroy removes.
    await Promise.allSettled([removeAll({ bridge: false })]);
    throw error;
  }
}

/** Waits for the relay's ready file in the host directory, which also proves the relay can write there. */
async function waitUntilServing(name: string, outDir: string) {
  const deadline = Date.now() + START_TIMEOUT_MS;
  for (let tick = 0; Date.now() < deadline; tick++) {
    if (existsSync(join(outDir, RELAY_READY_FILE))) return;
    // The failure file is read less often: each read is a docker exec.
    if (tick % 8 === 7) {
      const failed = await docker([
        'exec',
        name,
        'cat',
        `${RELAY_ROOT}/failed`,
      ]);
      if (failed.exitCode === 0)
        throw new DockerRelayError(
          `the relay container didn't start: ${failed.stdout.trim()}`,
        );
    }
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new DockerRelayError(
    `the relay container didn't start serving within ${START_TIMEOUT_MS / 1000} seconds`,
  );
}

function relayHandle(made: {
  context: DockerRelayContext;
  name: string;
  internal: string;
  relay: { ip: string; mac: string };
  outDir: string;
  caCert: string;
  destroy: () => Promise<void>;
}): DockerRelay {
  const { context, name, internal, relay, outDir } = made;
  const recorded = () => {
    const path = join(outDir, RELAY_CALLS_FILE);
    const text = existsSync(path) ? readFileSync(path, 'utf8') : '';
    const calls: LiveCall[] = [];
    let unreadable = false;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        unreadable = true;
        continue;
      }
      const call = liveCallSchema.safeParse(parsed);
      if (call.success) calls.push(call.data);
      else unreadable = true;
    }
    return { calls, unreadable };
  };
  const control = async (...command: string[]) => {
    const r = await docker(
      [
        'exec',
        name,
        RELAY_PYTHON,
        '-I',
        `${RELAY_ROOT}/relay.py`,
        'control',
        ...command,
      ],
      { timeoutMs: 60_000 },
    );
    return r.exitCode === 0 && r.stdout.trim() === 'ok';
  };
  return {
    caCert: made.caCert,
    async routeSandbox(target = context) {
      const { sandboxId } = target;
      await must('moving the sandbox off its bridge network', [
        'network',
        'disconnect',
        target.network,
        sandboxId,
      ]);
      await must("moving the sandbox onto the relay's network", [
        'network',
        'connect',
        internal,
        sandboxId,
      ]);
      const sandbox = await endpoint(sandboxId, internal);
      await must(
        "setting the sandbox's default route to the relay",
        [
          'run',
          '--rm',
          '--name',
          ownContainerName('agentpicks-relay'),
          '--network',
          `container:${sandboxId}`,
          '--cap-drop',
          'ALL',
          '--cap-add',
          'NET_ADMIN',
          '--log-driver',
          'none',
          '--pull',
          'never',
          '--platform',
          context.platform,
          ...Object.entries({
            ...context.labels,
            [DOCKER_SANDBOX_LABEL]: 'relay',
            [DOCKER_SANDBOX_EXPIRES_LABEL]: String(context.expires),
          }).flatMap(([key, v]) => ['--label', `${key}=${v}`]),
          context.image,
          RELAY_PYTHON,
          '-I',
          '-c',
          ROUTE_PY,
          sandbox.mac,
          relay.ip,
        ],
        { timeoutMs: 120_000 },
      );
      await must(
        "pointing the sandbox's DNS at the relay",
        [
          'exec',
          '--interactive',
          '--user',
          'root',
          sandboxId,
          'bash',
          '-c',
          'cat > /etc/resolv.conf',
        ],
        { input: `nameserver ${relay.ip}\noptions ndots:0\n` },
      );
      const probe = await docker(
        [
          'exec',
          sandboxId,
          'timeout',
          '10',
          'bash',
          '-c',
          `exec 3<>/dev/tcp/${RELAY_PROBE_ADDRESS}/443`,
        ],
        { timeoutMs: 30_000 },
      );
      if (probe.exitCode !== 0)
        throw new DockerRelayError(
          "the sandbox can't reach its relay container through Docker's internal network. Docker on this machine may filter traffic between containers on an internal network (the br_netfilter module with bridge-nf-call-iptables on). Runs with check.keys need that traffic to pass.",
        );
    },
    setPhase: (phase) => control('phase', phase),
    recorded: () => recorded().calls.length,
    async finish() {
      const stopped = await control('phase', 'stopped');
      const { calls, unreadable } = recorded();
      return { calls, failed: !stopped || unreadable };
    },
    destroy: made.destroy,
  };
}
