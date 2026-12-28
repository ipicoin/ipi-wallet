#!/usr/bin/env bash
# Assemble an unsigned lab bundle in a fresh directory, without changing the
# developer's dist trees, previous packages, personal profiles or installed apps.
set -euo pipefail
cd "$(dirname "$0")/.."
export LC_ALL=C.UTF-8
if [[ ! -x node_modules/electron/dist/electron || $(cat node_modules/electron/path.txt) != electron ]]; then
  echo "Install the locked Wallet dependencies and Electron binary before packaging." >&2
  exit 1
fi
vault=../ipi-wallet-multicards/vault-v2
mkdir -p out
work=$(mktemp -d "$PWD/out/.shared-build-XXXXXXXX")
trap 'rm -r -- "$work" </dev/null' EXIT

# Copy only build inputs, including the public example, never .env or local
# deployment profiles. Use a fresh output tree to exclude stale JS and .deb files.
mkdir "$work"/{bundle,docs,home}
cp -a --reflink=auto package.json package-lock.json tsconfig.json vite.config.ts \
  index.html icon.png LICENSE NOTICE electron src public scripts "$work/"
cp docs/LINUX-SMARTCARD-BROWSERS.md "$work/docs/"
cp docs/SHARED-WALLET.md docs/PILOT-PREFLIGHT.md protocol/shared-deployment.example.json \
  "$vault/artifacts/ipi_vault_v2.wasm" "$work/bundle/"
# Fail before compiling if the sibling has stale or unexpected bytecode.
hash=$(sha256sum "$work/bundle/ipi_vault_v2.wasm" | cut -d' ' -f1)
if [[ $(cat "$vault/candidate.sha256") != "$hash  artifacts/ipi_vault_v2.wasm" ]]; then
  echo "Vault Wasm differs from vault-v2/candidate.sha256. Rebuild and verify Vault V2." >&2
  exit 1
fi
cp -a --reflink=auto node_modules "$work/"
# Resolve the local client from this checkout when packaging in a temporary directory.
mv "$work/node_modules/@ipi/rom" "$work/installed-rom"
ln -s "$(realpath ../ipi-ecosystem-integration/rom/node)" "$work/node_modules/@ipi/rom"
(
  cd "$work"
  export HOME="$work/home" npm_config_offline=true
  unset ELECTRON_OVERRIDE_DIST_PATH
  npm run package:linux
  cp out/*.deb bundle/
  dpkg-deb --extract bundle/*.deb payload
  node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { extractFile } from "@electron/asar";
import { sharedRelease } from "./dist-electron/shared-release.js";
import { IPI_CHAIN_ID } from "./dist-electron/ipi-network.js";

const profile = JSON.parse(readFileSync("bundle/shared-deployment.example.json", "utf8"));
assert.equal(profile.chainId, IPI_CHAIN_ID);
assert.equal(profile.vault, null);
assert.equal(profile.vaultCodeId, "<verified V2 code ID after upload>");
assert.deepEqual(sharedRelease, {
  vault: profile.vaultWasmSha256, digital: profile.wasmSha256, physical: profile.physical.wasmSha256,
});
const archive = "payload/opt/ipi-wallet/resources/app.asar";
for (const path of ["dist-electron/shared-release.js", "dist-electron/ipi-network.js"]) {
  assert.deepEqual(extractFile(archive, path), readFileSync(path), "Unexpected packaged file " + path);
}
const manifest = JSON.parse(readFileSync("out/release-manifest.json", "utf8"));
const artifacts = readdirSync("bundle").sort().map(name => {
  const data = readFileSync("bundle/" + name);
  return { name, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
});
assert.deepEqual(artifacts.filter(x => x.name.endsWith(".deb")), manifest.artifacts);
const wasm = artifacts.find(x => x.name === "ipi_vault_v2.wasm");
assert.equal(wasm.sha256, sharedRelease.vault);
if (process.env.SOURCE_DATE_EPOCH) {
  manifest.generatedAt = new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString();
}
writeFileSync("bundle/release-manifest.json", JSON.stringify({
  ...manifest, artifacts, unsignedLabBuild: true, chainId: IPI_CHAIN_ID, vaultCodeId: null,
}, null, 2) + "\n");
JS
  npm run test:package
  cd bundle
  sha256sum ipi-wallet_*.deb ipi_vault_v2.wasm SHARED-WALLET.md PILOT-PREFLIGHT.md shared-deployment.example.json release-manifest.json > SHA256SUMS
  sha256sum --check SHA256SUMS
)
target=$(mktemp -d "$PWD/out/shared-v2-XXXXXXXX")
mv -T "$work/bundle" "$target"
echo "Unsigned shared Wallet lab bundle verified at $target"
