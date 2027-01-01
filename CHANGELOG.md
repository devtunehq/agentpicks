# Changelog

## 0.27.0

- The GitHub Action now makes room for its runs on a machine GitHub hosts. In a private repository, `ubuntu-latest` had about 14 GB free when we measured and a run needs 20 GB, so the job stopped before its first run. When Docker runs on that machine and its disk has less than 35 GB free, the action now first tries to remove the .NET, Haskell, Swift and Android software GitHub preinstalls, which usually takes about a minute. It removes `/usr/share/dotnet`, `/usr/local/.ghcup`, `/usr/share/swift` and `/usr/local/lib/android`. Later steps in the same job can't use what it removed, including anything an earlier step installed there. Set `free-disk-space: false` to keep these folders. The action removes nothing on a self-hosted runner or in a job that runs in a container.
- When a machine GitHub hosts has too little free disk, the message now says what to change in the workflow. It used to suggest `cleanup`, which frees nothing on a new machine.
- When an Integrate run uses both the default check and your own `check.command` and one fails, `run`, `results` and `inspect` now also say whether the other passed, failed or timed out, when that result is available. A run that passes the default check and then fails your command reads `your check command failed. The default check passed.` `run` now gives the reason for every check that failed or didn't finish. With `--json`, `check.parts` holds the result of each part the run recorded, and is left out when it recorded neither ([read the results](https://docs.devtune.ai/agent-picks/cli-results#read-the-results)).
- `push` now names each model it picks. A job file can't name one, so when DevTune's job has no model for an agent its hosted tests offer, `push` saves the first one DevTune offers. It used to say nothing. It also says where to change it. A `push` that keeps DevTune's models prints nothing new. With `push --json`, each job has both as `pickedModels` and `pickedModelsNote`, which are `[]` and `null` when it picked none ([push](https://docs.devtune.ai/agent-picks/cli-jobs#push)).

## 0.26.1

- On Podman, an Integrate run whose check fails now keeps its result. It used to stop with `network not found` and write no bundle.
- `agentpicks run` now installs the agent on Podman with Docker's buildx plugin, and where `BUILDX_BUILDER` or `docker buildx install` sends builds to a builder in a container. It used to stop with `docker build exit 1` before the agent started. With either of those Docker settings, `cleanup` and `doctor` now find the build cache too.
- On rootless Docker, OrbStack and Docker inside a container, with Docker 29.6 or later, the app under test can no longer write over its own check's result. There, Docker lets every user in the sandbox change any file a command creates ([moby#53985](https://github.com/moby/moby/issues/53985)). If that result could still have been written over, the run now reads `Unmeasured`.

## 0.26.0

- An Integrate run's check of a FastAPI app now installs the packages its `requirements.txt`, the files that includes, and `pyproject.toml` list, even when the agent installed them outside the app's `.venv` or replaced it. Such an app used to fail on the missing package. A package that is neither listed there nor installed in the app's `.venv` still fails the check, and so does a listed package PyPI doesn't have. The run reads `Unmeasured` when a listed package exists but can't be installed, when an app without a `uv.lock` lists a constraints file, when PyPI doesn't have a listed package but a file in the app names another index, or when the app's package lists or `uv` or `pip` settings name another index, a URL or a path ([the default check](https://docs.devtune.ai/agent-picks/use-your-tool#the-default-check)).
- An agent's ordinary edit of a config file no longer makes an Integrate run read `Unmeasured`: a plugin in `vite.config`, a package in `next.config`, a path in `tsconfig.json`, or a dependency in a `package.json` you list in `check.files`. The check still reads `the agent changed` the file when the edit could switch the check off, such as `ignoreBuildErrors`, a replaced build script or looser type rules. `run`, `results` and `inspect` name the files edited on a run that passed ([the default check](https://docs.devtune.ai/agent-picks/use-your-tool#the-default-check)).
- An Integrate run's check that fails now runs once more in a new, clean sandbox before the run reads failed. When the second try says anything else, the run reads `Unmeasured`, and `results` and `inspect` show what each try said. This adds a few minutes to a run that fails, and your own `check.command` runs again too. With `check.keys`, only a failed default check runs again, never your command ([the default check](https://docs.devtune.ai/agent-picks/use-your-tool#the-default-check)).
- A secret your app says to make up, such as `BETTER_AUTH_SECRET` beside `openssl rand -base64 32`, no longer makes an Integrate run's check read `Unmeasured`. The check sets a random value for it, and `run`, `results` and `inspect` say so. A key that a service issues still reads `needs a key` ([the default check](https://docs.devtune.ai/agent-picks/use-your-tool#the-default-check)).
- An unused import or variable, a missing `override`, unreachable code and a few more TypeScript style rules no longer fail an Integrate run's default check. When a build or typecheck stops on one, the check runs that step again with those rules off, and that result counts. `run`, `results` and `inspect` say what the check stopped on. Your own `check.command` runs as you wrote it ([the default check](https://docs.devtune.ai/agent-picks/use-your-tool#the-default-check)).
- A job file takes `asset_delivery`: `images` when the job is to deliver a page's images through an image CDN, `fonts` for a font service. DevTune then counts a host the agent's code loads them from as a pick. `pull` writes it and `push` saves it. Leave it out to keep DevTune's setting, or set `none` to turn it off. An earlier version refuses a file that has it ([job file fields](https://docs.devtune.ai/agent-picks/cli-jobs#job-file-fields)).
- `compare-sdk` now refuses a candidate that adds a file to the folder its `directories.bin` names, when npm makes it a command: there is no `bin`, and no part of its path there starts with a dot.
- `compare-sdk` no longer refuses a candidate for how it writes a setting that means the same: an empty or `false` `bundleDependencies`, an empty `peerDependencies` where the baseline has none, or `./bin/` for `bin` in `directories.bin`.
- `requests.jsonl` and `requests-started.jsonl` cut a path at 500 characters, which could leave the start of a key or token at its end. A path that long now ends at its last whole part. In a log an earlier version cleaned, a path with a hidden part keeps its end.
- `export` refuses FastAPI Integrate runs that used the default check in an earlier version, because that check changed: run the job again.
- `export` includes what a check that passed noted, such as the config files the agent edited.
- DevTune re-tests an Integrate result only when its current check judged the runs before the fix. For a result an earlier version uploaded, get new runs before you publish your fix: update `agentpicks` and run the whole job again with `--full`, or select **Run it 3 times** in **Fix** on a plan with hosted tests ([re-tests](https://docs.devtune.ai/agent-picks/losses-actions-and-retests)).

## 0.25.1

- Docker images and containers you make from an Agent Picks image now stay. An upgrade and `cleanup` deleted any image you saved with `docker commit` or built on one, because Docker copies our label to it. `cleanup` also deleted containers you started from our images, and any run could delete a container started from a saved run. They now remove only what `agentpicks` made ([clean up](https://docs.devtune.ai/agent-picks/cli-runs#clean-up)).
- An upgrade and `cleanup` now keep an Agent Picks image while a container uses it. `cleanup` lists the images it kept: remove their containers and run it again to delete them.
- On Docker 29, an upgrade and `cleanup` now also remove Agent Picks builds that lost their tag. Docker 29 leaves untagged images out of its list, so they stayed on disk. Without Docker's `buildx`, a failed agent install can leave an untagged image that `cleanup` no longer removes. `docker image prune` does.
- `requests.jsonl` and `requests-started.jsonl` no longer keep the query of any web address, where an app can send a key or token. A short hash of it is kept as `query`. A part of a path that looks like a key or token reads `[redacted-1a2b3c4d]`, where the ending is a short hash of that part. Bundles made by earlier versions still hold whole addresses, so check them before you share them ([what a bundle holds](https://docs.devtune.ai/agent-picks/cli-results#the-bundle)).
- `compare-sdk` now refuses a candidate whose `os`, `cpu`, `libc` or `directories.bin` differs from the baseline's. Such a candidate could read as passed even when npm refuses to install it. Keep these as published and pack again ([what to keep unchanged](https://docs.devtune.ai/agent-picks/compare-sdk#test-an-unpublished-change)).

## 0.25.0

- A job of your own can run in `empty-any`, an empty folder where the agent is told only "This folder is empty." Use it for a script, a command-line tool or a guide that creates its own project, with `--no-upload` until DevTune offers it as a test app. `empty` is now named `Empty folder, new web app` ([both folders](https://docs.devtune.ai/agent-picks/cli-runs#stacks)).
- When a DevTune job runs in a test app your version doesn't know, `list`, `pull` and `run` now name the app instead of leaving it out. Update `agentpicks` to pull the job or run it in every app ([apps and versions](https://docs.devtune.ai/agent-picks/cli-runs#stacks)).
- Integrate runs in an empty folder now have a default success check, where they read `Unmeasured` before: it builds the web app the agent created or, with none, checks its Python, JavaScript and TypeScript files and looks for the packages they import. A `check.command` of yours still runs instead, and `check.default: false` turns the check off.
- In an empty folder, missing code, a file that doesn't compile or an import that isn't installed reads `Failed`, and work the check can't fully read, such as a Go program, reads `Unmeasured`. The run says what the check covered or found ([every case](https://docs.devtune.ai/agent-picks/use-your-tool#an-empty-folder)).
- The untouched `nextjs-supabase` test app now passes `npm run build`. Its notes page failed the build before the agent changed anything. Integrate runs in it now have `npm run build` as their default success check, like the other Next.js test apps. They read `Unmeasured` before, unless the job had a `check.command`. A job with `check.default: false` still skips it.
- An agent's first `next build` or `next dev` in a Next.js test app no longer stops with exit code 1 to recommend a security upgrade. The apps now start from `create-next-app@16.5.3` (was 16.4.0), which no npm advisory covered on 24 December 2026. This also moves React to 19.3.1 and ESLint to 10, and the app's `AGENTS.md` gains a section that tells agents to follow Next.js upgrade reminders.
- `export` refuses runs of a Next.js test app made with an earlier version, because the app changed: run the job again.
- Repeated local runs in the Rails starter app no longer reinstall it each time. When a command brings an output folder to two installs of the app with one agent version, `agentpicks` saves the installed app in a cached image. An Integrate run with a check counts as two installs. Later runs start from the image and download nothing for the app. A single first Pick run, the other starter apps and `--repo` runs install as before. If the image can't be built, which needs Docker's `buildx` and is given 5 minutes, or no container starts from it, each run installs the app itself. `doctor` lists these images and `cleanup` removes them.
- A success check that failed only because a key was missing now reads as needing a key in more cases: when Next.js 16.5 or later prints the error inside its own, when the message opens on `Missing ACME_API_KEY` or says to set it, and when a library reports a missing value at a call that was passed an unset variable, such as `new Acme(process.env.ACME_API_KEY)`. They read `Failed` before.
- `run` and `validate` now refuse an `add`, `recommend`, `hosted` or `improve` request that names a catalogue tool the job lists by key under `tools.own` or `tools.competitors`, such as "Add Better Auth to this app" in a job that lists `better-auth`. They refused only the key itself before, unless the job was linked to DevTune. Reword the request without the tool. `requests.use` still names your own tool.
- `run` and `validate` now refuse a `requests.use` that names another of the job's catalogue tools by its key, such as "not better-auth" in a job that lists `better-auth` under `tools.competitors`. They refused only the tool's name before. Reword the request without it. A key that is also ordinary words or a config file's syntax no longer counts as a name in any request: `highlight`, `runs-on`, `exception-notification`, `easy-email`, `action-text` and `rails-authentication`. These tools are still refused by their own names, such as Highlight.io and RunsOn.
- Every problem `validate`, `run` and `pull` find in a job file now says what to write in the field. A wrong type, an empty field or one too long used to print the schema library's own text, such as `Invalid input: expected object, received string`.
- A `check.keys` entry with a missing or wrong field now gets the shapes a test key takes. The message described a `tools` entry before. A `working_call.status` that is neither `2xx` nor a whole number from 100 to 599 now gets the values it takes.
- A file whose name holds a space, a quote, a backslash or a non-ASCII letter, such as `src/café.ts`, is now read under its own name. `results` no longer misses a pick in a file with a space in its name, the early stop sees one in `café.ts`, `export` no longer takes a Markdown file for code, `.markdown` ones and `.adoc` files included, and a `.env` file in a folder with a space or a tab has its values masked as in any other folder. A dependency already in `café/package.json` no longer reads as one the agent added.
- With `--repo`, packages an agent adds to a `node_modules` or `.venv` folder your repository commits now appear in `diff.patch`, unless your `.gitignore` lists the folder. They were left out without a note.
- When a Claude Code run stops early because the agent picked a tool, anything the agent left running, such as `next dev`, now stops too, before the run's changes are saved. It kept running before and could still change files.
- Redacting a run's artifacts no longer fails with `Maximum call stack size exceeded` when its agent prints a line of millions of characters, such as an encoded file or a page with an image in it, or JSON nested thousands of levels deep.
- `requests.jsonl` records each request's `scheme`, `http` or `https`, and the page each redirect points to, as `location`, without any sign-in, query or fragment in the address. When there was a query, `location_query` holds a short hash of it. DevTune reads it from an uploaded run to tell whether a page that redirected loaded.
- A Docker error that ended after "failed:", because Docker printed no reason, now gives Docker's exit code.

## 0.24.0

- `run <job> --full` runs the whole job: every request in the job file, including its Integrate request, in each stack or your repository, with each agent it lists, at least 3 times each. An `improve` request runs only in a stack that starts with one of the job's tools, and a `hosted` request doesn't run in `rails-own-servers-eu`. A plain `run` still asks the add request alone.
- A `--full` run of a job in DevTune uploads as one full test. It joins the job's trend and creates Actions, as a hosted full test does, once every request has a finished run in each stack with each agent and at least half of all the runs finished.
- A plain `run` counts as a full test too when the add request is the only one of the job's requests that runs in its stacks or repository, each scenario gets at least 3 runs, and you pass no `--stack`, `--repo` or `--agent`. A scheduled workflow that already runs such a job starts adding to its trend and creating Actions.
- The runs of one `run` command upload as one test in DevTune. Runs from earlier versions stay in their monthly tests.
- The GitHub Action takes `full: true` for `--full`.
- `--runs` takes at most 1,000.
- Runs with OpenCode 2.x can search the web, as a default OpenCode install does. OpenCode sends each search to a provider that needs no key, and tries another when one is rate limited. If your project names a search provider, OpenCode uses that one. In 0.23.0, Web Search was off by default.
- `export` no longer hangs on a run that added a very long line of code.
- Redaction masks a JSON web token inside a URL path, not only one standing alone or quoted.
- The Express success check now waits for top-level `await` in `app.js` and the modules it imports. The check still fails if the app throws while loading or a top-level `await` rejects or never settles. Because the check changed, `export` refuses Express Integrate runs that used the built-in check in an earlier version: run the job again.

## 0.23.0

- Runs keep up to 2 MiB of whole file changes in `diff.patch` and skip recognized install and build output. `diff-truncated.txt` lists omitted files and their byte sizes. Binary files keep Git’s one-line notification. When source capture is incomplete, the empty key in `source-files.json` gives the reason.
- `export <job>` prints a job's saved runs as a report in the open Agent Picks format: the test as it ran and what each run showed, as JSON another tool can check and compare. Success checks come from the bundles. What the code uses comes from DevTune's reading of an uploaded run, which needs `DEVTUNE_API_KEY`, and is left unknown without it. `--tested` says which version of your tool or its docs the runs met, and `--favours` says which products a repository's instruction files tell the agent to use.
- `journey <port> <route> project|draft --allow-test-signup` tests signup, email verification and creating a first project or draft on a disposable app running on your machine. It prints a local report and uploads nothing. It needs Node.js 20.3 or later and a separately installed browser.
- Runs with OpenCode 2.x no longer fail when the model tries Web Search. Web Search is off unless your project names a search provider.

## 0.22.0

- Job files take `check.values`: literal strings, such as an account or app ID, that `run --only use` sets in the agent's environment and the success check's. Project readers, file readers and the agent can read them, so put secrets in `check.keys`. A value can't share a name with a test key, and a numeric ID must be quoted. Values join the check's fingerprint, so a run with values starts its own series.
- `push` sends `check.values` and `pull` writes them. Leaving `check.values` out of the file keeps the saved values, and `values: {}` clears them. `push` shows each changed value's old and new text, and warns when DevTune flags a value that may be a secret.
- `run --only use` with test keys or run values no longer tells the agent to leave placeholders for accounts and keys. Its request ends with "Make any decisions yourself."
- Job files take a top-level `mcp_server` (`name`, `url` and a bearer `key` from `check.keys`) for hosted Integrate tests. `pull` and `push` carry it, and removing it from the file before `push` clears it. A local run leaves it disconnected and says so.
- `validate` and `pull` say a job file with `check.values` or `mcp_server` needs agentpicks 0.22.0 or later to run. Older versions refuse these fields.
- The CLI's help, `init`, README and job file schema call the Use your tool request the Integrate request, and Success and Stay rates Integrate and Keep rates, matching DevTune.
- OpenCode's bundled model list adds GPT-6.3 Astra beside GPT-6.2 Astra.
- When the agent installs a Python package that a test app's own lock doesn't pin, the check's sandbox now reinstalls it as a wheel from PyPI at the version the agent installed, so the check runs instead of reading `Unmeasured`. This applies only to a test app installed from its own lock, not to an app with a `uv.lock` or hashed `requirements.txt`, or to a `--repo` run. A package with no compatible wheel on PyPI still reads `Unmeasured`.
- The check's sandbox reinstalls Python packages from a `uv.lock` or hashed `requirements.txt` as wheels only, so no package's build runs. A package with no compatible wheel on PyPI reads `Unmeasured`.
- A `requirements.txt` with hashes is reinstalled only when each line is a requirement pinned with `==` to a release version and its `--hash=sha256` values, with optional extras and markers. A line with anything else, such as an option or an include, makes the check read `Unmeasured`, and `agentpicks run --repo` refuses the file.
- `doctor` warns when OpenCode or Pi has no usable model and neither provider key is set. It explains that the sandbox skips these agents' saved sign-ins.
- OpenCode and Pi model suggestions use OpenAI when only `OPENAI_API_KEY` is set and Anthropic otherwise. Both the config file and `--model` examples name the required key.
- `doctor` reports unavailable npm versions even when OpenCode or Pi has no model set or a provider key is missing.
- `results --json` and `run --json` include each run's recorded `agentVersion`, or `null` when unavailable.
- `results` and `results --markdown` show versions beside an agent's name when the table includes more than one version of that agent.
- Uploads send up to four artifacts at a time within each bundle.
- The [GitHub Actions guide](https://docs.devtune.ai/agent-picks/github-action#sync-a-linked-job-on-a-schedule) shows how to open a pull request for changes to a linked job on a schedule.
- The job, results and upload guides start with `@latest`. The local run guide links to Compare SDKs and shows the pinned OpenCode version.

## 0.21.0

- Local runs, `agent-install` and the GitHub Action support OpenCode 2.x through `@opencode/cli` and still use `opencode-ai` for 1.x.
- The pinned OpenCode is now 2.4.5 from `@opencode/cli` (was 1.19.6 from `opencode-ai`). `agent-install opencode` prints it when you leave out `--version`. The other agents' pins are unchanged.
- Local runs now stop before Docker if npm can't confirm an unpinned agent version, with instructions for what to do next.
- When the sandbox image can't be pulled or built, `try`, `run` and `compare-sdk` name the Docker step that stopped and give a command to recover where there is one.
- Sandbox and agent image builds no longer print Docker's build output, even with `--verbose`. A failed agent install reports the stage, the agent version, Docker's exit status when there is one, and what to do next.
- `inspect` and `inspect --json` give one next step for 4xx responses and connection failures when no outside host returned a 5xx response.
- `compare-sdk` uses colons on stderr for plain `Unmeasured` diagnostics and Docker advice with `--json`. The JSON report's fields are unchanged.
- [Compare SDKs](https://docs.devtune.ai/agent-picks/compare-sdk) now covers release pins, local candidates and check results.
- The Quickstart and run guides use `npx @devtune/agentpicks@latest` and show how to choose a first test with `try --guided`.
- `try --guided` shows the Docker version once in the preview.
- The upload guide shows the terminal batch counter for several bundles.
- `agent-install -h` keeps the `--job` list explanation together.
- `agent-install` includes the download size in bytes for locked Antigravity CLI and Muse Code builds.
- `try --from` suggests the corrected command with the common job you named when it recognises the job.
- Piped `run` with no arguments suggests `try <common job>` for a quick start.

## 0.20.0

- Runs on your machine install the agent version you have for every agent.
  Claude Code, Codex, OpenCode and Pi already did. The Antigravity CLI and
  Muse Code now do too: the run downloads the vendor's build of your version,
  checks it against the size and SHA-256 the vendor publishes, and checks
  its `--version`. A version with no published SHA-256 is refused before any
  sandbox starts, with the agent, the version and the fix. For Muse Code that
  is any version other than the pinned one and the current `muse-stable`
  release.
- Antigravity CLI and Muse Code runs record your version as the agent version,
  so a new version starts a new series, as it already did for the other
  agents.
- `doctor`, `try` and `init` refuse an agent version `run` would refuse, and
  `doctor` gives `run`'s message as the fix.
- `agentpicks agent-install --version <version|latest>` prints checked install
  lines for a chosen release or the latest one. Without `--version` it prints
  the pinned versions, as before, with no network call.
- The GitHub Action has an `agent-version` input, `latest` by default.
  `install-agent: true` installs that version of each agent, checking its
  size as well as its SHA-256.
- Lookups on `api.github.com` send `GITHUB_TOKEN`, or else `GH_TOKEN`, when
  one is set, and only to that host. The Action passes its `github.token`.

## 0.19.0

- `agentpicks compare-sdk` checks one integration task against a baseline
  npm release and another release, a local candidate archive or both, each in
  a fresh Docker sandbox. It needs no coding agent, provider key or DevTune
  sign-in, and uploads nothing. Exit 0 means every check passed, 1 a failed
  check or a usage error, and 2 that a row is Unmeasured. See
  [Compare SDKs](https://docs.devtune.ai/agent-picks/compare-sdk) to pin the releases.
- Sandboxes now install OpenCode 1.19.6, Pi 1.10.0, Antigravity CLI 1.5.30 and
  Muse Code 1.4.28-R10562.1 (were 1.19.0, 1.2.0, 1.5.21 and 1.4.14-R7309.1).
  Claude Code stays at 2.1.346 and Codex at 0.177.4. The GitHub Action's
  install table names the same versions.
- Test keys a run adds outside the sandbox are now also scrubbed from the
  status line of a response before it reaches the sandbox, as they already
  were from the rest of the response.
- The sandbox image no longer holds Claude Code and Codex. It keeps pnpm
  alone from the agent tools' lock, and each agent's cached image installs
  the agent at the version it runs, as it already did. On linux/amd64
  the first run downloads about 0.41 GB for the sandbox image (was 0.74 GB),
  which unpacks to 1.0 GB (was 1.8 GB). Every local run's environment
  fingerprint changes with it: the image digest in its bundle's
  `manifest.json`, and its `deps.txt`, which no longer lists the two agent
  CLIs.
- Building an agent's cached image removes that agent's other cached images
  for the same version of `agentpicks`, except one a container still uses.
  A run whose agent image another `agentpicks` removed builds it again.
- `agentpicks try` takes an optional common job, `try payments`, and runs
  what `run --from payments` runs, with the same defaults and flags. With
  none it runs `error-tracking`, as before. An unknown common job gets
  `run --from`'s refusal. `doctor`'s `Next:` line now suggests
  `agentpicks try` in place of `run --from error-tracking`, with the same
  rules for `--agent` and `--no-upload`. The README and docs Quickstart lead
  with `try`; `run --from` stays.
- `try --from <common job>` says to name the common job after `try`, and a
  second argument to `try` is refused as unexpected.
- `--help` and `agentpicks` on its own describe `try` as "Try a common job
  (default error-tracking) or choose with --guided".
- `run` with no job files in `agentpicks/` suggests
  `agentpicks try <common job>` in place of
  `run --from <common job> --stack <stack>`.
- `try`, `try --guided` and `run --from` no longer list `--no-upload` in
  their usage lines, and their help says when it is needed: with
  `AGENTPICKS_REQUIRE_UPLOAD` set, unless `AGENTPICKS_NO_UPLOAD` is set.
  The flag works as before.
- On a terminal, `upload` of several bundles names each bundle's place in the
  batch on its status line, such as
  `Uploading run a014e484 (2 of 3, 152.3 KB, 21 files) (0:01)`. One bundle,
  piped output and `--json` are unchanged.
- `agent-install --setup foo.yaml` says `Use --job foo.yaml.`, naming the file
  it was given, as `push --setup` names the id.

## 0.18.0

- In a terminal outside CI, `agentpicks try --guided` lets you choose a common
  job or a local job file. Preview one `add` request, the agent, model and
  credential source. Press Enter to cancel or type `y` to start the test.
  Your provider may charge for the run. The bundle stays on your machine.
- Bare `agentpicks try` still runs the error tracking job without prompting.
  Omit `--guided` in CI and when using `--json`.
- Sandboxes now install Codex 0.177.4. Claude Code stays at 2.1.346.
  The GitHub Action uses the same versions with `install-agent: true`.

## 0.17.0

- Sandboxes install Claude Code 2.1.346 and Codex 0.177.3 (were 2.1.295 and
  0.162.0). `agent-install` and the Action's `install-agent: true` give the
  same versions.
- Requests to outside hosts that Node's native `fetch` makes in code the agent
  runs (the app it builds, its scripts) now go through the run's proxy, and the
  completed ones appear in `requests.jsonl`.
- `agentpicks` and `agentpicks --help` now say what a local run shows (picks,
  and success checks and working calls with `--only use`) and that uploading
  runs to DevTune gives Pick, Success and Stay rates. The intro that
  `agentpicks` prints on its own now names a `use` run's success check and
  working call on its `results` line (`agentpicks --help` keeps `Compare runs`),
  `results --help` names `WORKING CALL`, and `inspect --help` names a `use`
  run's working call and live calls to your test keys' hosts.
- `agentpicks try` runs the README Quickstart's
  `run --from error-tracking`, with the same defaults and every flag
  `run --from` takes except `--from`, and comes first in `--help`.
- A flag 0.16.0 renamed now names its replacement: `run --category` and
  `init --category` say to use `--from`, and `push --setup` and
  `agent-install --setup` say to use `--job`. The old flags stay removed.
- `catalogue --json` lists the common jobs under `commonJobs` (was
  `categories`), and `catalogue <common job> --json` names it as `commonJob`
  (was `category`), with no old key kept.
- `run --from` with an unknown key says "There is no common job", and
  `doctor`'s `Next:` line suggests `run --from error-tracking`, the
  Quickstart's command, adding `--agent` only where `run --from` would pick
  another agent and `--no-upload` only when `AGENTPICKS_REQUIRE_UPLOAD` is
  set.
- The sandbox image installs in five layers (trust store, Node, Python,
  mitmproxy and the agent tools) instead of one, with the same files, so
  Docker can download them in parallel. The download is the same size.
- `cleanup` removes the build cache of each of those layers when the sandbox
  image was built on this machine, unless an agent image was built on it.
  `doctor` counts only the build cache `cleanup` can remove.
- `doctor` reports each image's unpacked size, the sum of its layers. It
  used Docker's image size, which on the containerd image store also counts
  the compressed download: 2.5 GB for a 1.8 GB sandbox image. `doctor --json`
  keeps its keys, and `sizeBytes` and `totalBytes` hold the unpacked size.
  The `cleanup` suggestion uses the same sizes.
- `inspect` no longer lists under Failures a tool call that exits 143 or 144
  because a `kill $$`, or a `pkill -f` whose pattern holds no regex operator
  but `.` and matches the call's own text, ended its shell, anywhere in the
  call as a command of its own outside any condition, loop or subshell;
  `--json` marks such a call `benign`.
- On a run whose agent changed the check, `inspect`'s Next names the check
  files it changed and the change to make, or, when the bundle doesn't record
  the files, the command that shows the diff.
- `inspect --json` gives Next's lines as `next`, an empty list when there are
  none.
- When a run's success check starts its own sandbox, the run shows
  `Starting the check sandbox`, where it showed `Starting the sandbox` a
  second time.
- `upload` on a terminal shows each bundle on a status line while it uploads.
  Piped and `--json` output are unchanged.
- When `init`'s check files include a file agents often edit, such as
  `package.json`, a terminal `init` now asks for the files again after the
  warning. Press Enter to leave that file out, or enter `keep` to keep it.
  `init --yes` and `--check-files` still warn and write the file.

## 0.16.0

- Agent Picks now calls a setup a job, and a template a common job, in the
  CLI, the app, the API and MCP. The file still lives at
  `agentpicks/<name>.yaml` and keeps its `from:` and `job:` fields; help,
  output and errors call it a job file.
- Renamed flags, with no old name kept:
  - `push --setup <id>` is `push --job <id>`.
  - `agent-install --setup <file>` is `agent-install --job <file>`.
  - `run --category <template>` is `run --from <common job>`.
  - `init --category`, the old name for `init --from`, is removed.
- The GitHub Action's `setup`, `setup-source` and `category` inputs are
  `job`, `job-source` and `from`.
- `--json` output says job too: `list --json` and `push --json` list their
  files under `jobs` (was `setups`), and each row of `results --json` and
  `run --json` names its job file or common job as `job` (was `setup`).
- The CLI reads and saves DevTune's jobs at `agent-picks/jobs`. DevTune no
  longer answers `agent-picks/setup`, so agentpicks 0.15.0 and older can't
  read or save DevTune's jobs: `list`, `pull`, `push`, a run of a DevTune
  job by name, and an upload of a linked job file's runs fail until you
  update to 0.16.0.
- The finish line is now the working call: a job file's `check.working_call`.
  A file 0.15.0 pulled, with `check.finish_line`, still reads, and `push`
  writes it back as `working_call`.
- A `use` run whose working call counts the agent's own calls (`counts: run`)
  adds "Then confirm it works by calling it once." after the request.
- `push --new` saves a job file of your own as a new job beside the
  project's job with the same job line, and a terminal push offers it too.
- A copy's job file pushes a request it leaves out (`null`) and a changed
  `requests.improve`, which push used to refuse.
- A Docker run's success check now runs in a fresh verifier sandbox the
  agent never touched, so the agent can't change what the check runs on.
  The CLI copies the agent's work tree across without version control,
  build output or installed dependencies, reinstalls the dependencies from
  the public registries with install scripts off, reruns only the
  installed Node dependencies' own install scripts (never the app's), then
  runs the check's steps as a separate user. When it can't reinstall them faithfully (a
  package from outside the public registries, an unpinned Python package,
  a pnpmfile, Yarn Plug'n'Play or a `packageManager` that doesn't match
  `yarn.lock`, Bun, or more than one Node lockfile), the check reads
  `Unmeasured` and `inspect` gives the reason. With test keys, the check
  goes through the relay after the agent's container is removed, and
  `counts: check` counts only the check's calls.

## 0.15.0

- A setup file's `check.keys` lets a Use your tool run make live calls to
  your API, and `check.finish_line` names the call that proves the job is
  done. `run` reads each key from its own environment and hands it only to
  a relay container beside the run's; the agent sees a placeholder. Once the
  check before the agent is done, the agent's connections go through the
  relay, which adds the key on requests to the key's hosts and records each
  call. `run`, `results` and `inspect` show the finish line as met, not met
  or `Unmeasured` with the reason, and `inspect` lists the live calls.
  `push` and `pull` carry the keys' names and the finish line, never a key's
  value. The GitHub Action takes the keys from the step's `env:`.
- `run --category <template>` runs with no other flags. Without `--stack`
  or `--repo` it uses the `express` stack, or the template's first stack
  when it doesn't run in Express; without `--agent` or `--model` it uses the
  first agent `doctor` finds ready. It prints what it chose and how to
  choose another.
- `run --json` prints one JSON object on standard output once the runs end:
  the `--out` directory, the runs asked for, how many were written and
  uploaded, and each written run as `results --json` prints it. Every other
  line goes to standard error, and the exit code is the same.
- A Claude Code run the early stop ended shows the input tokens of its turns
  before the stop, with output `Unmeasured`. `results` sums them apart from
  whole runs, and `--json` usage rows hold them in `beforeEarlyStop`.
- The GitHub Action's `install-agent: true` without `agent` installs each
  agent the setup file's `agents` lists, as the new
  `agent-install --setup <file>` prints them.
- `pull` writes a copy's job line and every request in full, so a pulled
  file no longer relies on `from:` filling them.
- A kept add run of a setup file `from` a template, run before the file was
  pushed, files under its DevTune setup when you `upload` it after `push`,
  if the file still tests the same add request and tools. While the linked
  file holds changes DevTune doesn't have yet, `upload` refuses the run and
  names `push`; `runs` and `repo` stay on this machine and don't count. A
  run of an add request or tools the file has since changed still uploads as
  the template. A signed-out run of an unlinked setup file names `push`
  before `upload`. `run --category` still keeps its bundle on this machine,
  and a later `upload` still files it under the template.
- When the project already has a setup of a file's template, `push`'s
  refusal names both ways out: `--link --setup <id>` to replace that setup,
  or `push <file> --new` to save the file as a new setup beside it. On a
  terminal, without `--json`, with one such setup that the file would
  change, `push` shows what replacing it would change and asks whether to replace it, save a new setup
  (template files only) or skip the file. When another setup file is
  already linked to that setup, it offers only a new setup or skip. With
  several such setups, `push` lists their ids and the commands to choose
  one. Skip is the default, and a push that skips a file exits `1`. A file
  that already matches the one setup is linked to it without asking.
- `upload` names each run by its 8-character id. `upload --json` still
  gives each bundle's full path as `dir`.
- When the agent edits a check file, `run`, `results` and `inspect` name the
  files it changed beside the `Unmeasured` check. `init` and `validate` warn
  when `check.files` lists a package manifest or lockfile, which agents often
  edit.
- `inspect`'s Failures leaves out a read-only probe that sends its errors to
  `/dev/null` and exits `1`, and a `kill` or `pkill` that exits `137`, `143`
  or `144`. `--transcript` keeps them, and `--json` marks them `benign`.
  When the check failed or a request got a 5xx response, the page ends with
  `Next`: the failed check's step and exit code, and the first host whose
  requests got a 5xx response, with a count of any others. `--requests`
  lists them all.
- `catalogue` heads its list `Templates:`, and `results` names
  `run <setup>` for a missing bundle directory. `init` wraps a refused
  answer's reason to the terminal and shows `tools.others` as a count once
  it writes the file. After the early stop sees a pick, the stage line still
  shows the agent's latest step when the terminal has room, and its countdown
  ticks once a second and never reads `0:00`.
- The sandbox's CA setup proxy listens on 127.0.0.1 only, as its other two
  proxies do.

## 0.14.0

- A setup file holds the other tools it measures in `tools.others`, so a run
  measures the file's own tools. `from:` names the template the file started
  from, and the file's stacks must run in it. A file that leaves out its job
  line, requests or `tools.others` still has them filled from `from:` for
  this release; `push` writes them into a file it links. A template
  file whose tools differ from its template's runs as a custom setup.
  `validate` and `pull` say a file that uses `tools.others` needs 0.14.0.
- `init --from` writes the template's job line, requests and every other
  tool into the file. `init --category` still works but warns: pass `--from`
  instead.
- `run --category` is a local try of a built-in template: it uploads nothing
  and never touches a project's setup. To upload a template's runs, write a
  setup file with `init --from`, push it and run it. The GitHub Action's
  `category` input needs `no-upload: true` from this release.
- `push` saves every setup the same way, with its job line, requests and
  full tool list, so DevTune holds exactly what the file holds. It refuses a
  changed `from:`, and after a save it writes the template's parts into an
  older file it links. When the project has several setups of the file's
  template, pass `push --setup <id>` to name the one to save onto, or
  `push --new` to save the file as a new setup beside them; `push` refuses to
  guess. `push --link` saves onto the exact setup named, never the oldest
  copy.
- `init`, `pull` and `push` refuse a setup file under a symbolic link, or
  under a linked folder between it and the repository root, before anything
  is saved.
- `upload` reads a bundle's setup from the path the run recorded, with or
  without a `.yaml` extension. `pull <path>` updates a linked setup file at
  that path, outside `agentpicks/` included. Refusals for unpushed or
  conflicting setup files name a command that works.
- A use run's success check accepts only the result its own start wrote, and
  its proxy listens on loopback only.
- OpenCode's bundled model list offers Claude Fable 5.2, GPT-6.2 Astra and
  GPT-6.2 Sol in place of Fable 5.1, GPT-6 Astra and GPT-6.1 Sol.
- Help and messages say template, not category.

## 0.13.0

- `doctor` tells OpenCode and Pi users the setting to paste and the config
  file to paste it into, or to choose a model with `--model` when that is
  what was wrong. Under each agent it shows whether `ANTHROPIC_API_KEY` and
  `OPENAI_API_KEY` are set, warning only for the one its model needs.
  `doctor --json` adds the config files checked and the keys' set or unset
  state. The cached images' disk figure, and the point where `doctor`
  suggests `cleanup`, include their Docker build cache. Signed out, the
  `Next:` line no longer adds `--no-upload`.
- `push --json` and `upload --json` print one JSON object of what each file
  or bundle did. `--json` commands print no hints on standard error, and a
  Codex run's Usage row names the model it was asked for.
- While a run works, `Pick seen` names the tool the agent picked. With
  several runs at once, each row names its agent once. `--verbose` prints
  the agent install line before Docker's build output. The preflight states
  each container's limit and, for several runs at once, the Docker memory
  each needs.
- `cleanup` and `run`'s old-image removal count an image and its digest as
  one image.
- `run` and `pull` name the setup file `push --link` will find. Every
  refusal that names a command names it as you ran `agentpicks`, such as
  with `npx`, and `init` wraps its text at 80 columns.
- The npm README is a short start that links into the docs.

## 0.12.0

- A run watches the files your success check lists (`check.files`,
  `--check-files`): one whose agent edits, deletes or creates one reads as
  the agent changed the check, even when the check command isn't found.
- `push --link` saves a setup file with no `id` onto the project's DevTune
  setup of its category, and names each field the save changes. `push`,
  `pull`, `run` and `upload` name a command that works when they refuse a
  file for its link.
- `agentpicks agent-install <agent>` prints, as JSON, how to install the agent
  at the version this release locks. The GitHub Action's `install-agent: true`
  installs `agent` that way before the run.
- `inspect` says a run stopped early only when the early stop stopped the
  agent. `inspect --json` includes the run's failures, and
  `inspect --requests` shows each request's time from the start of the run.
- In the local sandbox, a success check step that leaves processes behind,
  such as `npm run build`, stops at its time limit instead of 2 seconds after
  it.

## 0.11.1

- A Use your tool success check step that reaches its time limit stops at the
  limit, instead of 2 seconds after it.

## 0.11.0

- `run` goes 2 runs at a time by default when Docker has room for them. When
  it doesn't, or Docker doesn't report its CPUs, memory or free disk, `run`
  says which and runs them one after another. Off a terminal, each line a run
  prints starts with its number, such as `[2/4]`, and signed in, bundles
  upload in run order. Pass `--concurrency 1` for one at a time and the output
  of 0.10.0.
- `--concurrency <n>` runs up to `n` runs at once, from 1 to 8. Set above 1,
  `run` checks Docker first and refuses with the most runs that fit when it
  lacks room. The runs share the agent's sign-in or key. The GitHub Action
  takes a `concurrency` input.
- On a Docker with no buildx, `run` builds its images with Docker's classic
  builder instead of failing.
- A failed agent image build names its stage as `run`'s progress does:
  `Failed at installing <agent> <version> into a cached image`.
- `init` asks which files your success check's command uses, and
  `--check-files` answers it; `push` and `pull` carry them. A run doesn't
  watch them yet.

## 0.10.0

- The first `run` on a machine pulls the sandbox image from
  `ghcr.io/devtunehq/agentpicks-sandbox`, by the digest pinned in this
  release, instead of building it. When the pull fails, `run` prints Docker's
  reason and builds the same image locally. Set `AGENTPICKS_NO_PULL=1` to
  skip the pull. Each agent's cached image now adds only that agent's install.
- `doctor` says whether the sandbox image was pulled or built on this machine.
  `cleanup` also removes the sandbox image's build cache.
- The sandbox's logging proxy listens on 127.0.0.1 only.
- `run`, `inspect` and `results`, and their `--json` and `--markdown` output,
  show a run's token counts when its bundle holds the whole run's usage, and
  `Unmeasured` with the reason when it doesn't. Cost reads `Unmeasured`:
  your provider's billing shows it.
- Before a test of 3 or more runs on a flagship model (Claude Opus or Fable,
  or a GPT-6 Astra or Sol release) that the agent's own config chose, `run`
  says so and how to pick another with `--model`.
- `open` opens a saved receipt only when it's on the configured DevTune
  address, and names any other host instead of opening it.
- Signed-out hints name `login` the way you launched the CLI, under `npx` and
  `pnpm exec` too.
- `--json` output, `inspect` and `doctor` included, keeps every value exact:
  characters the terminal filter would strip are escaped instead.

## 0.9.0

- `--json` output now names agents by their `--agent` names: `results --json`
  and `inspect --json` print `"agent": "claude-code"` and `"muse-code"` (and
  `inspect --json` prints `transcript.format: "claude-code"`) where they
  printed `claude_code` and `muse_code`. Scripts matching the underscored
  names need updating. Bundles and uploads are unchanged.
- `results` shows which tool each agent picked on each stack. When a setup's
  runs span more than one agent or stack, each count line gets a line per
  agent and stack, in the table and in `--markdown`.
- `list`, `validate` and `whoami` take `--json`.
- In a terminal, `init` asks its lists by arrow-key menu: Up and Down move,
  Space selects where several are allowed, and Enter confirms. Without a
  terminal that can take a menu, and in CI, it asks numbered questions as
  before. Numbered lists fit 80 columns.
- `validate` and `pull` note a setup file's minimum version only for features
  new in the running minor release.
- New `open` command: opens an uploaded run's DevTune page from the link
  `upload` saved beside its bundle. With no run id, it opens the latest one.
- Hints and recovery messages name the command as you launched it:
  `npx @devtune/agentpicks ...` under `npx` or `npm exec`, `agentpicks ...`
  otherwise. `--help` fits one screen, grouped by task.
- `upload` of a missing directory, or of a file, says which directory to use.
  Signed out, it says so before anything about setup links.
- `doctor` names the OpenCode and Pi config files it checked and whether
  `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are set, and suggests `cleanup`
  once Agent Picks images pass 5 GB.
- A run with nowhere to upload (signed out, or `--no-upload`) no longer asks
  DevTune for the machine's egress IP.
- The default `agentpicks-runs/` folder keeps itself out of Git on every run,
  without `init`, and in the GitHub Action.
- `run`, `upload` and `validate` finish with their real exit status when
  stdout closes early, as in `agentpicks run ... | head -1`: the bundle is
  still written, uploads finish and sandboxes are cleaned up.
- `inspect` says when it can't read a run's request log, instead of showing
  no outside requests, and counts unfinished requests by id.
- When creating a sandbox network fails, `run` shows Docker's error.

## 0.8.0

- `run` shows what the agent is doing while it works. In a terminal, the
  status line shows the agent's latest step, then counts down once the early
  stop has seen a pick. `--verbose` prints each step as
  `inspect --transcript` renders it, in place of the bundle's file list. In
  CI nothing streams live: `--verbose` prints the run's transcript once its
  bundle is written. Everything shown is redacted with the bundle's own rules,
  and text from the agent can't issue GitHub Actions workflow commands. The
  sandbox image build's log shows only with `--verbose` or when the build
  fails.
- `inspect` shows what failed. The run page gets a `Failures` section, and
  `--requests` marks failed requests, including a refused or unresolvable
  connection that earlier versions didn't record at all. `--transcript` shows
  a failing command's exit code and its first error lines. Google Fonts
  requests from a stack's own build collapse to one line.
- Each sandbox runs on its own Docker network, so two `agentpicks run`
  sessions on one machine can't reach each other's sandboxes. `cleanup` and
  an interrupted run remove these networks, and expired ones are removed on
  the next run. When Docker has no addresses left for a new network, `run`
  says so and suggests `docker network prune`.
- `init` adds `agentpicks-runs/` to `.gitignore` in a git repository, so
  bundles aren't committed by accident.
- In the GitHub Action, a bare `setup` name runs the matching
  `agentpicks/<name>.yaml` or `.yml` in the checkout before looking in
  DevTune. The new `setup-source: devtune` input runs the DevTune setup of
  that name instead. The Action docs list the install command for every
  agent at its tested version.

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
  a run stage, and a failed build reads as a setup failure. `doctor` lists
  these images with their sizes, and `cleanup` removes them and the build
  cache their builds left, on the builder that made it; when it can't tell
  which builder that was, it removes no build cache and says so.
- `results` names the tool a run picked when its packages map to one catalogue
  tool, counts use runs on their own line, and adds stack, intent and time,
  in `--json` too. `agentpicks inspect <run id>` shows one run: its request,
  pick, timing and check, with `--diff`, `--transcript`, `--requests` (each
  request's method and status) and `--json`.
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
  needs. It defaults to the detected stacks or Next.js when the repository
  can't be tested or the setup has a catalogue tool of yours, however you
  named it, `--tool` and `--yes` included. It asks where to test and which
  agents first, keeps each prompt within 80 columns, and prints the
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
