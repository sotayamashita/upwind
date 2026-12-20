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
  app="$dir/v1"
  packed="$app/node_modules/upwind/dist/cli.js"
  (
    cd "$workspace"
    pnpm install --frozen-lockfile
    export OUT="$dir"
    node --input-type=module <<'NODE'
import {packAll, copyFixture} from './packages/upwind/scripts/check-deploy-build.ts';
await packAll(process.env.OUT);
await copyFixture(process.env.OUT, 'v1');
NODE
    cd "$app"
    npm install --no-audit --no-fund
    node "$packed" build
  )
  status=0
  node "$packed" migrate "$app" --dry-run --json > "$dir/migrate.json" || status=1
  node "$packed" inspect / "$app" --json > "$dir/inspect.json" || status=1
  node "$packed" preview "$app" --check --json > "$dir/preview.json" || status=1
  if [[ "$revision" == head ]]; then failed=$status; fi
done

snapshot() {
  local dir="$RUNNER_TEMP/$1"
  shift
  node "$cli" report --format json "$@" \
    --input "$dir/migrate.json" --input "$dir/inspect.json" --input "$dir/preview.json"
}

base_sha=$(git -C .upwind/base rev-parse HEAD) || failed=1
head_sha=$(git rev-parse HEAD) || failed=1
# A valid baseline can contain the failure this PR fixes.
snapshot base --commit "$base_sha" > "$out/base.json" || jq -e 'any(.rows[]; .state == "failed")' "$out/base.json" >/dev/null
snapshot head --commit "$head_sha" --compare "$out/base.json" > "$out/report.json" || failed=1
node "$cli" report --input "$out/report.json" --format markdown > "$out/report.md" || failed=1
node "$cli" report --input "$out/report.json" --format html > "$out/report.html" || failed=1
printf '## Next.js fixture · next-minimal\n\n' >> "$GITHUB_STEP_SUMMARY"
cat "$out/report.md" >> "$GITHUB_STEP_SUMMARY"
if (( failed )); then exit 1; fi

test -s "$out/report.html"
test -s "$out/report.md"
jq -e --arg base "$base_sha" --arg head "$head_sha" '
  def compared($area; $name; $check):
    any(.rows[]; .area == $area and .name == $name and .check == $check and has("before"));
  .baseCommit == $base and .commit == $head and
  compared("Delivery"; "/"; "anonymous GET") and
  compared("Delivery"; "/"; "browser navigation GET") and
  compared("Preview"; "Build"; "Requests passed") and
  compared("Preview"; "/"; "Deploy check") and
  compared("Preview"; "/hello"; "Deploy check") and
  compared("Preview"; "/blog/first"; "Deploy check") and
  compared("Preview"; "/api/ping"; "Deploy check")
' "$out/report.json" > /dev/null
