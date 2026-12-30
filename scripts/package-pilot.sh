#!/usr/bin/env bash
# Build a standalone Linux amd64 offline lab. No existing profile is copied.
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."
export LC_ALL=C.UTF-8 IPI_VIRTUAL_CONTRACT=1 npm_config_offline=true
[[ $(uname -m) == x86_64 && $(uname -s) == Linux ]]
npm run build:virtual
work=$(mktemp -d "$PWD/out/.pilot-XXXXXXXX")
trap 'rm -r -- "$work" </dev/null' EXIT
root="$work/ipi-pilot"
mkdir -p "$root"/{virtual,licenses}
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkAssetTree } from "./scripts/production-assets.mjs";
const pkg = JSON.parse(readFileSync("package.json"));
assert.equal(readFileSync("node_modules/electron/dist/version", "utf8").trim(), pkg.devDependencies.electron);
checkAssetTree("node_modules/electron/dist");
checkAssetTree("out/virtual");
JS
cp -a --reflink=auto node_modules/electron/dist "$root/runtime"
for f in index.html styles.css renderer.js preload.cjs main.cjs icon.png ipi-logo.svg ipi-rom ipi-lab-mint libwasmvm.so; do
  install -m 600 "out/virtual/$f" "$root/virtual/$f"
done
chmod 700 "$root/virtual/ipi-lab-mint" "$root/virtual/ipi-rom"
cp LICENSE NOTICE docs/{VIRTUAL-CARDS,PILOT-PL}.md "$root/"
for dep in @noble/curves @noble/hashes @scure/base; do
  cp "node_modules/$dep/LICENSE" "$root/licenses/${dep##*/}-wallet.txt"
  cp "../ipi-nft-studio/node_modules/$dep/LICENSE" "$root/licenses/${dep##*/}-studio.txt"
done
cp ../ipi-nft-studio/LICENSE "$root/licenses/studio.txt"
cp ../ipi-wallet-multicards/LICENSE "$root/licenses/vault.txt"
cp ../ipi-nft/LICENSE "$root/licenses/ipi-nft.txt"
module=$(cd ../ipi-tokenomy/lab/r1_native/chain && GOENV=off GOWORK=off GOPROXY=off GOTOOLCHAIN=go1.26.11 go list -mod=readonly -m -f '{{.Dir}}' github.com/CosmWasm/wasmvm/v2)
cp "$module/LICENSE" "$root/licenses/wasmvm.txt"
cp "$module/NOTICE" "$root/licenses/wasmvm-notice.txt"
cat > "$root/start.sh" <<'LAUNCH'
#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
unset ELECTRON_RUN_AS_NODE NODE_OPTIONS NODE_PATH
sha256sum --quiet --strict --check SHA256SUMS
exec "$PWD/runtime/electron" "$PWD/virtual/main.cjs"
LAUNCH
chmod 700 "$root/start.sh"
(cd "$root"; find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS)
archive="ipi-pilot-linux-amd64.tar.gz"
tar --sort=name --mtime="@${SOURCE_DATE_EPOCH:-0}" --owner=0 --group=0 --numeric-owner -C "$work" -cf - ipi-pilot | gzip -n -3 > "$work/$archive"
mkdir "$work/extracted"
tar -C "$work/extracted" -xzf "$work/$archive"
installed="$work/extracted/ipi-pilot"
(cd "$installed"; sha256sum --quiet --strict --check SHA256SUMS; test -x start.sh)
IPI_PILOT_RUNTIME="$installed/runtime" IPI_PILOT_APP="$installed/virtual" bash scripts/test-virtual.sh --pilot
dest=$(mktemp -d "$PWD/out/pilot-XXXXXXXX")
mv "$work/$archive" "$dest/"
(cd "$dest"; sha256sum "$archive" > SHA256SUMS; sha256sum --check SHA256SUMS)
printf 'Verified offline pilot archive: %s/%s\n' "$dest" "$archive"
