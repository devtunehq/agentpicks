# Changelog

## 0.7.0

- `run` tests Muse Code on this machine: `--agent muse-code` (or `muse`), and
  `muse-code` in a setup file's `agents`. It signs in with `META_API_KEY`, or
  on Linux with the sign-in fields of this machine's Muse Code login; on macOS
  that login is in the Keychain, which `agentpicks` never reads, so set
  `META_API_KEY`. The container installs the pinned Muse Code 1.4.14 and talks
  to Meta directly. DevTune's hosted tests don't offer it yet, so `push` saves
  no hosted pair for it and says so; its local runs still upload. `validate`
  says a file that lists it needs 0.7.0.
- `run` shows each sandbox stage with its elapsed time, and ends each run with
  its pick, a use run's check and its bundle, then names the commands to look
  at the results. The file list moves behind `--verbose` on `run` and
  `upload`, and the GitHub Action gains a `verbose` input.
- Each coding agent version is installed once into a cached image, and later
  runs start from it while it matches the sandbox image. Building it shows as
  a run stage. `cleanup` removes these images.
- `results` names the tool a run picked when its packages map to one catalogue
  tool, counts use runs on their own line, and adds stack, intent and time,
  in `--json` too. `agentpicks inspect <run id>` shows one run: its request,
  pick, timing and check, with `--diff`, `--transcript`, `--requests` and
  `--json`.
- A project API key alone is enough: `DEVTUNE_PROJECT_ID` is optional, and
  the key finds its project. `whoami` shows the sign-in in use, and `logout`
  removes a saved one. A signed-out `run` keeps its bundles on this machine
  instead of failing, unless `AGENTPICKS_REQUIRE_UPLOAD` is set, as the GitHub
  Action sets it. `upload` links to each run's DevTune page. The Action
  uploads with `devtune-api-key` alone.
- Every command prints its own help for `-h`, `--help` and
  `agentpicks help <command>`. `agentpicks doctor` checks Node, Docker and its
  free disk, the sandbox image, each coding agent's sign-in and the DevTune
  sign-in, with a fix under each problem.
- `init` offers the repository only when it has the committed files `run`
  needs, and otherwise defaults to the detected stacks or Next.js. It asks
  where to test and which agents first, and prints the
  `npx @devtune/agentpicks` form of the next command when launched through
  npx.
- Errors and refusals say what is wrong, then a command to run.

## 0.6.0

- `run` tests Google's Antigravity CLI: `--agent antigravity` (or `agy`), and
  `antigravity` in a setup file's `agents`. The container installs the
  Antigravity CLI version DevTune's hosted tests pin, 1.5.21, whatever version
  this machine has, and runs it on `GEMINI_API_KEY`; its Google sign-in is
  never read. `pull` writes a DevTune setup's Antigravity CLI pair into
  `agents`, and `push` keeps the model DevTune holds for it. `validate` and
  `pull` say a file that lists it needs 0.6.0, since an older `agentpicks`
  refuses it. A file can list all five agents.
- `results --markdown` prints the results table, the picks per setup and why
  a run reads Unmeasured as GitHub Markdown, with bundle text in code spans.
  `--json` stays the format to parse.
- The GitHub Action appends that Markdown to the job summary after the run,
  for every bundle in `out`, so the job's summary page shows each finished
  run's pick, including runs that finished before a later one failed. A
  summary it can't write only warns.

## 0.5.1

- A use run's check reads "needs a key" in more of the cases where it should,
  and in fewer where it shouldn't:
  - an error that opens on the variable it says is unset, such as
    `Error: DATABASE_URL is not set`, names that variable, unless it is a
    `ReferenceError`; `Error: X is missing its host` no longer names `X`;
  - a destructuring of `process.env` spread over several added lines reads
    each name, and an env read inside a subscript or a destructuring default
    counts;
  - setting or deleting an env key (`=`, `??=`, `||=`, `delete`, `del`,
    `unset`) is no longer a read.

## 0.5.0

- Setup files take `requests.use`, a request that names your tool and no
  competitor, and `check`, the success check a use run runs: `default`, the
  test app's own check, `command`, one line of up to 1000 characters run from
  the test app, and `timeout`, the command's own limit, 10 to 300 seconds.
  `validate` refuses any check DevTune's saves refuse. The schema stays
  `setup.v1.json`. `validate` and `pull` name the version each key needs, since
  an older `agentpicks` refuses the file.
- A use run's check runs through the same runner as DevTune's hosted runs: the
  test app's own check under its time limit, then the command under its own,
  and the manifest records each part's status and limit as a hosted run's
  check does.
- `agentpicks run <setup> --only use` asks the setup's use request with the
  early stop off, and runs the success check on the untouched test app before
  the agent and on what it left after. The bundle manifest records the check
  with request intent `use`. `--no-check` skips both checks. `--only use` runs
  only a setup file, never a DevTune setup with no file, and its runs upload
  under the file's linked DevTune setup.
- A plain `run` still asks the add request only, and a setup file without the
  new keys plans, digests and uploads as it did in 0.4.11.
- `validate` and `run` refuse a request that names any tool the setup
  measures, its category's tools and those its DevTune setup holds included,
  as DevTune's push already did.
- `agentpicks results` shows a CHECK column for use runs: passed, failed, timed
  out, or Unmeasured with the reason.
- `agentpicks init` drafts a use request from the add request and your tool
  when the setup has one, and asks for a check command. `--use <request>` or
  `none`, and `--check <command>` or `none`, answer them. When the add request
  leaves no room for your tool's name, init asks with no default, takes
  `--use`, and under `--yes` writes no use request.
- A use request may name your tool by a name that reads as a link without its
  domain ending, as "Highlight" for Highlight.io, wherever it is checked or
  drafted, so every catalogue tool can run `--only use`.
- `pull` and `push` carry `requests.use` and `check` through DevTune's setup
  and job routes. Push sends `check` only when the file has one, or to clear
  one DevTune holds, and pull keeps the file's check when DevTune sends none.
  A DevTune that doesn't store checks yet is sent the setup without it, and
  the file keeps its check and reads `local changed` until DevTune holds it,
  so the next push sends it again. Add runs still upload; use runs wait.
- The GitHub Action takes `only`, passed to `run --only`.
