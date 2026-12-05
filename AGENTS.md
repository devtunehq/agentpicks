# packages/agentpicks

The open Agent Picks runner, published to npm as `@devtune/agentpicks`. Read `README.md` first; it is also the package's npm page, so keep maintainer detail here.

## Publishing

- Release through the npm release pipeline, never a local publish: merge the version bump, and the `npm release` workflow tags that commit `agentpicks-v<version>` and stages it; a maintainer approves the staged package with npm 2FA. `docs/runbooks/npm-packages.md` § Agent Picks has the steps, including a hand tag when the tag job fails and the mirror sync after approval.
- The pipeline packs with `pnpm pack`, which applies `publishConfig`: it replaces the source entry points in `exports` with `./package.json` only, where npm would ship `./src/*.ts` paths the tarball doesn't contain. It refuses a tarball holding anything but `dist/cli.js`, its legal notice, `docker/Dockerfile`, `docker/images.json`, `schema/setup.v1.json`, `LICENSE`, `package.json` and `README.md`; a new file in `files` needs that list updated in `.depot/workflows/npm-release.yml`.
- `docker/images.json` pins the published sandbox image's digest. Only the release's image step (`.depot/scripts/agentpicks-image.mjs`) writes it, after reading the index and every blob in it back anonymously from `ghcr.io/devtunehq/agentpicks-sandbox`; git ignores it, and a monorepo checkout has none. The image is built from `src/sandbox-image/context.ts`, whose contexts `scripts/write-image-contexts.mjs` writes.

## The GitHub Action

- `action.yml` is the `devtunehq/agentpicks` action: the public mirror holds this directory at its root, so `uses: devtunehq/agentpicks@<ref>` reads this file. It isn't in `files`, so npm never ships it.
- The action runs the CLI version in `package.json` at the ref a workflow uses. Sync the mirror and tag it `v<version>` only after that version is on npm, or the action's `npx` fails.
- The action outputs only `bundle-dir`, with no run link. The CLI prints each uploaded run's DevTune page as `View in DevTune:`, from the upload routes' `web_url` (against a deployment that doesn't send one, it prints the API v2 `Upload status:` address instead), but parsing the CLI's human-readable lines would make them an interface: a run link output needs a machine-readable source first.
- Its `summary` step appends `results --markdown` to the job summary, for people. `--json` is the interface; nothing should parse the Markdown. The step never fails the job.
- `src/cli/action.spec.ts` holds `setup` to the setup `run <setup>` takes, and each other input to a `run` flag of the same name that `run <setup>` and `run --category` both accept, or to the DevTune variable `src/cli/devtune-login.ts` reads. A new `run` flag that suits CI gets an input there too; `--ref` has none, since the checkout chooses the commit.
- `npx` runs outside the checkout, where the CLI finds no setup file by name, so the action resolves a setup path itself and passes any other `setup` as a DevTune setup's name. It refuses a name that is also a file in the checkout's `agentpicks` folder rather than run the DevTune setup in its place.
- Unless `no-upload` is true, the action sets `AGENTPICKS_REQUIRE_UPLOAD`, so a step whose key is missing fails as before, where a signed-out `run` elsewhere keeps its bundles on the machine.

## Building and generated files

- `pnpm --filter @devtune/agentpicks build:cli` writes `dist/cli.js`, the CLI the npm package ships; the rest of the code is imported from source inside the monorepo.
- `src/catalogue/early-stop.generated.ts` holds each category's early-stop patterns, which DevTune derives from its tool signals, and `src/catalogue/category-tools.generated.ts` each category's tool keys and names; `pnpm --filter @kit/agent-picks generate:early-stop` writes both.
- `src/run/trace-rules.generated.ts` is generated from the gitleaks rules in `vendor/gitleaks` (MIT) by `python3 packages/agentpicks/scripts/generate-trace-rules.py`.
