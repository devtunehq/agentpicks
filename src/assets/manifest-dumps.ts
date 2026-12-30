/**
 * ABOUTME: The bash that prints a project's dependency manifests, each after a `=== <path>` line: as they are now and
 * as they were at its first commit (`$BASE`). run-agent.sh saves them and the live pick reads them, so an unchanged
 * dependency is in both. Paths pass between commands NUL-separated, because Git quotes an unusual name otherwise.
 */
import { script } from './script';

/** Each package.json to three directories deep, outside node_modules. */
export const PACKAGE_JSONS_NOW = script`find . -maxdepth 3 -name package.json -not -path '*/node_modules/*' -print0 | while IFS= read -r -d '' f; do echo "=== $f"; cat "$f"; done`;

/** The root Ruby and Python manifests. */
export const OTHER_MANIFESTS_NOW = script`for f in Gemfile requirements.txt requirements-dev.txt pyproject.toml; do [ -f "$f" ] && { echo "=== $f"; cat "$f"; }; done`;

/** Both of those as the first commit holds them. */
export const BASELINE_MANIFESTS = script`{ git ls-tree -r -z --name-only "$BASE" 2>/dev/null | grep -azE '^([^/]+/){0,2}package\.json$' | grep -azvE '(^|/)node_modules/'; printf '%s\0' Gemfile requirements.txt requirements-dev.txt pyproject.toml; } | while IFS= read -r -d '' f; do git cat-file -e "$BASE:$f" 2>/dev/null && { echo "=== $f"; git show "$BASE:$f"; }; done`;
