/**
 * ABOUTME: One self-run, through the same lifecycle as a managed run (`runInSandbox`): a fresh
 * container from the image holding the host's agent version, the customer's credentials reach the agent, and
 * a completed run's artifacts are redacted together, once all are read, and written as its bundle.
 * The project is the test's starter, or the customer's repository at one commit. The egress IP
 * and image digest are read from the container before setup; sign-in files are written only once
 * setup has finished, just before the agent starts. A `use` run runs with early stop off and, unless --no-check, its
 * success check on the untouched test app before the sign-in files are written and on the tree the agent left once its
 * artifacts are collected, and records the check in its manifest.
 */
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';

import { sandboxArchitecture } from '../assets/architecture';
import { shellQuote } from '../assets/script';
import { checkSandboxMinutes, runCheckPhase } from '../assets/self-run-check';
import type { BundleCheck } from '../bundle/schema';
import { isVersionedAgent } from '../run/agent-version';
import { redactArtifacts } from '../run/artifact-redaction';
import { AGENT_RUN_LIMITS, SANDBOX_LIFETIME_MIN } from '../run/limits';
import { piDirectBaseUrl, piProviderConfig, writePiConfig } from '../run/pi';
import {
  agentInvocation,
  judgeAgentExit,
  runInSandbox,
  type SandboxRunJob,
  type SandboxRunResult,
} from '../run/sandbox-run';
import {
  successCheckDefinition,
  successCheckOutcome,
  successCheckParts,
  successCheckRecord,
  type CheckPhaseRead,
} from '../run/success-check';
import { createTraceRedactor } from '../run/trace-redaction';
import type { DockerSandbox } from '../sandbox/docker';
import type { SandboxPlatform } from '../sandbox/platform';
import type { Sandbox, SandboxProvider } from '../sandbox/provider';
import { agentLastWords } from './agent-error';
import type { AgentPlan } from './agent-plan';
import type { ResolvedTest, RunCheck } from './args';
import {
  starterLockDigest,
  writeBundle,
  type BundleSetup,
  type WrittenBundle,
} from './bundle';
import type { AgentCredentials } from './credentials';
import { AgentEndpointError } from './errors';
import type { RepositorySnapshot } from './repository';
import { toolCategory } from './results';
import {
  printedRedactor,
  type RunActivity,
  watchActivity,
} from './run-activity';
import { agentStages, type RunProgress } from './run-progress';

export interface SelfRunInput {
  test: ResolvedTest;
  /** The setup file the run came from, written beside the manifest's fields. */
  setup?: BundleSetup;
  /** A `use` run's success check; absent for any other run, and with --no-check. */
  check?: RunCheck;
  plan: AgentPlan;
  credentials: AgentCredentials;
  /** The customer's repository at the commit to test, in place of the test's starter (`--repo`). */
  repository?: RepositorySnapshot;
  /** Starts sandboxes from the agent's image (`ensureAgentImage`), which holds the runtimes and the agent CLI. */
  provider: SandboxProvider;
  outDir: string;
  /** Whether `outDir` is run's default, which is given a `.gitignore` of `*` when it has none (`writeBundle`). */
  ignoreOutDir?: boolean;
  runner: { name: '@devtune/agentpicks'; version: string };
  host: { os: string; arch: string };
  /** The Docker host's platform, which the sandbox runs natively. */
  platform: SandboxPlatform;
  /**
   * Starts each stage of the run for the person running it, named as "Running Codex". The provider starts the one
   * its sandbox starts in (`agentImageProvider`), after any agent image build.
   */
  stage: RunProgress['stage'];
  /** Where the agent's steps and the early stop's pick go while the agent runs; unset reads none. */
  activity?: RunActivity;
  /** Aborted when the run is interrupted, which stops reading the agent's progress. */
  interrupted?: AbortSignal;
  /** Where the container reads its egress IP, from egressIpUrl; null reads none. */
  egressIpUrl: string | null;
}

export interface SelfRunOutcome {
  runId: string;
  run: SandboxRunResult;
  /** Written only for a run that completed. */
  bundle: WrittenBundle | null;
  /** For a run that failed at the agent, why it stopped (`agentLastWords`); empty otherwise. */
  agentError: string[];
  /** A written use run's success check, as its manifest records it. */
  check?: BundleCheck;
  /**
   * The run's artifact-wide redaction (`redactArtifacts`) of text as it will print (`printedRedactor`), for text
   * rendered from its artifacts: rendering can put back together a secret the artifact held split, as unwrapping a
   * Codex shell command does.
   */
  redact: (text: string) => string;
}

/**
 * Where the egress IP is read from: DevTune's route whose only answer is the caller's address, at the origin of
 * the API root (`usableApiBaseUrl`), so DEVTUNE_API_BASE_URL moves it too. Null with no usable API root.
 */
export function egressIpUrl(apiBaseUrl: string | null): string | null {
  return apiBaseUrl && new URL('/api/public/egress-ip', apiBaseUrl).href;
}

export async function selfRun(input: SelfRunInput): Promise<SelfRunOutcome> {
  const { test, plan, credentials, repository, stage } = input;
  const runId = randomUUID();
  // What a use run's phases run; null when its check has neither the default check nor a command (not_configured).
  const definition = input.check
    ? successCheckDefinition(test.environment.slug, input.check.check) || null
    : null;
  const phases: Record<'baseline' | 'after', CheckPhaseRead | null> = {
    baseline: null,
    after: null,
  };
  // A use run's agent finishes the integration: its success check would mostly read half-done work (spec 49 §3.1).
  const earlyStopGraceSec =
    test.intent === 'use'
      ? null
      : AGENT_RUN_LIMITS[plan.agent.kind].earlyStopGraceSec;
  const job: SandboxRunJob = {
    id: runId,
    environment: test.environment,
    signals: { earlyStop: test.category.earlyStop },
    agent: plan.agent.kind,
    model: plan.model,
    prompt: test.prompt,
    // An agent with no npm release runs its pin.
    ...(isVersionedAgent(plan.agent.kind)
      ? { agentVersion: plan.agent.sandboxVersion }
      : {}),
    ...(repository
      ? {
          repository: {
            packed: repository.packed,
            install: repository.install,
          },
        }
      : {}),
    architecture: sandboxArchitecture(input.platform),
    selfRun: true,
    agentInstalled: true,
    ...(earlyStopGraceSec !== null ? { earlyStopGraceSec } : {}),
    // The sandbox outlives both check phases too.
    ...(definition
      ? {
          sandboxTimeoutMin:
            SANDBOX_LIFETIME_MIN + checkSandboxMinutes(definition),
        }
      : {}),
  };
  const redactMessage = createTraceRedactor(
    Object.fromEntries(
      credentials.secrets.map((value, i) => [`secret${i}`, value]),
    ),
    { names: false },
  );
  const context = { imageDigest: '', egressIp: null as string | null };
  const watch =
    input.activity &&
    watchActivity(input.activity, credentials.secrets, {
      earlyStop: test.category.earlyStop,
      category: toolCategory(test.category.slug, input.setup?.from),
    });

  const run = await runInSandbox(job, input.provider, {
    configure: () => credentials.env,
    // Artifacts are redacted together after the run (`redactArtifacts`), since a secret the
    // agent wrote is found by reading all of them; errors and output are redacted here.
    redact: (text, artifact) => (artifact ? text : redactMessage(text)),
    async afterUpload(box) {
      context.egressIp = await readEgressIp(box, input.egressIpUrl);
      for (const endpoint of credentials.endpoints) {
        const result = await box.exec(
          `curl --noproxy '*' --globoff --head --silent --show-error --output /dev/null --max-time 10 --url ${shellQuote(new URL(endpoint.url).origin)}`,
          { timeoutSec: 15 },
        );
        if (result.exitCode !== 0) {
          const reasons: Record<number, string> = {
            6: `could not resolve ${new URL(endpoint.url).hostname}`,
            7: 'could not connect',
            28: 'no answer in 10 s',
            35: 'TLS handshake failed',
            60: 'TLS certificate verification failed',
          };
          const reason =
            reasons[result.exitCode] ??
            (result.stderr.trim().replace(/^curl: \(\d+\)\s*/, '') ||
              `curl exit ${result.exitCode}`);
          const advice =
            result.exitCode === 6
              ? 'Names only your network knows (a LAN, mDNS .local or Tailscale MagicDNS name) may not resolve inside the sandbox: use its IP address instead, and check the sandbox can reach that address.'
              : result.exitCode === 35 || result.exitCode === 60
                ? 'Use a certificate from a publicly trusted CA, or plain HTTP on your network, then try again.'
                : 'Check that the server is running, listens on an address other than 127.0.0.1, and that no firewall blocks the sandbox, then try again.';
          throw new AgentEndpointError(
            `${plan.agent.name}'s ${endpoint.name} (${endpoint.source}) is ${endpoint.url}, and the sandbox can't reach it: ${reason}. ${advice}`,
          );
        }
      }
      context.imageDigest = isDockerSandbox(box) ? await box.imageDigest() : '';
      stage(
        agentStages.settingUp(
          repository ? 'your repository' : test.environment.slug,
          plan.agent.name,
          plan.agent.sandboxVersion,
        ),
      );
    },
    async beforeAgent(box) {
      // What the setup left: a secret it wrote is masked in the steps shown from the first.
      await watch?.learn(box);
      // Before any credential file is in the sandbox, on the untouched test app.
      if (definition) {
        stage('Checking the test app before the agent starts');
        phases.baseline = await runCheckPhase(box, definition, 'baseline');
      }
      for (const file of credentials.files) {
        await box.writeFile(file.path, file.content);
        const chmod = await box.exec(`chmod 600 ${shellQuote(file.path)}`);
        if (chmod.exitCode !== 0)
          throw new Error(
            `restricting ${file.path} failed: ${chmod.stderr.trim()}`,
          );
      }
      if (plan.agent.kind === 'pi' && plan.provider)
        await writePiConfig(
          box,
          piProviderConfig({
            provider: plan.provider,
            model: plan.model,
            baseUrl: piDirectBaseUrl(plan.provider),
            apiKeyEnv:
              plan.provider === 'anthropic'
                ? 'ANTHROPIC_API_KEY'
                : 'OPENAI_API_KEY',
            authHeader: false,
            reasoning: true,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
          }),
        );
      stage(agentStages.running(plan.agent.name));
    },
    ...(watch ? { watchAgent: watch, interrupted: input.interrupted } : {}),
    afterAgent: () => stage('Collecting what the agent did'),
    invocation: (keyEnv) => agentInvocation(job, keyEnv, plan.modelArg),
    judge: (artifacts) => judgeAgentExit(plan.agent.kind, artifacts),
    // Only after a passed baseline, as a hosted run gates it: a failed or timed-out one already decides the check.
    // check.sh stops what the agent left running and deletes its credential files before the check starts.
    async afterCollect(box) {
      if (!definition || phases.baseline?.result.status !== 'passed') return;
      stage('Checking what the agent left');
      phases.after = await runCheckPhase(box, definition, 'after');
    },
  });

  const redacted = redactArtifacts(run.artifacts, credentials.secrets);
  const { artifacts, counts } = redacted;
  // What the run prints is redacted as it will print (`printedRedactor`).
  const redact = printedRedactor(credentials.secrets, redacted.written);
  // The run's messages were redacted with the credentials as they arrived; mask the secrets
  // its artifacts show it wrote too. A failed run's artifacts are dropped once they say why the
  // agent stopped.
  const messages = {
    error: run.error && redact(run.error),
    agentTail: run.agentTail && redact(run.agentTail),
    destroyError: run.destroyError && redact(run.destroyError),
  };
  if (run.status !== 'ok')
    return {
      runId,
      run: { ...run, ...messages, artifacts: {} },
      bundle: null,
      agentError:
        run.failedStage === 'agent' ? agentLastWords(artifacts, redact) : [],
      redact,
    };
  const check = input.check
    ? successCheckRecord(
        definition,
        successCheckOutcome({
          configured: definition !== null,
          ran: successCheckParts(definition),
          ...phases,
          change: {
            patch: run.artifacts['diff.patch'] ?? '',
            whole:
              run.artifacts['diff.patch'] !== undefined &&
              run.artifacts['diff-truncated.txt'] === undefined,
          },
          brandDomains: input.check.brandDomains,
        }),
      )
    : undefined;
  const bundle = await writeBundle({
    outDir: input.outDir,
    ignoreOutDir: input.ignoreOutDir,
    manifest: {
      runId,
      runner: input.runner,
      agent: {
        kind: plan.agent.kind,
        version: plan.agent.sandboxVersion,
        model: plan.agent.model,
      },
      host: input.host,
      sandbox: {
        provider: 'docker',
        imageDigest: context.imageDigest,
        egressIp: context.egressIp,
      },
      ...(repository
        ? {
            repository: {
              remoteUrl: repository.remoteUrl,
              commit: repository.commit,
            },
          }
        : {
            stack: {
              slug: test.environment.slug,
              starter: test.environment.starter,
              lockDigest: starterLockDigest(test.environment.starter),
            },
          }),
      request: {
        category: test.category.slug,
        intent: test.intent,
        prompt: run.promptText,
      },
      ...(check ? { check } : {}),
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
    },
    setup: input.setup,
    earlyStop: test.category.earlyStop,
    artifacts,
    counts,
  });
  return {
    runId,
    run: { ...run, ...messages, artifacts },
    bundle,
    agentError: [],
    ...(check ? { check } : {}),
    redact,
  };
}

/**
 * The container's public address, from one request to `url` made inside it before setup: a plain-text address,
 * surrounding whitespace allowed. Null when it can't be read, an error status (a DevTune without the route answers
 * 404) included, which never fails the run, and null without a request when there is no `url`.
 */
export async function readEgressIp(
  box: Sandbox,
  url: string | null,
): Promise<string | null> {
  if (!url) return null;
  try {
    const r = await box.exec(`curl -fsS --max-time 10 ${shellQuote(url)}`, {
      timeoutSec: 20,
    });
    const ip = r.stdout.trim();
    return r.exitCode === 0 && isIP(ip) !== 0 ? ip : null;
  } catch {
    // The exec itself failed (a docker error); the address stays unknown.
    return null;
  }
}

function isDockerSandbox(box: Sandbox): box is DockerSandbox {
  return 'imageDigest' in box && typeof box.imageDigest === 'function';
}
