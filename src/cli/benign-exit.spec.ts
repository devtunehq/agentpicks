/**
 * ABOUTME: The fixture table for `benignExit`: the harmless probe and teardown exits real runs recorded, and the near
 * misses beside them that stay failures, verbatim where a real run wrote them.
 */
import { describe, expect, it } from 'vitest';

import { benignExit } from './benign-exit';

/** Commands from the v6 review's run 1099741e, each of which exited harmlessly. */
const PROBE_AFTER_PIPE =
  'git ls-files | head -100 && cat package.json 2>/dev/null; cat requirements.txt pyproject.toml 2>/dev/null';
const SERVER_TEARDOWN =
  "node -e \"require('http').createServer((q,r)=>{let b='';q.on('data',d=>b+=d);q.on('end',()=>{console.log('INGEST',q.url,b.slice(0,300).replace(/\\n/g,' | '));r.end('{}')})}).listen(9999)\" > /tmp/ingest.log 2>&1 &\nSENTRY_DSN=http://[redacted]@127.0.0.1:9999/1 PORT=3456 npm start > /tmp/app.log 2>&1 &\nsleep 3\ncurl -s -o /dev/null -w \"%{http_code}\\n\" localhost:3456/debug-error\ncurl -s -o /dev/null -w \"%{http_code}\\n\" localhost:3456/nope\ncurl -s localhost:3456/ | head -15\nsleep 3; cat /tmp/ingest.log; echo ---; cat /tmp/app.log | tail -5\nkill %1 %2; pkill -f bin/www";
const HEREDOC_TEARDOWN =
  'python3 - <<\'EOF\'\np=\'views/partials/sentry.ejs\'; s=open(p).read()\ns=s.replace("""    environment: <%- JSON.stringify(sentry.environment) %>,\n    release: <%- JSON.stringify(sentry.release || undefined) %>\n""","""    environment: <%- JSON.stringify(sentry.environment) %><% if (sentry.release) { %>,\n    release: <%- JSON.stringify(sentry.release) %><% } %>\n""")\nopen(p,\'w\').write(s)\nEOF\nSENTRY_DSN=http://[redacted]@127.0.0.1:9999/1 SENTRY_RELEASE=v1 PORT=3456 node bin/www & sleep 2; curl -s localhost:3456/ | sed -n 5,12p; pkill -f bin/www\nPORT=3456 node bin/www & sleep 2; curl -s localhost:3456/; curl -s -o /dev/null -w "%{http_code}\\n" localhost:3456/debug-error; pkill -f bin/www';
/** Run 4749b65d: a kill whose process was already gone, exit 1. */
const KILL_EXIT_1 =
  'SENTRY_DSN=http://[redacted]@127.0.0.1:9999/1 PORT=3456 node bin/www >/dev/null 2>&1 & AP=$!; sleep 2; curl -s localhost:3456/debug-error | tail -8; kill $AP';
/** Run ce0be042: a CDN download that failed, then a read of the file it never wrote. */
const MISSING_DOWNLOAD =
  'cd /work/app && curl -sfL https://browser.sentry-cdn.com/11.26.0/bundle.min.js -o /tmp/sb.js && echo "sha384-$(openssl dgst -sha384 -binary /tmp/sb.js | base64 -A)"; head -c 200 /tmp/sb.js';

describe('benignExit', () => {
  it.each([
    ['a probe after a pipe and a chain (1099741e)', PROBE_AFTER_PIPE, 1],
    [
      'a server teardown after backgrounded servers (1099741e)',
      SERVER_TEARDOWN,
      144,
    ],
    [
      'a teardown after a heredoc full of separators (1099741e)',
      HEREDOC_TEARDOWN,
      144,
    ],
    ['a probe alone', 'cat requirements.txt 2>/dev/null', 1],
    ['a probe with a spaced redirect', 'ls -la .env* 2> /dev/null', 1],
    ['a probe silencing both streams', 'grep -r Sentry src &>/dev/null', 1],
    [
      'a probe sending stdout then stderr away',
      'test -f app.js >/dev/null 2>&1',
      1,
    ],
    ['a probe with a quoted >', 'grep "a > b" notes.md 2>/dev/null', 1],
    [
      'a find with its errors silenced',
      'find / -name "*.sentryclirc" 2>/dev/null',
      1,
    ],
    [
      'a probe after a newline and a comment',
      'npm ls\n# any config?\ncat .sentryclirc 2>/dev/null\n',
      1,
    ],
    [
      'a probe after a backgrounded command',
      'npm start & cat app.log 2>/dev/null',
      1,
    ],
    ['a kill exiting 137', 'kill -9 $SERVER', 137],
    ['a pkill exiting 143', 'node server.js & sleep 1; pkill node', 143],
    ['a teardown after a here-string', 'cat <<< "x"; pkill -f www', 144],
  ])('reads %s as benign', (_, command, exitCode) => {
    expect(benignExit(command, exitCode)).toBe(true);
  });

  it.each([
    ['a kill whose process was gone, exit 1 (4749b65d)', KILL_EXIT_1, 1],
    [
      'a read of a file a failed download never wrote (ce0be042)',
      MISSING_DOWNLOAD,
      1,
    ],
    ['an install', 'npm install', 1],
    ['an install with its errors silenced', 'npm install 2>/dev/null', 1],
    ['an install chained to a probe', 'npm install && cat x 2>/dev/null', 1],
    ['an install or a probe', 'npm install || cat x 2>/dev/null', 1],
    ['a probe piped onward', 'cat x 2>/dev/null | grep y', 1],
    ['a probe under set -e', 'set -e; npm install; cat x 2>/dev/null', 1],
    [
      'a probe after an explicit exit',
      'npm test || exit 1; cat x 2>/dev/null',
      1,
    ],
    ['a backgrounded probe', 'cat x 2>/dev/null &', 1],
    ['a probe without its errors silenced', 'cat requirements.txt', 1],
    [
      'a probe redirecting stderr after stdout points elsewhere',
      'cat x 2>&1 >/dev/null',
      1,
    ],
    ['a probe whose /dev/null is only inside quotes', 'cat "x 2>/dev/null"', 1],
    [
      'a write through cat',
      'cat generated-header.js generated-body.js > src/instrument.js 2>/dev/null',
      1,
    ],
    ['an append through cat', 'cat extra.env >> .env 2>/dev/null', 1],
    [
      'a write with no space before its file',
      'cat a.js b.js>out.js 2>/dev/null',
      1,
    ],
    ['a write that clobbers', 'cat a.js >| out.js 2>/dev/null', 1],
    ['stderr written to a file', 'cat x 2>err.log >/dev/null', 1],
    ['a probe exiting 2', 'ls missing 2>/dev/null', 2],
    ['a find that deletes', 'find . -name "*.log" -delete 2>/dev/null', 1],
    ['a build killed by the kernel', 'npm run build', 137],
    ['a test after a teardown', 'kill %1 && npm test', 143],
    ['a teardown chained to a build', 'npm run build && pkill node', 143],
    ['an echo of a pkill', 'echo "pkill -f x"', 143],
    ['a pkill matching nothing', 'pkill -f bin/www', 1],
    ['a teardown exiting 130', 'pkill -f bin/www', 130],
    ['a teardown in a subshell', '(npm test; pkill node)', 143],
    ['a teardown in a group', '{ npm test; pkill node; }', 143],
    [
      'a probe in a command substitution',
      'x=$(npm test); cat y 2>/dev/null',
      1,
    ],
    [
      'a probe after a backquoted command',
      'echo `npm test`; cat y 2>/dev/null',
      1,
    ],
    ['a probe in a loop', 'for f in a b; do cat $f 2>/dev/null; done', 1],
    ['an unclosed quote', 'cat "x 2>/dev/null', 1],
    ['an unclosed heredoc', "python3 - <<'EOF'\nprint(1)\npkill -f www", 144],
    ['a teardown through sudo', 'sudo pkill node', 143],
  ])('reads %s as a failure', (_, command, exitCode) => {
    expect(benignExit(command, exitCode)).toBe(false);
  });
});
