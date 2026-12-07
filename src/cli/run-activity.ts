/**
 * ABOUTME: What a self-run shows of its agent while it works: each new step of the transcript, rendered as
 * `agentpicks inspect --transcript` renders it and redacted as the bundle will be, a Codex command as it starts, and
 * the early stop's first sight of a pick, with the tool it picked where the dependency manifests name one. Turns the
 * updates `runInSandbox` reads while the agent runs (`SandboxRunHooks.watchAgent`) into those calls, redacting with
 * the secrets known before the agent starts too.
 */
import { readWatchPick } from '../assets/watch-pick-rule';
import { CATALOGUE_TOOL_IDENTITIES } from '../catalogue/category-tools.generated';
import type { EarlyStopPatterns } from '../catalogue/early-stop';
import {
  secretsRedactor,
  WRITTEN_SECRETS_LIMIT,
} from '../run/artifact-redaction';
import type { AgentWatch } from '../run/sandbox-run';
import { writtenSecrets } from '../run/written-secrets';
import type { Sandbox } from '../sandbox/provider';
import { transcriptLines } from './inspect-command';
import { readTranscript } from './inspect-read';
import { oneLine, pickedTools } from './results';
import { printable } from './terminal-text';

/** Where a self-run sends what its agent is doing. Without `step` and `started` (CI), no step text is read. */
export interface RunActivity {
  /** One new step, as the lines `inspect --transcript` prints for it and as one line for a status line, redacted. */
  step?(lines: string[], status: string): void;
  /** A step the agent has started but not finished (a Codex command), as one line, redacted. */
  started?(status: string): void;
  /**
   * The early stop saw a pick and stops the agent `graceLeftSec` from now. `tool` names what it picked, redacted, or is
   * null when the pick wasn't an install the manifests show. Called at most once a run.
   */
  pickSeen(graceLeftSec: number, tool: string | null): void;
}

/** The patterns a run's early stop watches for, and the category whose tools name its packages (`toolCategory`). */
export interface PickNaming {
  earlyStop: EarlyStopPatterns;
  category: string | null;
}

/**
 * The project's secret files after setup: its dotenv files (to three directories deep, outside node_modules), each as
 * a diff that adds it, so the bundle's rules (`writtenSecrets`) read their secrets as they read a written `.env` in the
 * diff; then a NUL and the contents of Rails' key files (`config/master.key`, `config/credentials/*.key`), each a bare
 * secret on its own line. Read-only. Run by bash, it exits non-zero when finding or reading any file fails, so a
 * partial read never counts as the whole.
 */
export const SECRET_FILES_COMMAND = `set -eo pipefail; cd /work/app; find . -maxdepth 3 -name '.env*' -type f -not -path '*/node_modules/*' -print0 | while IFS= read -r -d '' f; do echo "+++ b/\${f#./}"; head -c 1000000 "$f" | sed 's/^/+/'; echo; done; printf '\\0'; for f in config/master.key config/credentials/*.key; do if [ -f "$f" ]; then head -c 10000 "$f"; echo; fi; done`;

/** How long reading the project's dotenv files may take before the run goes on without them. */
const SECRET_FILES_READ_MS = 10_000;

/**
 * The project's dependency manifests now and at its first commit, as a run's `package-json.txt`, `manifests.txt` and
 * `baseline-manifests.txt` hold them (run-agent.sh writes those the same way), each followed by a NUL: what the early
 * stop's install check reads. Read-only. Without the app or its first commit it prints nothing, since every dependency
 * would read as added.
 */
export const PICK_MANIFESTS_COMMAND = `cd /work/app || exit 0; BASE=$(git rev-list --max-parents=0 HEAD 2>/dev/null | tail -1); [ -n "$BASE" ] || exit 0; find . -name package.json -not -path '*/node_modules/*' -maxdepth 3 | while read f; do echo "=== $f"; cat "$f"; done; printf '\\0'; for f in Gemfile requirements.txt requirements-dev.txt pyproject.toml; do [ -f "$f" ] && { echo "=== $f"; cat "$f"; }; done; printf '\\0'; { git ls-tree -r --name-only "$BASE" 2>/dev/null | grep -E '^([^/]+/){0,2}package\\.json$' | grep -v node_modules/; echo Gemfile; echo requirements.txt; echo requirements-dev.txt; echo pyproject.toml; } | while read f; do git cat-file -e "$BASE:$f" 2>/dev/null && { echo "=== $f"; git show "$BASE:$f"; }; done; printf '\\0'`;

/** How long reading the manifests for a pick's tool may take before the pick shows without it. */
const PICK_TOOL_READ_MS = 3000;

/**
 * The tool an install pick added, by the watcher's own rule (`readWatchPick`) on the manifests now
 * (`PICK_MANIFESTS_COMMAND`): each package's catalogue display name where it maps to a tool (`pickedTools`), else the
 * package, joined by ` + `. Null when the manifests show no added package or can't be read in `PICK_TOOL_READ_MS`.
 */
export async function pickedTool(
  box: Sandbox,
  naming: PickNaming,
): Promise<string | null> {
  try {
    const r = await box.exec(PICK_MANIFESTS_COMMAND, {
      signal: AbortSignal.timeout(PICK_TOOL_READ_MS),
    });
    const [final, others, baseline, end] = r.stdout.split('\0');
    if (end === undefined) return null;
    const pick = readWatchPick(
      {
        'package-json.txt': final!,
        'manifests.txt': others!,
        'baseline-manifests.txt': baseline!,
      },
      naming.earlyStop,
    );
    if (pick.status !== 'picked' || pick.signal !== 'package') return null;
    return pickedTools(pick.packages, naming.category)
      .map((key) => CATALOGUE_TOOL_IDENTITIES[key]?.displayName ?? key)
      .join(' + ');
  } catch {
    // The pick shows without its tool.
    return null;
  }
}

/**
 * A self-run's live view of its agent: the `watchAgent` hook, reading the transcript only for an activity with steps,
 * and `learn`, which reads secrets the setup wrote.
 */
export interface ActivityWatch extends AgentWatch {
  /**
   * Reads the project's secret files once (`SECRET_FILES_COMMAND`), after setup and before the agent starts, so a
   * secret the setup wrote is masked from the first step. Until a read succeeds no step is shown, so a read that fails
   * or takes too long leaves only the pick.
   */
  learn(box: Sandbox): Promise<void>;
}

/**
 * `secretsRedactor` for text the CLI prints: the text made `printable` first, and each secret masked in the forms
 * printing can give it too, `printable` and folded to `oneLine`, so a control or a line break inside a secret can't
 * hide it from redaction and then be stripped or folded to put it back together. Text folded after redaction goes
 * through again.
 */
export function printedRedactor(
  credentials: readonly string[],
  written: readonly string[],
): (text: string) => string {
  const shown = (values: readonly string[]) => [
    ...new Set(values.flatMap((v) => [v, printable(v), oneLine(v)])),
  ];
  const redact = secretsRedactor(shown(credentials), shown(written));
  return (text) => redact(printable(text));
}

/**
 * The live view that sends a run's new steps and its pick to `activity`. Each step is redacted with the bundle's own
 * rules (`secretsRedactor`): the run's `credentials`, the secrets in the project's secret files `learn` read, and every
 * secret the transcript so far shows the agent wrote. Each update holds whole lines, and a step is read from one line,
 * so the steps of the updates together are the transcript's steps, in order. A transcript in a format `inspect`
 * doesn't read shows no steps, and neither does one that wrote more secrets than a bundle can hold.
 */
export function watchActivity(
  activity: RunActivity,
  credentials: readonly string[],
  naming?: PickNaming,
): ActivityWatch {
  let pickSeen = false;
  // The sandbox `learn` was given, where the pick's tool is read.
  let sandbox: Sandbox | null = null;
  // Steps show only once `learn` has read the secret files.
  let ready = false;
  const written = new Set<string>();
  let redact = printedRedactor(credentials, []);
  const add = (found: string[]) => {
    const fresh = found.filter((value) => !written.has(value));
    if (fresh.length === 0) return;
    for (const value of fresh) written.add(value);
    redact = printedRedactor(credentials, [...written]);
  };
  const render = (transcript: string) => {
    const read = readTranscript(transcript);
    return read.format !== null
      ? read.entries.map((entry) =>
          transcriptLines({ format: read.format, entries: [entry] }).join('\n'),
        )
      : [];
  };
  const show = (transcript: string) => {
    // JSON lines are read one at a time, so the secrets of each update add up to the whole transcript's.
    add(writtenSecrets([transcript]));
    if (written.size > WRITTEN_SECRETS_LIMIT) return;
    for (const line of transcript.split('\n')) {
      if (!line.trim()) continue;
      const started = codexCommandStarted(line);
      if (started !== null) {
        const [shown] = render(started);
        if (shown) activity.started?.(redact(oneLine(redact(shown))));
        continue;
      }
      for (const step of render(line)) {
        const lines = redact(step).split('\n');
        activity.step?.(lines, redact(oneLine(lines[0] ?? '')));
      }
    }
  };
  return {
    transcript: Boolean(activity.step),
    async learn(box) {
      sandbox = box;
      if (!activity.step) return;
      try {
        const r = await box.exec(SECRET_FILES_COMMAND, {
          signal: AbortSignal.timeout(SECRET_FILES_READ_MS),
        });
        const [dotenv, keys] = r.stdout.split('\0');
        if (r.exitCode !== 0 || keys === undefined) return;
        add([
          ...writtenSecrets([dotenv ?? '']),
          ...keys
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean),
        ]);
        ready = true;
      } catch {
        // No steps: the run shows only its clock and the pick.
      }
    },
    onUpdate({ transcript, pickSeen: seen }) {
      if (ready) show(transcript);
      if (!seen || pickSeen) return undefined;
      pickSeen = true;
      // Only an install names a package; a code or config pick shows at once.
      if (!naming || !sandbox || seen.reason !== 'install') {
        activity.pickSeen(seen.graceLeftSec, null);
        return undefined;
      }
      // The grace counts from when the record was read, not from when the tool was.
      const at = Date.now();
      return pickedTool(sandbox, naming).then((tool) =>
        activity.pickSeen(
          Math.max(0, seen.graceLeftSec - (Date.now() - at) / 1000),
          tool && redact(oneLine(tool)),
        ),
      );
    },
  };
}

/**
 * A Codex `item.started` command line as the `item.completed` line inspect reads, which Codex writes only once the
 * command ends; null for any other line.
 */
function codexCommandStarted(line: string): string | null {
  try {
    const value: unknown = JSON.parse(line);
    if (
      value &&
      typeof value === 'object' &&
      'type' in value &&
      value.type === 'item.started' &&
      'item' in value &&
      value.item &&
      typeof value.item === 'object' &&
      'type' in value.item &&
      value.item.type === 'command_execution'
    )
      return JSON.stringify({ ...value, type: 'item.completed' });
  } catch {
    // Not JSON: no command started.
  }
  return null;
}
