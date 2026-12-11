# @devtune/agentpicks

Test which tools the coding agents on your machine pick when they build your kind of app. `agentpicks run` gives an agent a real request (add error tracking, choose a database) in a starter app or your own repository, inside a fresh Docker container, and writes what it did to a bundle on disk: its transcript, its code changes, every URL it fetched and every package it installed. `agentpicks results` reads which tool each run picked. Runs on your machine need no DevTune account. Apache-2.0.

The full guide is [Run tests on your machine](https://docs.devtune.ai/agent-picks/run-on-your-machine).

## Requirements

- Docker, running, with 20 GB free on its disk.
- Node.js 20 or later.
- A coding agent installed on this machine: Claude Code, Codex, OpenCode, Pi, the Antigravity CLI or Muse Code, with its key or sign-in. See [Credentials](https://docs.devtune.ai/agent-picks/cli-runs#credentials).
- To upload runs to DevTune, a sign-in or project API key with the Agent Picks Run scope, on an Agent Picks Local Runner, Cloud or Enterprise plan. See [Sign-in and uploads](https://docs.devtune.ai/agent-picks/cli-uploads).

`agentpicks doctor` checks Node.js, Docker, each agent and the DevTune sign-in without starting a run, and prints how to fix each problem.

## Quickstart

```sh
npx @devtune/agentpicks doctor
npx @devtune/agentpicks run --category error-tracking
npx @devtune/agentpicks results
npx @devtune/agentpicks inspect RUN_ID
```

1. `doctor` checks Node.js, Docker and its free disk, and each agent. Run it until the agent you want to test reads `ready to run`: the Antigravity CLI needs `GEMINI_API_KEY`, and OpenCode and Pi need a model set in their own config. See [Choosing the agent and model](https://docs.devtune.ai/agent-picks/cli-runs#choosing-the-agent-and-model). When no check fails and it measured Docker's disk, it ends with a `Next:` line holding the `run` command for the first agent ready to run.
2. `run --category` tries DevTune's error tracking template with one agent, in a fresh container, and keeps the bundle on this machine in `./agentpicks-runs`. Without `--stack`, it uses the Express starter app; without `--agent` or `--model`, the first agent `doctor` marks `ready to run`. It prints which; pass `--agent` to test another. The run's `Pick:` line shows the tool the agent picked, and its `Bundle:` line where the bundle is. A `--category` run uploads nothing, signed in or out; `upload` sends its bundle later as the template, outside any setup's History.
3. `results` shows which tool each run picked.
4. `inspect` shows one run. Replace `RUN_ID` with the start of an id from the `RUN` column of `results`.

To test every agent ready here, with a setup you can commit, run `init`, then the setup it writes:

```sh
npx @devtune/agentpicks init --from error-tracking --stack nextjs --yes
npx @devtune/agentpicks run error-tracking
```

`init` writes `agentpicks/error-tracking.yaml`, holding the template's job line, requests and tools: test error tracking in a Next.js starter app with each agent ready here. Run `init` with no flags to answer its questions instead.

To have DevTune analyse the runs (what the agent said it picked, pick rates, loss reasons and the Actions that follow), run `npx @devtune/agentpicks login`, then `npx @devtune/agentpicks upload ./agentpicks-runs`. See [Without a DevTune account](https://docs.devtune.ai/agent-picks/run-on-your-machine#without-a-devtune-account).

## Commands

The commands below are written as `agentpicks`, as `npm install -g @devtune/agentpicks` installs it; through npx, run `npx @devtune/agentpicks <command>`. `agentpicks <command> -h` prints a command's flags and examples.

| Command | What it does | Docs |
|---|---|---|
| `doctor` | Check Node.js, Docker and coding agents | [Requirements](https://docs.devtune.ai/agent-picks/run-on-your-machine#requirements) |
| `catalogue` | List templates, tools and stacks | [Write a setup](https://docs.devtune.ai/agent-picks/cli-setups#write-a-setup) |
| `init` | Write a setup file | [Write a setup](https://docs.devtune.ai/agent-picks/cli-setups#write-a-setup) |
| `list` | List local and DevTune setups | [Link a setup](https://docs.devtune.ai/agent-picks/cli-setups#link-a-setup-to-devtune) |
| `validate` | Check setup files | [Write a setup](https://docs.devtune.ai/agent-picks/cli-setups#write-a-setup) |
| `schema` | Print the setup file JSON Schema | [Write a setup](https://docs.devtune.ai/agent-picks/cli-setups#write-a-setup) |
| `agent-install` | Print how to install an agent at its locked version | [Install the agent](https://docs.devtune.ai/agent-picks/github-action#install-the-agent) |
| `run` | Run a setup, or try a template | [Run a test](https://docs.devtune.ai/agent-picks/cli-runs#run-a-test) |
| `results` | Compare runs | [Read the results](https://docs.devtune.ai/agent-picks/cli-results#read-the-results) |
| `inspect` | Examine one run's evidence | [Inspect a run](https://docs.devtune.ai/agent-picks/cli-results#inspect-a-run) |
| `upload` | Send saved bundles to DevTune | [Upload](https://docs.devtune.ai/agent-picks/cli-uploads#upload-a-bundle-later) |
| `open` | Open an uploaded run in DevTune | [Open an uploaded run](https://docs.devtune.ai/agent-picks/cli-uploads#open-an-uploaded-run) |
| `login` | Sign in to DevTune | [Sign in](https://docs.devtune.ai/agent-picks/cli-uploads#sign-in-to-devtune) |
| `whoami` | Show the active DevTune project and sign-in | [Sign in](https://docs.devtune.ai/agent-picks/cli-uploads#sign-in-to-devtune) |
| `logout` | Remove the saved sign-in | [Sign in](https://docs.devtune.ai/agent-picks/cli-uploads#sign-in-to-devtune) |
| `pull` | Download DevTune setups | [Pull](https://docs.devtune.ai/agent-picks/cli-setups#pull) |
| `push` | Save setup files to DevTune | [Push](https://docs.devtune.ai/agent-picks/cli-setups#push) |
| `cleanup` | Remove Agent Picks Docker resources | [Clean up](https://docs.devtune.ai/agent-picks/cli-runs#clean-up) |

## Docs

- [Setup files](https://docs.devtune.ai/agent-picks/cli-setups): write a setup, its fields, and linking it to DevTune.
- [Runs on your machine](https://docs.devtune.ai/agent-picks/cli-runs): run flags, what a run prints, stacks, your repository, the agent and model, credentials and clean up.
- [Use your tool and success checks](https://docs.devtune.ai/agent-picks/use-your-tool): ask agents to use your tool and check the integration works.
- [Bundles and results](https://docs.devtune.ai/agent-picks/cli-results): the bundle, redaction, results, token counts and inspect.
- [Sign-in and uploads](https://docs.devtune.ai/agent-picks/cli-uploads): sign in, API keys, CI, uploads, plans and refusals.
- [Run tests in GitHub Actions](https://docs.devtune.ai/agent-picks/github-action): the action's inputs, agent installs and other CI systems.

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
      - uses: devtunehq/agentpicks@v0.15.0
        with:
          setup: agentpicks/error-tracking.yaml
          agent: claude-code
          install-agent: true
          devtune-api-key: ${{ secrets.DEVTUNE_API_KEY }}
        env:
          ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

Pin a release tag: the action runs the `@devtune/agentpicks` version in its ref's `package.json`. `install-agent: true` installs `agent` at the version this release locks. In another CI system, install the agent, set `DEVTUNE_API_KEY` and the agent's key, then run `npx --yes @devtune/agentpicks@0.15.0 run error-tracking --agent claude-code` with `AGENTPICKS_REQUIRE_UPLOAD=1`; see [Other CI systems](https://docs.devtune.ai/agent-picks/github-action#other-ci-systems). See [Run tests in GitHub Actions](https://docs.devtune.ai/agent-picks/github-action) for every input, the key's scopes and the agent's credentials.

## The bundle

Each completed run writes `<out>/<run id>/`: `manifest.json` (the run's context), `redactions.json` (what redaction removed) and `artifacts/`, already redacted: the agent's transcript and code changes, every request it made through the logging proxy, and the app's manifests before and after. See [Bundles and results](https://docs.devtune.ai/agent-picks/cli-results#the-bundle).

## Licence

Apache-2.0. See [LICENSE](https://github.com/devtunehq/agentpicks/blob/main/LICENSE).
