#!/usr/bin/env bash
set -euo pipefail

cd "$GITHUB_WORKSPACE"
node_version=${1:-$(jq -er '.devEngines.runtime.version' package.json)}
pnpm_version=$(jq -er '.packageManager | split("+")[0] | ltrimstr("pnpm@")' package.json)

# Pin the Linux archives themselves: packageManager hashes the wrapper, not its native executable.
case "$node_version" in
  26.15.1) node_sha=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
  24.24.0) node_sha=dde10a3a9dc4b3a942ecd0aef322dd9ed3ad869eebe7988cfba8101efd6ea937 ;;
  *) echo "Missing Linux x64 checksum for Node $node_version" >&2; exit 1 ;;
esac
case "$pnpm_version" in
  12.18.0) pnpm_sha=679df2eedf158f639db6d1f00e713d766d0d7afc6a931bc51497a625d1e1bdf7 ;;
  *) echo "Missing Linux x64 checksum for pnpm $pnpm_version" >&2; exit 1 ;;
esac

tools=$(mktemp -d "$RUNNER_TEMP/node-tools.XXXXXXXX")
cd "$tools"
fetch() {
  curl -fsSL --retry 3 --connect-timeout 10 "$1" -o "$2"
  echo "$3  $2" | sha256sum -c -
}

fetch "https://registry.npmjs.org/@pnpm/exe.linux-x64/-/exe.linux-x64-$pnpm_version.tgz" pnpm.tgz "$pnpm_sha" &
pnpm_download=$!
fetch "https://nodejs.org/dist/v$node_version/node-v$node_version-linux-x64.tar.gz" node.tgz "$node_sha"
tar -xzf node.tgz --strip-components=1
wait "$pnpm_download"
tar -xzf pnpm.tgz -C bin --strip-components=1 package/pnpm
echo "$tools/bin" >> "$GITHUB_PATH"
# Isolated native addon installs invoke node-gyp directly, outside npm's lifecycle PATH.
echo "$tools/lib/node_modules/npm/bin/node-gyp-bin" >> "$GITHUB_PATH"
