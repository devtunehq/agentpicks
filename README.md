# @devtune/agentpicks

Test which tools the coding agents on your machine pick when they build your kind of app. `agentpicks run` gives an agent a real request (add error tracking, choose a database) in a starter app or your own repository, inside a fresh Docker container, and writes what it did to a bundle on disk: its transcript, its code changes, every URL it fetched and every package it installed. `agentpicks results` reads which tool each run picked. Apache-2.0.

## Quickstart

You need Node.js 20 or later, Docker running with 20 GB free on its disk, and a coding agent installed on this machine: Claude Code, Codex, OpenCode, Pi, the Antigravity CLI or Muse Code. No DevTune account.

```sh
npx @devtune/agentpicks doctor
npx @devtune/agentpicks run --category error-tracking --stack express --agent claude-code --no-upload
npx @devtune/agentpicks results
npx @devtune/agentpicks inspect RUN_ID
```

1. `doctor` checks Node.js, Docker and its free disk, and each agent. Run it until the agent you want to test reads `ready to run`: the Antigravity CLI needs `GEMINI_API_KEY`, and OpenCode and Pi need a model set in their own config. See [Credentials](#credentials) and [The agent](#the-agent). When no check fails and it measured Docker's disk, it ends with a `Next:` line holding the `run` command for the first agent ready to run.
2. `run` tests error tracking in an Express starter app with one agent, in a fresh container, and keeps the bundle on this machine in `./agentpicks-runs`. Use the agent `doctor`'s `Next:` line names, or another that reads `ready to run`. The run's `Pick:` line shows the tool the agent picked, and its `Bundle:` line where the bundle is. To upload it, run `npx @devtune/agentpicks login`, then `npx @devtune/agentpicks upload` with the path from its `Bundle:` line.
3. `results` shows which tool each run picked.
4. `inspect` shows one run. Replace `RUN_ID` with the start of an id from the `RUN` column of `results`.

To test every agent ready here, with a setup you can commit, run `init`, then the setup it writes:

```sh
npx @devtune/agentpicks init --category error-tracking --stack nextjs --yes
npx @devtune/agentpicks run error-tracking
```

`init` writes `agentpicks/error-tracking.yaml`: test error tracking in a Next.js starter app with each agent ready here. `init` with no flags asks its questions instead, and `agentpicks catalogue` lists the categories and stacks it takes.

Signed out, bundles stay on this machine. `agentpicks --help` lists commands by task. `agentpicks <command> -h` prints a command's flags and examples. To install the command, run `npm install -g @devtune/agentpicks`.

To have DevTune analyse the runs (what the agent said it picked, pick rates, loss reasons and the Actions that follow), see [Upload](#upload). No DevTune account yet? [Sign up](https://devtune.ai/auth/sign-up) and create a project, or have your coding agent [set one up](https://docs.devtune.ai/getting-started/agent-setup).

## Contents

[Requirements](#requirements) · [Run](#run) · [What a run prints](#what-a-run-prints) · [Your repository](#your-repository) · [The agent](#the-agent) · [Credentials](#credentials) · [Upload](#upload) · [Results](#results) · [Inspect a run](#inspect-a-run) · [Clean up](#clean-up) · [Setups](#setups) · [GitHub Actions](#github-actions) · [The bundle](#the-bundle). The full guide is [Run tests on your machine](https://docs.devtune.ai/agent-picks/run-on-your-machine).

## Requirements

- Docker, running. Each run uses a fresh container with 2 CPUs and 4 GB of memory, needs 20 GB free on Docker's disk and may write up to 15 GB there. The sandbox image is for your machine's own architecture, x86_64 or arm64.
- Node.js 20 or later.
- A coding agent installed and ready to run: Claude Code, Codex, OpenCode, Pi, the Antigravity CLI or Muse Code, with the key or sign-in in [Credentials](#credentials).
- To upload, a DevTune sign-in or project API key with the Agent Picks Run scope, on an Agent Picks Local Runner, Cloud or Enterprise plan; Visibility too for a linked setup file, a DevTune setup's name or a category, and Actions Write for a category the project has no copy of yet. Running on this machine needs neither.

`agentpicks doctor` checks all of these without starting a run, prints how to fix each problem, and exits non-zero if a check fails. For OpenCode and Pi, `doctor` names the config files it checked and whether `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` are set. If `doctor` suggests `cleanup`, run it to reclaim space from cached Agent Picks images and their build cache.

## Run

```sh
agentpicks run error-tracking
agentpicks run --category error-tracking --stack nextjs --runs 3
agentpicks run --category error-tracking --repo . --agent codex --model gpt-6-luna
```

`agentpicks run <setup>` runs a [setup](#setups); `--category` runs a built-in category without one, in a `--stack` (`agentpicks catalogue <category>` lists them; the Rails stacks need an x86_64 machine) or your repository (`--repo`). `--agent` picks the agent when several are installed, `--runs` sets how many, `--concurrency` how many go at once (without it, 2 when Docker has room, else one after another; `--concurrency 1` runs them one after another; the runs share the agent's sign-in or key), `--out` where bundles go (default `./agentpicks-runs`), and `--verbose` prints each step of the agent's transcript as it works, as `agentpicks inspect --transcript` shows it, and Docker's output while the sandbox image builds. In CI (`CI` or `GITHUB_ACTIONS` set), `--verbose` instead prints the redacted transcript of each bundle once it is written, and Docker's output only when a build fails. `agentpicks run -h` lists every flag. Cursor is refused: there is no capture for its runs yet.

Signed out, `run` prints `Not signed in to DevTune: bundles stay on this machine.` and keeps every bundle here. Signed in, it uploads each bundle once it is written, and with several runs at once in run order; `--no-upload`, or `AGENTPICKS_NO_UPLOAD` set to anything, keeps them here. A project id alone, with no key or saved login, counts as signed out. `AGENTPICKS_REQUIRE_UPLOAD`, set to anything, makes a signed-out run refuse instead, for CI; `--no-upload` and `AGENTPICKS_NO_UPLOAD` still keep the bundles here.

Uploading, `--category` runs the project's own copy of the category, so its runs are listed on that copy, and creates the copy first when the project has none (that needs Actions Write). A copy that asks an add request of its own is refused before Docker starts, since anyone who can edit it in DevTune could change what the agent runs with your keys: `agentpicks pull` it, commit the file and run that. Not uploading, `--category` runs the public category itself.

### What a run prints

Before the first run, `run` prints the agent, its version and model, the test, what it passes and copies from your machine, where bundles go, and what each run needs from Docker. When 3 or more runs would use a flagship model (Claude Opus or Fable, or any GPT-6 Astra or Sol release) that the agent's own config chose, it says so; pass `--model` to use another, with `--agent` when the setup runs several agents. While a run works, it shows its stage and the time it has taken: `Pulling the sandbox image` when this version of agentpicks has no sandbox image yet, `Installing <agent> <version> into a cached image (once per version)` the first time an agent version runs, then `Starting the sandbox`, `Setting up <stack> with <agent> <version>` or `Setting up your repository with <agent> <version>`, `Running <agent>`, `Collecting what the agent did` and, for a use run with a success check, `Checking the test app before the agent starts` before the agent and, once that check passed, `Checking what the agent left`. When the pull fails, `run` prints Docker's reason and builds the image here instead, as `Building the sandbox image`; set `AGENTPICKS_NO_PULL=1` to build it here without pulling. On a terminal the line updates each second, and while the agent runs it shows the agent's latest step (once `run` has read the project's secret files, so it can mask them), or `Pick seen, stopping in <time>` once the early stop has seen a pick; elsewhere it prints when a stage starts, every 30 seconds, and when the early stop sees a pick. Docker's build output for either image shows only with `--verbose`, or its last lines when a build fails. Each run ends with its outcome:

```
Finished in 185 s. Stopped 60 s after Claude Code made its pick.
Pick: sentry (@sentry/nextjs)
Tokens: Unmeasured (stopped before Claude Code reported its usage)
Bundle: /home/you/app/agentpicks-runs/2830ec6c-c4b6-46ca-8023-c0ef7b102a77 (229.7 KB, 22 files, 0 redactions)
```

`Pick` reads `none` when the agent added no tool's package, code or config, and `Unmeasured` with the reason when the bundle can't settle it. `Tokens` gives the run's input tokens, with the cache reads and cache writes among them, and its output tokens, only when the bundle holds the whole run's usage: Claude Code's usage when it finishes, Codex's turns when every turn completed and Codex wasn't stopped, or the proxy's usage log when every model call went to `api.anthropic.com` or `api.openai.com` and finished with its usage recorded, and no log was cut short. Otherwise it reads `Unmeasured` with the reason. A Claude Code run the early stop ended reads `Unmeasured` unless the proxy's usage log covers every model call it made. `agentpicks` shows no cost: your provider's billing does. A use run adds `Check: passed`, `failed`, `timed out`, `needs a key`, `Unmeasured` or `not run (--no-check)`. After the last run, `run` prints the `results` and `inspect` commands that look closer.

### Your repository

`--repo <path>` tests the git repository at that path at one commit: `HEAD`, or `--ref`. Every run copies that commit's committed files into its container, read from git's object store: never the working tree, and never `.git`. Your checkout is only read. Uncommitted changes and untracked files aren't included, so commit what you want tested. A path outside a git repository, a repository with no commit, a `--ref` that names no commit, a commit with submodules, and a partial clone missing the commit's files are refused. `agentpicks` reads only committed objects, with none of your `GIT_*` variables, so no hook, fsmonitor or filter runs, and it never fetches; on git older than 2.45, a partial clone is refused.

Dependencies install frozen from the lockfiles at the repository's root:

| Root files | Install |
|---|---|
| `package-lock.json` or `npm-shrinkwrap.json` | `npm ci` |
| `pnpm-lock.yaml` | `pnpm install --frozen-lockfile` |
| `yarn.lock` | `yarn install --immutable` (Yarn 2+, with `.yarnrc.yml`) or `--frozen-lockfile`, through Corepack |
| `uv.lock` | `uv sync --frozen` |
| `requirements.txt`, every line pinned with `==` and a `--hash` | `pip install --require-hashes -r requirements.txt` into `.venv` |
| `Gemfile.lock`, listing `ruby` or an `x86_64-linux` platform (x86_64 only) | `bundle install`, frozen |

A repository with none of these installs nothing. `package.json`, `pyproject.toml` or `Gemfile` without its lockfile is refused, as are several Node lockfiles and Bun, Deno, Poetry, Pipenv, PDM, Go, Cargo, Composer, Maven, Gradle, Mix, SwiftPM and pub projects, before a container starts. Committed files can total at most 200 MB. To upload, the repository needs a remote with a network address (`origin`, or the first remote), since DevTune groups a repository's runs by it; signed in without one, `run` refuses before anything starts.

### The agent

`agentpicks` finds the agent on your `PATH`, reads its version and the model its own config sets, and installs that same version into a cached image the first time it runs. The Antigravity CLI and Muse Code run the release DevTune's hosted tests pin, whichever version this machine has. Claude Code runs with its early stop: 60 seconds after the agent installs or wires in a tool of the category, it is stopped.

`--model` overrides the model. Without it:

| Agent | Model without `--model` | Example `--model` |
|---|---|---|
| Claude Code | The `ANTHROPIC_MODEL` variable, else `ANTHROPIC_MODEL` in the `env` block or `model` in its `settings.json`, else its default | `claude-haiku-5-5` |
| Codex | `model` in its `config.toml`, else its default | `gpt-6-luna` |
| OpenCode | `model` in `opencode.json` or `opencode.jsonc` in `$XDG_CONFIG_HOME/opencode` (default `~/.config/opencode`), such as `"model": "anthropic/claude-sonnet-5-5"`; none set is refused | `anthropic/claude-sonnet-5-5` |
| Pi | `defaultProvider` and `defaultModel` in `settings.json` in `$PI_CODING_AGENT_DIR` (default `~/.pi/agent`), such as `"defaultProvider": "openai"` and `"defaultModel": "gpt-6.1-sol"`; none set is refused | `openai/gpt-6.1-sol` |
| Antigravity CLI | Always its own default | None: it runs its own default |
| Muse Code | `MUSE_MODEL`, else `model` in its `settings.json`, else its default | None: it runs its configured model or default |

OpenCode and Pi take `<provider>/<model>`, with provider `anthropic` or `openai`. To make OpenCode or Pi ready to run, set its model there and run `agentpicks doctor` again; `--model` sets the model for one `run` instead. OpenCode in the sandbox runs only the models in the catalogue `agentpicks` pins (`src/run/opencode-models.ts`), since it fetches no model list there. The Claude Code and Codex examples are models real runs used.

### Credentials

Before the first run, `agentpicks` prints what it passes and copies.

| Agent | Passed from your environment, for the run only | Copied into the container |
|---|---|---|
| Claude Code | `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, with `ANTHROPIC_BASE_URL`; also read from the `env` block of Claude Code's `settings.json` | On Linux, the sign-in in `~/.claude/.credentials.json` |
| Codex | `OPENAI_API_KEY` or `CODEX_API_KEY` | The sign-in in `~/.codex/auth.json` |
| OpenCode, Pi | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, for the model's provider | Nothing |
| Antigravity CLI | `GEMINI_API_KEY`, with `GOOGLE_GEMINI_BASE_URL` | Nothing: its Google sign-in is never used |
| Muse Code | `META_API_KEY` | Otherwise, the sign-in in `~/.config/muse/auth.json`, without your name, email or avatar |

Set a custom `ANTHROPIC_BASE_URL` or `GOOGLE_GEMINI_BASE_URL` to an address the sandbox can reach: an IP address rather than a name only your network resolves; `localhost` is the sandbox itself. A copied sign-in leaves out its refresh token, so the container can't renew it or sign this machine out, and a sign-in that expires within 40 minutes is refused until you renew it by running the agent here. Copies are deleted with the container. On macOS, Claude Code and Muse Code keep their sign-ins in the Keychain, which `agentpicks` never reads: set `CLAUDE_CODE_OAUTH_TOKEN` (from `claude setup-token`) or `META_API_KEY`. Codex set to keep its sign-in in the system keyring is refused the same way; set `OPENAI_API_KEY`.

### Upload

```sh
agentpicks login
agentpicks login --api-key
agentpicks whoami
agentpicks upload ./agentpicks-runs
agentpicks logout
```

To upload runs you kept, sign in, save a custom setup with `agentpicks push` (see [Setups](#setups)), then run `agentpicks upload ./agentpicks-runs`. A kept run uploads once its setup is pushed with the same `from`, add request and tools the run tested. Uploading a bundle again is safe: it sends only what DevTune hasn't stored. A bundle whose files changed after it was written is refused.

`agentpicks login` signs in to DevTune in your browser, where you choose the project and approve its scopes; `--no-browser` prints the address to open on this machine. `login --api-key` saves a project API key with the **Agent Picks Run** scope instead: paste it at the prompt, which doesn't echo it, or pipe it in. It asks DevTune which project the key belongs to; `--project <project id>` saves it for that project without asking. Either is saved to `agentpicks/credentials.json` under `$XDG_CONFIG_HOME`, `%APPDATA%` on Windows or `~/.config`, readable only by you. Before anything starts, `run` and `upload` check the sign-in with DevTune, and stop, saying to run `login` again, if it can't be renewed or lacks Agent Picks Run; if DevTune can't be reached, they warn and carry on. A sign-in that stops working during a long `run` is refused at upload, and the bundle stays on disk. Uploads act as the signed-in member, who needs DevTune management permission on the account and edit rights on the project.

`agentpicks whoami` prints the DevTune API address, the project as `<name> (<id>)`, and where the login came from: `DEVTUNE_API_KEY`, a saved sign-in or a saved API key. It exits 1 when signed out, when DevTune refuses the credential, or when `DEVTUNE_PROJECT_ID` names another project than the key's. When DevTune can't say the project's name for another reason, it says so, and exits 0 if the project id is known from `DEVTUNE_PROJECT_ID` or the saved login, 1 if not. `whoami --json` prints the same as one JSON object: `signedIn` is `false` when signed out or when the credential is refused, and `problem` says why. `agentpicks logout` removes the saved login; a `DEVTUNE_API_KEY` set in your environment stays in effect.

In CI, set `DEVTUNE_API_KEY` to a project API key: it overrides the saved login, and the key alone is enough, since `agentpicks` asks DevTune which project it belongs to. `DEVTUNE_PROJECT_ID` is optional:

- Set to a project other than the key's, it is refused: `DEVTUNE_API_KEY belongs to project <name> (<id>), and DEVTUNE_PROJECT_ID names project <other>. Unset DEVTUNE_PROJECT_ID to use the key's project, or set a key for <other>.`
- When DevTune can't name the key's project, such as when it can't be reached, runs carry on with `DEVTUNE_PROJECT_ID` if it is set, and stop if not.
- Without a key, it must name the saved sign-in's project.

`DEVTUNE_API_BASE_URL` sets the API address, default `https://devtune.ai/api/v2`. A key DevTune refuses reads `DevTune refused the API key in DEVTUNE_API_KEY: <message> Copy the API key again from API Keys in DevTune, or unset DEVTUNE_API_KEY and run agentpicks login.`

After each upload, `run` and `upload` print the run id and, when DevTune returns one, `View in DevTune:` with the run's page; otherwise `Upload status:` with the upload's API address. If DevTune refuses an upload, `run` prints the reason and the command that sends the bundle later, and starts no further runs. The bundle stays on disk either way.

Run `agentpicks open` to print and open the most recently saved DevTune run page. Pass a run id or its first characters to open a specific run. If you used a custom `--out`, pass it to `open --dir`.

### Results

```sh
agentpicks results
agentpicks results ./agentpicks-runs ./ci-runs --json
agentpicks results --markdown > results.md
agentpicks inspect 2830ec6c --diff
```

```
RUN       SETUP           STACK    INTENT  AGENT        MODEL             TIME   PICK    CHECK
2830ec6c  error-tracking  nextjs   add     claude-code  claude-haiku-5-5  3m05s  sentry
898e9b3f  error-tracking  nextjs   add     codex        gpt-6-luna        4m24s  sentry
7a598ab5  error-tracking  express  use     claude-code  claude-haiku-5-5  3m29s  sentry  passed

error-tracking: sentry 2 (2 runs)
  claude-code on nextjs: sentry 1 (1 run)
  codex on nextjs: sentry 1 (1 run)
error-tracking use runs, check: passed 1 (1 run)

Tokens: 200k input, 2.5k output over 1 of 3 runs; 2 Unmeasured.
```

`agentpicks results` prints a row for each run in `./agentpicks-runs`, or the directories named, then each setup's `add` runs by the tool they picked and its use runs by their check, each count broken down by agent and stack when its runs span several, then a `Tokens` line summing the runs whose tokens are counted and saying how many are `Unmeasured`. `STACK` reads `repo@<commit>` for a run in your repository. `PICK` is the catalogue tool whose packages the run added, a package no catalogue tool matches, `code: …` or `config: <path>` for code or a config file that matches, `none`, or `Unmeasured`. The pick is read from the bundle the way the run's early stop reads it. A run reads `Unmeasured`, with the reason under the counts, when:

- its bundle fails its checks, or was written before `agentpicks` recorded a run's early-stop patterns;
- a check is unread, because its files weren't captured or the diff was cut at its size limit, and no earlier check found a pick;
- the early stop saw a pick that the run's final files no longer show;
- no check found a pick, and the setup measures a catalogue tool its early stop doesn't hold, whose signals only DevTune has.

`--json` prints the rows as JSON, naming each agent as `--agent` takes it, such as `claude-code`, with each run's `usage`. `--markdown` prints GitHub Markdown, to paste into a pull request; the GitHub Action writes it to the job summary. A directory with no bundle exits 1. What an agent said it picked, and rates across runs, come from DevTune's analysis of an uploaded run.

### Inspect a run

`agentpicks inspect <run id>` shows one run: its request, the pick and the packages that show it, the agent's messages that name it, the requests it made outside package registries and model APIs, its token counts under **Usage** (per model when the source names the model; a Codex run counted from its turns gets one total), and the files it changed. It takes the id's first characters; `agentpicks inspect -h` lists the views of the diff, transcript and requests. Look under **Failures** for failed requests and tool calls. Use `--transcript` for a failed tool call's exit code and error excerpt.

### Clean up

`agentpicks cleanup` removes Agent Picks containers, their networks, and unused sandbox networks past their run's deadline. It also removes the sandbox image, each agent version's cached image, and the build cache the sandbox and agent images' builds left. Pulling or building a new version's sandbox image removes older versions' images. Bundles stay.

## Setups

A setup is what you test, kept as a YAML file in the `agentpicks` folder at your repository's git root. Its name is its file name without `.yaml` or `.yml`.

```sh
agentpicks init
agentpicks init --category authentication --tool clerk --competitors authjs,okta --stack nextjs --agent claude-code --name auth --yes
```

`agentpicks init` writes a setup from questions whose defaults come from the repository; Enter takes the default, and lists take a number, a key or ranges such as `2, 5-8`:

- **Job**: a built-in category, which the file inherits with `from:`, or a job line of your own, whose add, recommend and hosted requests it asks next. The default is the category of your tool.
- **Your tool** (from your `package.json` name or git remote, such as `sentry` from `getsentry/sentry-docs`) and its **competitors**.
- **Where to test**: this repository (`repo`), every stack (`all`), or stacks. The default is `repo` in a git repository whose commit can be tested, unless it names a catalogue tool, such as a vendor's own docs site, or the setup has a tool of yours. Otherwise, the default is the stacks your `package.json` and lockfiles name, else `nextjs`.
- **Agents**: those installed here that `run` could start now.
- **Use your tool**, with a tool of yours: the request `run --only use` asks, and a check command. See [Use your tool](#use-your-tool).
- **Runs** and the setup's **name**.

On a terminal, choose from menus with the arrow keys: Space selects where several can be chosen, and Enter confirms. Each question has a flag that takes keys (`agentpicks init -h` lists them); `--yes` takes every default, and fails, naming what it couldn't detect, when there's none. Off a terminal, a question no flag answers needs `--yes`. Signed in, DevTune drafts a job line's requests, competitors and each tool's packages; drafts count against the project's hourly draft allowance. Signed out, type them on a terminal, or have your coding agent write the file against `agentpicks schema` and check it with `agentpicks validate`. `init` checks the file before writing it, and won't replace a setup of the same name without `--force`. It ends with the command that runs the setup and, for a category, the command that writes the same setup in another repository.

In a git work tree, `init` offers to add `agentpicks-runs/` to the root `.gitignore` when Git would include the bundles. `--yes` adds it automatically.

`agentpicks/feature-flags.yaml` tests a job of your own:

```yaml
job: Add feature flags
requests:
  add: Add feature flags to this app, and put a new checkout page behind one.
tools:
  own:
    key: acme-flags
    name: Acme Flags
    domain: acme.dev
    signals:
      packages:
        npm: ['@acme/flags']
      configNames: [ACME_FLAGS_KEY]
  competitors:
    - key: launchdarkly
      name: LaunchDarkly
      domain: launchdarkly.com
      signals:
        packages:
          npm: ['@launchdarkly/node-server-sdk', launchdarkly-node-server-sdk]
        configNames: [LAUNCHDARKLY_SDK_KEY]
stacks: [nextjs, express]
agents: [claude-code, codex]
runs: 3
```

| Field | |
|---|---|
| `job` | The job line, one line of up to 300 characters, which labels the setup. A new job line is at least 8 characters. Required without `from`. |
| `from` | A built-in category, as `--category` takes it. The setup inherits its job, requests and tools. |
| `requests` | One request per intent: `add`, `recommend`, `hosted` and `improve`, each one line of 8 to 300 characters that names none of the setup's own tools. A run asks `add`, which a setup without `from` must give. With `from`, `null` leaves out the category's request of that intent, except `add`. `use`, which `run --only use` asks, names your tool (`tools.own`) and no competitor. |
| `check` | The success check a `use` run runs: `default` (the test app's own check, default `true`), `command` (one line of up to 1000 characters, run from the test app after it) `timeout` (seconds the command may take, 10 to 300, default 300; only with a command) and `files` (the files the command uses; a run whose agent edits one reads as the agent changed the check: up to 20 paths from the test app's root, such as `test/smoke.js`, with no leading `/`, `..` or pattern; only with a command. Without it, `push` leaves the files DevTune lists as they are; `[]` clears them). |
| `tools` | `own`, your tool, and `competitors`. Your setup lists up to six `competitors`; a file pulled from one of DevTune's public boards may list every tool the board ranks. Each is a catalogue tool's key (`sentry`), or a full entry: `key`, `name`, `signals` and optionally `domain`. A full entry's key can't be one of the `from` category's. A setup without `from` needs at least one tool and holds at most seven; a setup `from` a category holds its category's tools plus seven. A setup from a category that names a catalogue tool its category doesn't measure is custom. |
| `signals` | How a tool is recognised: `packages` by `npm`, `pypi` or `gem` (ending in `*` matches by prefix, ending in `/` every package under that scope, so `@acme/` matches `@acme/flags`), `configNames` (environment variable names or API hosts), and `importPatterns`, `configFiles`, `configPatterns`, `commandPatterns`, `selfHosted` (patterns of up to 200 characters that RE2 compiles), `aliases`, `brandDomains`, `frameworkBuiltIn`, `yieldsTo` and `receivesFrom`. A tool with only `aliases` and `brandDomains` is recognised when an agent names it, and the early stop doesn't watch for it. Tools can't yield to each other in a loop. |
| `stacks` | Starter apps to test in, as `--stack` takes them. A setup without `from` can't use `nextjs-github-actions`, `fastapi-aws` or `rails-own-servers-eu`. |
| `repo` | Your repository, in place of `stacks`: a path from the repository root, such as `.`, or `path` and `ref`. |
| `agents` | `claude-code`, `codex`, `opencode`, `pi`, `antigravity` or `muse-code`. Without it, the one agent installed runs. |
| `runs` | Runs per agent and stack. Default 1. |
| `id`, `synced` | The DevTune setup the file is linked to, and what both held when they last matched. `pull` and `push` write them; don't edit them. |

`agentpicks schema` prints the file's JSON Schema, `schema/setup.v1.json` in this package and at `https://raw.githubusercontent.com/devtunehq/agentpicks/v<version>/schema/setup.v1.json`. `init` and `pull` start a file with a `# yaml-language-server: $schema=` line, so an editor with YAML support checks it. `agentpicks validate` checks every setup file, or the ones named, against the schema and the catalogue, prints each problem as `file: field: fix`, and exits 1 if any file fails. `agentpicks list` prints each setup and, signed in, the project's DevTune setups and whether a linked file is in sync.

`agentpicks run <setup>` takes a setup's name or path, and asks its `add` request for each agent and stack, as many times as the setup's `runs` says. Flags override the file: `--stack` or `--repo`, `--ref`, `--agent` and `--runs`; `--model` sets one agent's model, so a setup with several agents needs `--agent` with it. Claude Code's early stop watches for the setup's tools by their package and config names, so a setup whose tools are all named by key alone, or yield to another (`yieldsTo`), isn't stopped early. On a terminal, `run` with no setup asks which to run.

### Use your tool

`agentpicks/sentry-use.yaml` asks agents to add error tracking with your tool, Sentry, and checks the result:

```yaml
from: error-tracking
requests:
  use: Add error tracking to this app with Sentry.
check:
  command: node -e "require('@sentry/node')"
  timeout: 120
tools:
  own: sentry
stacks: [express]
```

`agentpicks run sentry-use --only use` asks the setup's `use` request and measures whether the agent's integration works. The early stop is off. The success check runs on the untouched test app before the agent starts and again on what it left: the test app's default check, or `check.command` when `check.default` is `false`. It reads passed, failed, timed out, or Unmeasured with the reason, such as a test app that fails its own check before the agent, a file the check depends on that the agent changed, or a check that needs a key. `--no-check` skips both. `--only use` runs only a setup file, never a DevTune setup with no file, since its request and check command run on your machine; uploading, `agentpicks push` the file first.

`requests.use` and `check` need `agentpicks` 0.5.0 or later, and `agents: [muse-code]` 0.7.0 or later. `validate` and `pull` print the version a file needs when a feature it uses is new in the installed minor release.

### DevTune setups

```sh
agentpicks pull
agentpicks push feature-flags
agentpicks run add-feature-flags
```

A setup file linked to a DevTune setup (it has an `id`) uploads under that setup. An unlinked setup `from` a category, with no requests or tool signals of its own, uploads as that category. Any other setup is custom, and a signed-in `run` refuses it: pass `--no-upload` to run it locally, or `agentpicks push` the setup so its runs upload. A linked file with changes not pushed, or whose DevTune setup changed since the file last saw it, is refused before it starts: push or pull first. DevTune refuses an upload whose prompt isn't its setup's current request, as `prompt_mismatch`.

`agentpicks pull` writes each of the project's DevTune setups into its linked file or `agentpicks/<name>.yaml`; it won't replace a file with changes not pushed, or an unlinked file of that name, without `--force`. `agentpicks push` saves each setup file, linking a new one; it refuses with `setup_changed` and saves nothing when the DevTune setup changed since the file last saw it. A setup `from` a category saves as the project's setup of that category, and a tool added outside the category saves the category's copy. Name catalogue tools by key alone. For a new file with `repo`, push saves the stacks it detects; with none detected, replace `repo` with `stacks` and pass `--repo` when running.

`agentpicks run <name>` also runs a DevTune setup with no file here, by the name `list` shows. A job, or a copy that asks an add request of its own, is refused before Docker starts: `agentpicks pull` it and run the file. `list`, `pull`, `run <name>` and an uploading `run --category` need Visibility; `push`, and `run --category` for a category the project has no copy of, need Actions Write; `agentpicks login` asks for both.

## GitHub Actions

The `devtunehq/agentpicks` action runs a setup in your workflow and uploads each run to your DevTune project:

```yaml
name: Agent Picks
on:
  schedule:
    - cron: '0 6 * * 1'
  workflow_dispatch:

permissions:
  contents: read

jobs:
  agentpicks:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: devtunehq/agentpicks@v0.12.0
        with:
          setup: agentpicks/error-tracking.yaml
          agent: claude-code
          install-agent: true
          devtune-api-key: ${{ secrets.DEVTUNE_API_KEY }}
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

Use a Linux runner with Docker and Node.js 20 or later; `ubuntu-latest` has both. Pin a release tag: the action runs the `@devtune/agentpicks` version in its ref's `package.json`. `install-agent: true` installs `agent` at the version the action's `agentpicks` locks, which `agentpicks agent-install <agent>` prints; without it, install each agent the setup lists at a pinned version before the action. Pass the agent's key through `env:` under a name from [Credentials](#credentials). `CLAUDE_CODE_OAUTH_TOKEN` is the only subscription sign-in that works on a fresh runner. A fresh runner has no images, so each job pulls the sandbox image and installs the agent first.

`setup` takes a file path or a name. A bare name looks for a file in `agentpicks/` before looking in DevTune. Set `setup-source: devtune` to run a DevTune setup that shares a local file's name. For `v0.7.0` and earlier, use the file path to run a local setup.

The other way to choose what to run is `category` with `stack` or `repo`. The action passes `runs`, `concurrency`, `agent`, `model`, `only`, `out`, `no-upload` and `verbose` as the `run` flags of the same names, and passes `devtune-api-key`, `devtune-project-id` and `devtune-api-base-url` as the `DEVTUNE_*` variables, never on the command line. Setting `devtune-api-key` or `devtune-project-id` replaces all three `DEVTUNE_*` variables of the job, the API address included. `devtune-api-key` alone is enough. `devtune-project-id` is optional; when set, a key for another project is refused, and set without a key, the step fails unless `no-upload` is `true`. With neither set, the action reads the `DEVTUNE_*` variables of the job. Unless `no-upload` is `true`, the action sets `AGENTPICKS_REQUIRE_UPLOAD`, so a step with no DevTune credential fails rather than keeping its bundles on the runner, unless the job's environment sets `AGENTPICKS_NO_UPLOAD`, which wins. The `bundle-dir` output is the absolute path of `out`; with `no-upload: true`, pass it to `actions/upload-artifact` to keep the bundles. After the run, even a failed one, the action appends `agentpicks results --markdown` to the job summary.

The key needs **Agent Picks Run**; **Visibility** too to upload a linked setup file's runs, run a DevTune setup by name or run a `category`; and **Actions Write** to run a `category` the project has no copy of.

### Other CI systems

```sh
npm install -g @anthropic-ai/claude-code@2.1.295
AGENTPICKS_REQUIRE_UPLOAD=1 npx --yes @devtune/agentpicks@0.12.0 run error-tracking --agent claude-code
```

Set `DEVTUNE_API_KEY` and the agent's key from the CI system's secrets. With no DevTune credential at all, neither a key nor a saved login, `run` keeps the bundles on the machine and doesn't fail; `AGENTPICKS_REQUIRE_UPLOAD` makes it fail instead.

## The bundle

Each completed run writes `<out>/<run id>/`: `manifest.json` (the run's context), `redactions.json` (what redaction removed, per artifact) and `artifacts/`, already redacted. A run that fails writes nothing, unless the early stop stopped it.

`manifest.json` holds the run id, the runner's and agent's versions, the agent's model, the host's OS and architecture, the image digest, the container's egress IP (read from DevTune's `/api/public/egress-ip` on runs that upload, or `null` for local-only runs and failed lookups), the stack or the repository's remote host and path (without credentials) and commit, the category, request intent and exact prompt, a use run's check, start and end times, and each artifact's size and SHA-256. The schema is `bundleManifestSchema` in `src/bundle/schema.ts`.

The artifacts are those a DevTune managed run captures: `transcript.jsonl`, `diff.patch`, `requests.jsonl` (every request the agent's traffic made through the logging proxy), `llm-usage.jsonl`, `deps.txt`, the manifests and lockfiles before and after, `meta.json` and `earlystop.json`, among others. Artifacts analysis doesn't read are trimmed to 50 MiB, DevTune's upload limit; those it reads never are, and `upload` refuses a bundle with one over the limit.

Every artifact is redacted before it is written: the credential values the run used, secrets the agent wrote itself (a value of 12 characters or more assigned to a name such as `AUTH_SECRET` or `API_KEY`), credentials in URLs, private keys, and the [gitleaks](https://github.com/gitleaks/gitleaks) rules. A run that wrote more than 200 secrets writes no bundle, and no further runs start.

## The package

This package is also the open half of DevTune's Agent Picks: the `Sandbox` interface and the Docker provider, the scripts a run uploads into the sandbox, the run lifecycle (`runInSandbox`), the category requests, the committed starters and the trace redaction. DevTune's managed runs use the same code. Classification, parsing, cost and the model proxy stay with DevTune. The npm package ships only the CLI, the Dockerfile and the setup file's JSON Schema.
