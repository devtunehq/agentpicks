/**
 * ABOUTME: How the agent's processes are marked and stopped in the sandbox: agent-session.sh starts it in a session of
 * its own, stop-agent.sh ends that session and all the agent started, and `kill_marked`, the bash function that finds
 * a process by its starting environment, which a limited command's time limit shares.
 */
import { script } from './script';

/**
 * `setsid bash agent-session.sh <sid-file> <command...>`: under setsid this shell leads the
 * new session, so its pid is the session id. It records that for stop-agent.sh, then
 * becomes the command with the same pid. A recorded id does not depend on how the image's
 * process table shows the command (Vercel Sandbox runs coreutils as one binary). It also puts
 * the id in the command's environment as AGENTPICKS_AGENT_SID, which every process the agent
 * starts inherits, so stop-agent.sh finds those that moved to a session of their own. The name
 * says nothing of a key, a secret or a token, which an agent can drop from its commands'
 * environment; the value is no secret.
 */
export const AGENT_SESSION_SH = script`#!/usr/bin/env bash
echo $$ > "$1"
export AGENTPICKS_AGENT_SID=$$
shift
exec "$@"
`;

/**
 * `kill_marked <NAME=value>`: kills every process whose starting environment holds exactly that variable, the calling
 * shell aside, and returns once a pass finds none, or after about two seconds of passes. A child inherits the
 * variable, so `setsid`, `nohup` or a parent that has exited hides nothing; repeated passes catch what a dying process
 * started and wait for it to be gone. The scan reads /proc with builtins, so it starts no process of its own.
 *
 * It misses a process whose environment was cleared on its way up (`env -i`, or `sudo` without `-E`), one that writes
 * over its own starting environment to show a title in `ps` (nginx), and one running as another user whose environment
 * the caller may not read (Postgres, in a Docker container's default capabilities).
 */
export const KILL_MARKED_SH = script`kill_marked() {
  local pass dir pid vars found sep=$'\x1f'
  local IFS=$sep
  for ((pass = 0; pass < 20; pass++)); do
    found=
    for dir in /proc/[0-9]*; do
      pid=$\{dir#/proc/}
      [ "$pid" = "$$" ] && continue
      mapfile -d '' -t vars 2>/dev/null < "$dir/environ" || continue
      # One comparison for all the variables, each between two separators: a loop over them takes far longer.
      [[ "$sep$\{vars[*]}$sep" == *"$sep$1$sep"* ]] && kill -KILL "$pid" 2>/dev/null && found=1
    done
    [ -z "$found" ] && return
    sleep 0.1
  done
}
`;

/**
 * `bash stop-agent.sh <sid-file>`: stops every process in the recorded agent session, then
 * every process the agent started that left it, which is where Claude Code runs each command:
 * those carry the agent's AGENTPICKS_AGENT_SID (`kill_marked` names the few it can't see). A
 * finished agent's leftovers are stopped too. Prints the outcome of the session alone as JSON
 * members: agentFound (a live session was there) and killed (it was, and is now gone).
 */
export const STOP_AGENT_SH =
  '#!/usr/bin/env bash\n' +
  KILL_MARKED_SH +
  script`SID=$(cat "$1" 2>/dev/null)
# Zombies are dead already; only live processes keep the session running.
alive() { ps -o stat= -s "$SID" 2>/dev/null | grep -qv '^Z'; }
case "$SID" in ''|*[!0-9]*) echo '"agentFound":false,"killed":false'; exit 0 ;; esac
found=false
if alive; then
  found=true
  pkill -TERM -s "$SID"
  for i in $(seq 1 10); do alive || break; sleep 0.2; done
  pkill -KILL -s "$SID"
  for i in $(seq 1 25); do alive || break; sleep 0.2; done
fi
kill_marked "AGENTPICKS_AGENT_SID=$SID"
if [ "$found" = false ] || alive; then killed=false; else killed=true; fi
echo "\"agentFound\":$found,\"killed\":$killed"
`;
