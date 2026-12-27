#!/usr/bin/env bash
set -euo pipefail

export UPWIND_NATIVE_NEXT="${1:?}" NEXT_COMMIT="${2:?}"
root="$RUNNER_TEMP/upwind-native-fixtures/$UPWIND_NATIVE_NEXT"
source_dir="$root/next"
mkdir -p "$root/pages" "$root/app"
git init --quiet "$source_dir"
git -C "$source_dir" remote add origin https://github.com/vercel/next.js.git
git -C "$source_dir" sparse-checkout init --no-cone
git -C "$source_dir" sparse-checkout set --no-cone '/test/e2e/prerender-native-module/' '/test/e2e/app-dir/turbopack-reports/'
git -C "$source_dir" fetch --no-tags --depth=1 --filter=blob:none origin "$NEXT_COMMIT"
git -C "$source_dir" checkout --detach FETCH_HEAD
test "$(git -C "$source_dir" rev-parse HEAD)" = "$NEXT_COMMIT"

pages="$source_dir/test/e2e/prerender-native-module"
app="$source_dir/test/e2e/app-dir/turbopack-reports"
RUNNER_TEMP="$root/app" node tools/native-addon-next-ci.mts "$app" &
app_pid=$!
failed=0
if ! RUNNER_TEMP="$root/pages" node tools/native-addon-next-ci.mts "$pages"; then
  # A successful diagnostic must not hide the original error or skip the App Router check.
  failed=1
  mkdir "$root/diagnostic"
  RUNNER_TEMP="$root/diagnostic" node tools/native-addon-next-ci.mts "$pages" --server-minification=off || failed=1
fi
wait "$app_pid" || failed=1
exit "$failed"
