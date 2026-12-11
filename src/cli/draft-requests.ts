/**
 * ABOUTME: The bodies `agentpicks init` sends to DevTune's job and tool drafts. The web app's API v2 spec parses them
 * with the routes' own input schemas, so a renamed field fails a test on both sides.
 */

/** The body `POST …/agent-picks/job/draft` takes: the job's line. */
export const jobDraftRequest = (line: string) => ({ line });

/** The body `POST …/agent-picks/tools/draft` takes: the tool, the job's line and its other tools. */
export function toolDraftRequest(
  tool: { key: string; name: string; domain: string | null },
  line: string,
  others: { key: string; name: string }[],
) {
  return {
    tool_key: tool.key,
    name: tool.name,
    domain: tool.domain,
    line,
    other_tools: others.map((other) => ({
      tool_key: other.key,
      name: other.name,
    })),
  };
}
