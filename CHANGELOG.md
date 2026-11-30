# Changelog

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
