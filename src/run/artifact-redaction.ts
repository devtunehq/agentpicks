/**
 * ABOUTME: Redacts a self-run's artifacts once all are read: its credentials and the secrets it
 * wrote itself, with the open trace rules that read values, counting what each artifact lost.
 * `node:crypto` is its only Node built-in (through `request-log.ts`), so the barrel can export it.
 */
import { cleanRequestLogs } from './request-log';
import type { RunArtifactName, RunArtifacts } from './sandbox-run';
import { createTraceRedactor } from './trace-redaction';
import { escapedForms, writtenSecrets } from './written-secrets';

const MARK = '[redacted]';

/**
 * The most distinct secrets a run may write and still be redacted. Each is a pass over every
 * artifact, so code in the sandbox that writes thousands would stall redaction on the host; the
 * recorded runs write at most two.
 */
export const WRITTEN_SECRETS_LIMIT = 200;

/** The run wrote more secrets than `WRITTEN_SECRETS_LIMIT`, so none of its artifacts are kept. */
export class WrittenSecretsLimitError extends Error {
  override readonly name = 'WrittenSecretsLimitError';
}

/**
 * Redacts every artifact once all are read, with the open trace redactor's value-based rules
 * (see `createTraceRedactor`), so a diff, a transcript's token counts and a dependency list
 * still parse. The values masked are the run's credentials and every secret the run wrote
 * itself (`writtenSecrets`), wherever it then appears, including JSON-escaped (`escapedForms`).
 * The request logs then lose every query and key-like part of a path (`cleanRequestLogs`).
 * Counts, per artifact, the masks added (a multi-line secret masks each of its lines). Throws
 * `WrittenSecretsLimitError` when the run wrote more than `WRITTEN_SECRETS_LIMIT` secrets.
 */
export function redactArtifacts(
  artifacts: RunArtifacts,
  credentials: readonly string[],
): {
  artifacts: RunArtifacts;
  counts: Map<RunArtifactName, number>;
  /** The same redaction, for the run's error and output. */
  redact: (text: string) => string;
  /** The secrets the run wrote, which `redact` masks with the credentials. */
  written: string[];
} {
  const written = writtenSecrets(Object.values(artifacts));
  if (written.length > WRITTEN_SECRETS_LIMIT)
    throw new WrittenSecretsLimitError(
      `The run wrote ${written.length} secrets, more than the ${WRITTEN_SECRETS_LIMIT} agentpicks redacts. No bundle written, and no further runs start.`,
    );
  const redact = secretsRedactor(credentials, written);
  const redacted: RunArtifacts = {};
  const counts = new Map<RunArtifactName, number>();
  for (const [name, text] of Object.entries(artifacts) as [
    RunArtifactName,
    string,
  ][]) {
    const out = redact(text);
    redacted[name] = out;
    counts.set(name, Math.max(0, marks(out) - marks(text)));
  }
  // Last, since a part of a path that is a known secret reads as one in the transcript only when both masked it alike.
  return { artifacts: cleanRequestLogs(redacted), counts, redact, written };
}

/**
 * What `redactArtifacts` masks in every artifact: the credentials and the secrets the run wrote (`writtenSecrets`), by
 * value and JSON-escaped, with the open trace redactor's value-based rules. A run's live view of its transcript masks
 * with the same, from the secrets the transcript shows so far.
 */
export function secretsRedactor(
  credentials: readonly string[],
  written: readonly string[],
): (text: string) => string {
  const values = [...credentials, ...written].flatMap(escapedForms);
  return createTraceRedactor(
    Object.fromEntries(values.map((value, i) => [`secret${i}`, value])),
    { names: false },
  );
}

function marks(text: string): number {
  return text.split(MARK).length - 1;
}
