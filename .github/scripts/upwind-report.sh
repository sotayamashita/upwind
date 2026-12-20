#!/bin/bash
set -euo pipefail

out="$RUNNER_TEMP/upwind-report"
mkdir -p "$out"
cli="$PWD/packages/upwind/src/cli.ts"
failed=0

for revision in base head; do
  workspace=$GITHUB_WORKSPACE
  if [[ "$revision" == base ]]; then workspace="$workspace/.upwind/base"; fi
  dir="$RUNNER_TEMP/$revision"
  (
    cd "$workspace"
    pnpm install --frozen-lockfile
    export OUT="$dir"
    node --input-type=module <<'NODE'
import {packAll, copyFixture} from './packages/upwind/scripts/check-deploy-build.ts';
await packAll(process.env.OUT);
await copyFixture(process.env.OUT, 'v1');
NODE
    cd "$dir/v1"
    npm install --no-audit --no-fund
    node node_modules/upwind/dist/cli.js build
  )
  app="$dir/v1"
  packed="$app/node_modules/upwind/dist/cli.js"
  node "$packed" migrate "$app" --dry-run --json > "$dir/migrate.json" || failed=1
  node "$packed" inspect / "$app" --json > "$dir/inspect.json" || failed=1
  node "$packed" preview "$app" --check --json > "$dir/preview.json" || failed=1
done

snapshot() {
  local dir="$RUNNER_TEMP/$1"
  shift
  node "$cli" report --format json "$@" \
    --input "$dir/migrate.json" --input "$dir/inspect.json" --input "$dir/preview.json"
}

snapshot base --commit "$(git -C .upwind/base rev-parse HEAD)" > "$out/base.json" || failed=1
snapshot head --commit "$(git rev-parse HEAD)" --compare "$out/base.json" > "$out/report.json" || failed=1
node "$cli" report --input "$out/report.json" --format markdown > "$out/report.md" || failed=1
node "$cli" report --input "$out/report.json" --format html > "$out/report.html" || failed=1
printf '## Next.js fixture · next-minimal\n\n' >> "$GITHUB_STEP_SUMMARY"
cat "$out/report.md" >> "$GITHUB_STEP_SUMMARY"
if (( failed )); then exit 1; fi

test -s "$out/report.html"
test -s "$out/report.md"
jq -e --arg base "$(git -C .upwind/base rev-parse HEAD)" --arg head "$(git rev-parse HEAD)" '
  .baseCommit == $base and .commit == $head and
  any(.rows[]; .area == "Delivery" and has("before")) and
  any(.rows[]; .area == "Preview" and has("before"))
' "$out/report.json" > /dev/null
