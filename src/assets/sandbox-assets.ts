/**
 * ABOUTME: Builds the files a run uploads before setup and the files a self-run's agent
 * image uses to install one CLI. Only full setup needs the shared tools lock uploaded.
 */
import type { EarlyStopPatterns } from '../catalogue/early-stop';
import type {
  EnvironmentDefinition,
  StarterKey,
} from '../catalogue/environments';
import { packEntries } from '../locks/locked-files';
import type { AgentKind } from '../run/agent-kind';
import { type AgentPins, CODE_AGENT_PINS } from '../run/agent-pins';
import { agentVersionInstallScript } from '../run/agent-version';
import {
  RUN_ANTIGRAVITY_SH,
  installAntigravityScript,
} from '../run/antigravity';
import {
  RUN_MUSE_SELF_RUN_SH,
  RUN_MUSE_SH,
  installMuseCodeScript,
} from '../run/muse-code';
import { installOpencodeScript, opencodeRunScript } from '../run/opencode';
import { OPENCODE_MODELS_JSON } from '../run/opencode-models';
import { PI_RUN_SH, PI_SETUP_SH } from '../run/pi';
import { AGENT_SESSION_SH, STOP_AGENT_SH } from './agent-session';
import { forArchitecture, type SandboxArchitecture } from './architecture';
import { CAPTURE_SOURCES_PY } from './capture-sources';
import {
  buildMakeEnvScript,
  buildWatchPickScript,
  starterImageInstallScript,
} from './environment-scripts';
import { lockedStarter } from './locked-starter';
import {
  buildRepositoryMakeEnvScript,
  type SandboxRepository,
} from './repository-scripts';
import { SANDBOX_ROOT } from './script';
import {
  agentLayerInstallScript,
  installedSetupScript,
  LOGGER_PY,
  RUN_AGENT_SH,
  SETUP_SH,
} from './static-scripts';

export interface SandboxAsset {
  path: string;
  content: string;
}

export interface SandboxAssetOptions {
  /** The CLI version to install in the agent image or during full setup. */
  agentVersion?: string;
  /** Lay down this repository instead of the environment's starter (`agentpicks run --repo`). */
  repository?: SandboxRepository;
  /** The sandbox's CPU; x86_64 when absent. A self-run on an arm64 host sets aarch64. */
  architecture?: SandboxArchitecture;
  /** A self-run, whose agent reaches its provider on the customer's credentials: Muse Code then launches with no base URL. */
  selfRun?: boolean;
  /**
   * The sandbox starts from an image built from `agentImageAssets` for the same agent, version and architecture, on
   * the sandbox image, which together hold the runtimes, mitmproxy's binaries and the agent CLI: setup.sh skips
   * installing them. A self-run's sandbox does.
   */
  agentInstalled?: boolean;
  /** The agent pin set to install: the one a hosted run's test recorded. This code's (`CODE_AGENT_PINS`) when absent. */
  pins?: AgentPins;
  mcpConnected?: boolean;
}

/**
 * `signals` is the category's (or job's); the sandbox reads only its early-stop patterns.
 * Without options, a run's assets are the managed pipeline's, byte for byte.
 */
export function buildSandboxAssets(
  environment: EnvironmentDefinition,
  signals: { earlyStop: EarlyStopPatterns },
  agent?: AgentKind,
  {
    agentVersion,
    repository,
    architecture = 'x86_64',
    selfRun = false,
    agentInstalled = false,
    pins = CODE_AGENT_PINS,
    mcpConnected = false,
  }: SandboxAssetOptions = {},
): SandboxAsset[] {
  // The customer's own files are copied as committed, never rewritten for the architecture.
  return x86_64Assets(
    environment,
    signals,
    agent,
    agentVersion,
    repository,
    selfRun,
    agentInstalled,
    pins,
    mcpConnected,
  ).map((asset) =>
    asset.path === REPOSITORY_TSV
      ? asset
      : {
          path: asset.path,
          content: forArchitecture(asset.content, architecture, pins),
        },
  );
}

/** The script an agent image's build runs, from `agentImageAssets`. */
export const AGENT_IMAGE_INSTALL_SH = `${SANDBOX_ROOT}/install-agent.sh`;

/**
 * The files a self-run's agent image is built from, on the sandbox image: the agent's own files its install reads,
 * as a run uploads them, and `install-agent.sh`, which runs only the agent's own install steps of setup.sh on them
 * (`agentLayerInstallScript`). The sandbox image supplies the runtimes, mitmproxy and pnpm. Launch-only files are left
 * out, so changing one rebuilds no image; a run uploads them. A sandbox started from the image takes
 * `agentInstalled` with the same agent, version and architecture. Nothing here names an environment, a repository,
 * a request or a credential.
 */
export function agentImageAssets(
  agent: AgentKind,
  {
    agentVersion,
    architecture = 'x86_64',
  }: Pick<SandboxAssetOptions, 'agentVersion' | 'architecture'>,
): SandboxAsset[] {
  return [
    ...agentFiles(agent, agentVersion, false, CODE_AGENT_PINS).filter(
      (file) => !file.launch,
    ),
    {
      path: AGENT_IMAGE_INSTALL_SH,
      content: agentLayerInstallScript(agentInstallLines(agent, agentVersion)),
    },
  ].map((asset) => ({
    path: asset.path,
    content: forArchitecture(asset.content, architecture),
  }));
}

/**
 * The starter a self-run keeps installed in an image of its own (`starterImage`). Rails alone: saving its image takes
 * no longer than one of its installs, where the other starters' takes longer than several of theirs.
 */
export const SAVED_STARTER: StarterKey = 'rails';

/** The script a starter image's build runs, from `starterImageAssets`, then removes. */
export const STARTER_IMAGE_INSTALL_SH = `${SANDBOX_ROOT}/install-starter.sh`;

/**
 * What a starter image's build copies in and runs. BuildKit describes each step's cache record by it, and no other
 * build's steps read the same, so they name the build cache `cleanupDocker` removes.
 */
export const STARTER_IMAGE_COPY = 'agentpicks-starter/ /';
export const STARTER_IMAGE_RUN = `bash ${STARTER_IMAGE_INSTALL_SH} && rm -f ${STARTER_IMAGE_INSTALL_SH}`;

/**
 * The files the starter image is built from, on an agent's image: the committed starter and its locks, as a run uploads
 * them, and `install-starter.sh` (`starterImageInstallScript`). Nothing here names a repository, a request or a
 * credential.
 */
export function starterImageAssets(): SandboxAsset[] {
  return [
    ...starterFiles(SAVED_STARTER),
    {
      path: STARTER_IMAGE_INSTALL_SH,
      content: starterImageInstallScript(SAVED_STARTER),
    },
  ];
}

const REPOSITORY_TSV = `${SANDBOX_ROOT}/repository.tsv`;

function x86_64Assets(
  environment: EnvironmentDefinition,
  signals: { earlyStop: EarlyStopPatterns },
  agent: AgentKind | undefined,
  agentVersion: string | undefined,
  repository: SandboxRepository | undefined,
  selfRun: boolean,
  agentInstalled: boolean,
  pins: AgentPins,
  mcpConnected: boolean,
): SandboxAsset[] {
  const installLines = agentInstallLines(agent, agentVersion);
  const setup =
    installLines.length > 0
      ? SETUP_SH.replace(
          't1=$(date +%s)',
          () => `${installLines.join('\n')}\nt1=$(date +%s)`,
        )
      : SETUP_SH;
  const launch = agent ? AGENT_LAUNCH[agent] : undefined;
  const runAgent =
    agent === 'opencode'
      ? opencodeRunScript(RUN_AGENT_SH, agentVersion ?? pins.opencode.version)
      : launch
        ? RUN_AGENT_SH.replace(
            'else\n  printenv OPENAI_API_KEY',
            () => `elif [ "$AGENT" = ${launch[0]} ]; then
  setsid -w bash $S/agent-session.sh $S/agent.sid timeout "$TIMEOUT" bash $S/${launch[1]} "$MODEL" "$PROMPT_FILE" > $OUT/transcript.jsonl 2> $OUT/agent.err
  code=$?
else
  printenv OPENAI_API_KEY`,
          )
        : agent === 'claude_code' && mcpConnected
          ? RUN_AGENT_SH.replace(
              'claude -p ',
              'claude --strict-mcp-config --mcp-config "$S/mcp.json" -p ',
            )
          : RUN_AGENT_SH;
  return [
    ...agentFiles(agent, agentVersion, selfRun, pins),
    {
      path: `${SANDBOX_ROOT}/setup.sh`,
      content: agentInstalled ? installedSetupScript(setup) : setup,
    },
    {
      path: `${SANDBOX_ROOT}/make-env.sh`,
      content: repository
        ? buildRepositoryMakeEnvScript(repository.install)
        : buildMakeEnvScript(environment, {
            reuseInstalled:
              agentInstalled && environment.starter === SAVED_STARTER,
          }),
    },
    {
      path: `${SANDBOX_ROOT}/run-agent.sh`,
      content: runAgent,
    },
    { path: `${SANDBOX_ROOT}/agent-session.sh`, content: AGENT_SESSION_SH },
    { path: `${SANDBOX_ROOT}/stop-agent.sh`, content: STOP_AGENT_SH },
    { path: `${SANDBOX_ROOT}/logger.py`, content: LOGGER_PY },
    { path: `${SANDBOX_ROOT}/capture-sources.py`, content: CAPTURE_SOURCES_PY },
    ...(agentInstalled ? [] : [agentToolsAsset(pins)]),
    ...(repository
      ? [{ path: REPOSITORY_TSV, content: repository.packed }]
      : starterFiles(environment.starter)),
    {
      path: `${SANDBOX_ROOT}/watch-pick.sh`,
      content: buildWatchPickScript(signals.earlyStop),
    },
  ];
}

const AGENT_INSTALL_LINE: Partial<Record<AgentKind, string>> = {
  opencode: 'source $S/install-opencode.sh',
  pi: '. $S/pi-setup.sh',
  muse_code: '. $S/install-muse-code.sh',
  antigravity: '. $S/install-antigravity.sh',
};

const AGENT_LAUNCH: Partial<Record<AgentKind, readonly [string, string]>> = {
  pi: ['pi', 'run-pi.sh'],
  muse_code: ['muse', 'run-muse.sh'],
  antigravity: ['agy', 'run-antigravity.sh'],
};

/** The agent-specific install lines inserted into setup.sh and install-agent.sh, in order. */
function agentInstallLines(
  agent: AgentKind | undefined,
  agentVersion: string | undefined,
): string[] {
  const lines: string[] = [];
  if (agent && AGENT_INSTALL_LINE[agent]) lines.push(AGENT_INSTALL_LINE[agent]);
  if (agent && agentVersion) lines.push('source $S/install-agent-version.sh');
  return lines;
}

/**
 * The agent's own files, which its install and its launch read, the install's from `pins`; `launch` marks the ones
 * only its launch reads.
 */
function agentFiles(
  agent: AgentKind | undefined,
  agentVersion: string | undefined,
  selfRun: boolean,
  pins: AgentPins,
): (SandboxAsset & { launch?: boolean })[] {
  return [
    ...(agent && agentVersion
      ? [
          {
            path: `${SANDBOX_ROOT}/install-agent-version.sh`,
            content: agentVersionInstallScript(agent, agentVersion),
          },
        ]
      : []),
    ...(agent === 'pi'
      ? [
          {
            path: `${SANDBOX_ROOT}/pi-tools.tsv`,
            content: packEntries(pins.piTools.files),
          },
          { path: `${SANDBOX_ROOT}/pi-setup.sh`, content: PI_SETUP_SH },
          {
            path: `${SANDBOX_ROOT}/run-pi.sh`,
            content: PI_RUN_SH,
            launch: true,
          },
        ]
      : []),
    ...(agent === 'muse_code'
      ? [
          {
            path: `${SANDBOX_ROOT}/install-muse-code.sh`,
            content: installMuseCodeScript(pins.museCode),
          },
          {
            path: `${SANDBOX_ROOT}/run-muse.sh`,
            content: selfRun ? RUN_MUSE_SELF_RUN_SH : RUN_MUSE_SH,
            launch: true,
          },
        ]
      : []),
    ...(agent === 'antigravity'
      ? [
          {
            path: `${SANDBOX_ROOT}/install-antigravity.sh`,
            content: installAntigravityScript(pins.antigravity),
          },
          {
            path: `${SANDBOX_ROOT}/run-antigravity.sh`,
            content: RUN_ANTIGRAVITY_SH,
            launch: true,
          },
        ]
      : []),
    ...(agent === 'opencode'
      ? [
          {
            path: `${SANDBOX_ROOT}/opencode-models.json`,
            content: OPENCODE_MODELS_JSON,
            launch: true,
          },
          {
            path: `${SANDBOX_ROOT}/install-opencode.sh`,
            content: installOpencodeScript(pins.opencode),
          },
          {
            path: `${SANDBOX_ROOT}/opencode-tools.tsv`,
            content: packEntries(pins.opencode.lock.files),
          },
        ]
      : []),
  ];
}

/** Full setup unpacks the pin set's lock for Claude Code, Codex and pnpm. */
function agentToolsAsset(pins: AgentPins): SandboxAsset {
  return {
    path: `${SANDBOX_ROOT}/agent-tools.tsv`,
    content: packEntries(pins.agentTools.files),
  };
}

/** The committed starter and its locks, packed for make-env.sh. */
function starterFiles(key: StarterKey): SandboxAsset[] {
  const starter = lockedStarter(key);
  return [
    {
      path: `${SANDBOX_ROOT}/starter.tsv`,
      content: packEntries(starter.files),
    },
    {
      path: `${SANDBOX_ROOT}/starter-locks.tsv`,
      content: packEntries(starter.locks),
    },
  ];
}
