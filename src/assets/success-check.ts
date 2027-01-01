/**
 * ABOUTME: The success check's in-sandbox runner: check.sh, which runs a test app's default check and the customer's
 * check command once per phase (`baseline` on a throwaway copy of the untouched app before the agent starts, `after`
 * on the tree the agent left) behind its own logging proxy and with no agent credential, and starts runner.py
 * (`success-check-runner.ts`) for the steps and the command. Written into the sandbox when a check starts, never with
 * the run's other assets, so no environment's fingerprint covers it.
 */
import {
  CREATED_WORK_JS_PATH,
  CREATED_WORK_PATH,
} from '../catalogue/created-work';
import {
  checksCreatedWork,
  type DefaultSuccessCheck,
  SUCCESS_CHECK_LIMIT_SEC,
  SUCCESS_CHECK_VERSION,
} from '../catalogue/success-checks';
import { CREATED_WORK_CJS } from './created-work-js';
import { CREATED_WORK_PY } from './created-work-scripts';
import { SANDBOX_ROOT, script } from './script';
import { LOGGER_PY } from './static-scripts';
import { CHECK_RUNNER_PY } from './success-check-runner';

export type SuccessCheckPhase = 'baseline' | 'after';

/** Where the check's scripts live in the sandbox, outside `out/`, which the agent's artifacts are read from. */
export const CHECK_ROOT = `${SANDBOX_ROOT}/check`;

/** One phase's directory: its spec, result, output (the default steps' in output.log, the command's in custom.log) and proxy logs. */
export const checkDir = (phase: SuccessCheckPhase) => `${CHECK_ROOT}/${phase}`;

/**
 * Seconds a phase can take beyond its steps' limit: copying the untouched app for the baseline, starting and stopping
 * the proxy, and removing the copy.
 */
export const CHECK_OVERHEAD_SEC = 120;

/**
 * The agent CLIs' own config and auth files, under the sandbox user's home and the run's agent homes: Claude Code's,
 * the auth file `codex login --with-api-key` writes, and the Codex, Pi, Muse Code and OpenCode homes the runner sets, and the Antigravity CLI's `~/.gemini`.
 * Deleted before the after-check, so no file the check can read holds a key or the model proxy token.
 */
export const AGENT_CREDENTIAL_PATHS = [
  '"$HOME/.claude"',
  '"$HOME/.claude.json"',
  '"$HOME"/.claude.json.*',
  '"$HOME/.config/claude"',
  '"$HOME/.codex"',
  '"$HOME/.local/share/opencode"',
  '"$HOME/.config/opencode"',
  '"$HOME/.gemini"',
  `${SANDBOX_ROOT}/codex-home`,
  `${SANDBOX_ROOT}/pi-home`,
  `${SANDBOX_ROOT}/muse-home`,
  `${SANDBOX_ROOT}/opencode-home`,
];

/**
 * `bash check.sh <baseline|after> [nonce]`: runs one phase at most once per sandbox (a repeated start exits) and ends
 * by writing `result.json`, after the proxy has stopped and the baseline's copy is gone, so a result means nothing of
 * the check is left running. An after phase's result carries its start's nonce, given only on this command line.
 * The nonce stops a `result.json`, `runner.json` or gate written before the check started, by the agent or a
 * process it left running. It does not stop the agent, root in the sandbox, from replacing the check's runtime (its
 * python3, mitmdump or bash), which sees the nonce, so a self-run's after phase (`runVerifiedCheck`) and a hosted
 * run's (its own durable steps) run in a fresh verifier sandbox instead, with no nonce. A free run's build check, and a
 * hosted after phase started before verifiers, run in the agent's sandbox, under a nonce. The steps run under `env -i` with only the runtime, CA and proxy settings: no variable
 * of the agent's reaches them except the after phase's placeholders and values named in AGENT_PICKS_CHECK_KEYS. Before the after-check, the agent's session and the processes it left
 * running are stopped (`STOP_AGENT_SH`) and its credential files are deleted. AGENT_PICKS_CHECK_ROOT, AGENT_PICKS_APP and AGENT_PICKS_CHECK_PYTHON override the paths, and
 * AGENT_PICKS_CHECK_NO_PROXY skips the proxy and AGENT_PICKS_CHECK_PROXY_PORT moves the port the steps are sent to,
 * for tests only. NODE_USE_ENV_PROXY has Node's native fetch use the proxy settings, which it otherwise ignores.
 */
export const CHECK_SH = [
  script`#!/usr/bin/env bash
set -uo pipefail
PHASE="$\{1:?baseline|after}"; NONCE="$\{2:-}"
S=/opt/agent-picks
ROOT="$\{AGENT_PICKS_CHECK_ROOT:-$S/check}"; C="$ROOT/$PHASE"; APP="$\{AGENT_PICKS_APP:-/work/app}"
PY="$\{AGENT_PICKS_CHECK_PYTHON:-$S/python/bin/python3}"
export HOME="$\{HOME:-/root}"
mkdir -p "$C"
mkdir "$C/.started" 2>/dev/null || exit 0
fail() { printf '{"status":"error","reason":"%s"%s}\n' "$1" "$\{NONCE:+,\"nonce\":\"$NONCE\"}" > "$C/result.json.tmp" && mv "$C/result.json.tmp" "$C/result.json"; }
if [ "$PHASE" = after ]; then
  # Whatever the agent left running holds its environment, the token included, readable in /proc.
  [ -f $S/stop-agent.sh ] && bash $S/stop-agent.sh $S/agent.sid >/dev/null 2>&1`,
  `  rm -rf ${AGENT_CREDENTIAL_PATHS.join(' ')}`,
  script`  WORK="$APP"
else
  # The untouched app is copied, so nothing the build writes reaches the tree the agent starts in.
  WORK="$C/app"
  rm -rf "$WORK"
  cp -a "$APP" "$WORK" || { rm -rf "$WORK"; fail copy; exit 0; }
fi
CP="$\{AGENT_PICKS_CHECK_PROXY_PORT:-18081}"
MITM=
if [ -z "$\{AGENT_PICKS_CHECK_NO_PROXY:-}" ]; then
  $S/bin/mitmdump --set confdir=$S/mitm --set ssl_verify_upstream_trusted_ca=$S/bundle.pem --set listen_host=127.0.0.1 -p "$CP" -q -s "$C/logger.py" > "$C/mitm.log" 2>&1 &
  MITM=$!
  up=
  for i in $(seq 1 40); do (exec 3<>/dev/tcp/127.0.0.1/$CP) 2>/dev/null && { up=1; break; }; sleep 0.25; done
  if [ -z "$up" ]; then kill $MITM 2>/dev/null; [ "$PHASE" = baseline ] && rm -rf "$WORK"; fail proxy; exit 0; fi
fi
P=http://127.0.0.1:$CP
# The after phase receives only the listed placeholders and plain values alongside the runtime settings.
KEYS=()
if [ "$PHASE" = after ]; then
  for k in $\{AGENT_PICKS_CHECK_KEYS:-}; do
    case "$k" in [A-Z]*) ;; *) continue ;; esac
    case "$k" in *[!A-Z0-9_]*) continue ;; esac
    [ -n "$\{!k+x}" ] && KEYS+=("$k=$\{!k}")
  done
fi
env -i HOME="$HOME" USER="$\{USER:-}" LANG=C.UTF-8 TERM=dumb PATH=/usr/local/bin:/usr/bin:/bin \
  HTTPS_PROXY=$P HTTP_PROXY=$P https_proxy=$P http_proxy=$P NO_PROXY=127.0.0.1,localhost no_proxy=127.0.0.1,localhost \
  NODE_EXTRA_CA_CERTS=$S/mitm/mitmproxy-ca-cert.pem SSL_CERT_FILE=$S/bundle.pem REQUESTS_CA_BUNDLE=$S/bundle.pem \
  CURL_CA_BUNDLE=$S/bundle.pem NPM_CONFIG_CAFILE=$S/bundle.pem GIT_SSL_CAINFO=$S/bundle.pem PIP_CERT=$S/bundle.pem \
  AWS_CA_BUNDLE=$S/bundle.pem NODE_USE_SYSTEM_CA=1 NODE_USE_ENV_PROXY=1 CI=1 NEXT_TELEMETRY_DISABLED=1 \
  "$\{KEYS[@]}" "$PY" -I "$ROOT/runner.py" "$C" "$WORK" "$NONCE"
[ -n "$MITM" ] && { kill $MITM 2>/dev/null; wait $MITM 2>/dev/null; }
# Once the proxy has stopped writing, only its refused requests' hosts and statuses join the result.
[ -f "$C/runner.json" ] && "$PY" -I "$ROOT/runner.py" --refused "$C"
[ "$PHASE" = baseline ] && rm -rf "$WORK"
if [ -f "$C/runner.json" ]; then mv "$C/runner.json" "$C/result.json"; else fail runner; fi
`,
].join('\n');

/** At most this many distinct refused hosts and statuses are kept from a phase's proxy log; runner.py holds the same number. */
export const CHECK_REFUSED_CAP = 50;

/** The run's logging proxy addon, writing this phase's requests to its own logs instead of the agent's. */
export function checkLoggerPy(phase: SuccessCheckPhase): string {
  const logs = ['requests.jsonl', 'requests-started.jsonl', 'llm-usage.jsonl'];
  let text = LOGGER_PY;
  for (const name of logs) {
    const from = `"${SANDBOX_ROOT}/out/${name}"`;
    if (!text.includes(from))
      throw new Error(`logger.py no longer writes ${name}`);
    text = text.replaceAll(from, `"${checkDir(phase)}/${name}"`);
  }
  return text;
}

/** The runner version a phase records and the time limit it runs its steps under. */
export interface SuccessCheckLimits {
  version: string;
  limitSec: number;
}

/** This runner's version and limit, which a phase runs under unless its run pinned others. */
export const SUCCESS_CHECK_LIMITS: SuccessCheckLimits = {
  version: SUCCESS_CHECK_VERSION,
  limitSec: SUCCESS_CHECK_LIMIT_SEC,
};

/**
 * The customer's check command as a phase runs it: one bash command line from the app's root, after the default steps,
 * under its own time limit in seconds. A `keyed` one runs once whatever it says, since it calls their product with their
 * test keys.
 */
export interface CustomSuccessCheck {
  command: string;
  limitSec: number;
  keyed?: boolean;
}

/** The user a check's steps run as when they don't run as the runner, and the variables they get beside its own. */
export interface StepUser {
  user: string;
  env: Record<string, string>;
}

/**
 * What the check of one phase reads: its steps, what they depend on, its runner version and its limit, the
 * customer's command when the run has one, and the user its steps run as, with their variables, when they don't run
 * as the runner (`user` and `env`). A check with no command and no user reads exactly as it did before either existed.
 */
export function checkSpecJson(
  check: DefaultSuccessCheck,
  limits: SuccessCheckLimits = SUCCESS_CHECK_LIMITS,
  custom?: CustomSuccessCheck,
  stepUser?: StepUser,
): string {
  return JSON.stringify({
    version: limits.version,
    limitSec: limits.limitSec,
    steps: check.steps,
    dependsOn: check.dependsOn,
    ...(custom
      ? {
          custom: {
            command: custom.command,
            limitSec: custom.limitSec,
            ...(custom.keyed ? { keyed: true } : {}),
          },
        }
      : {}),
    ...(stepUser ? { user: stepUser.user, env: stepUser.env } : {}),
  });
}

/** The files a phase's check writes into the sandbox before it starts, in order; `stepUser` runs its steps. */
export function successCheckAssets(
  check: DefaultSuccessCheck,
  phase: SuccessCheckPhase,
  limits: SuccessCheckLimits = SUCCESS_CHECK_LIMITS,
  custom?: CustomSuccessCheck,
  stepUser?: StepUser,
): { path: string; content: string }[] {
  return [
    { path: `${CHECK_ROOT}/check.sh`, content: CHECK_SH },
    { path: `${CHECK_ROOT}/runner.py`, content: CHECK_RUNNER_PY },
    ...(checksCreatedWork(check.steps)
      ? [
          { path: CREATED_WORK_PATH, content: CREATED_WORK_PY },
          { path: CREATED_WORK_JS_PATH, content: CREATED_WORK_CJS },
        ]
      : []),
    { path: `${checkDir(phase)}/logger.py`, content: checkLoggerPy(phase) },
    {
      path: `${checkDir(phase)}/check.json`,
      content: checkSpecJson(check, limits, custom, stepUser),
    },
  ];
}

/**
 * The command that starts a phase, detached, and the provider's kill deadline for it: the default steps' `limitSec`
 * and the command's `customLimitSec`, run one after the other, plus the phase's overhead. `nonce` is an after
 * phase's start's, which the phase writes into its result (`successCheckNonce`).
 */
export function successCheckCommand(
  phase: SuccessCheckPhase,
  limitSec: number = SUCCESS_CHECK_LIMIT_SEC,
  customLimitSec = 0,
  nonce?: string,
) {
  return {
    command: `bash ${CHECK_ROOT}/check.sh ${phase}${nonce ? ` ${nonce}` : ''}`,
    timeoutSec: limitSec + customLimitSec + CHECK_OVERHEAD_SEC,
  };
}
