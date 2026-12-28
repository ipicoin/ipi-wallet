#!/usr/bin/env bash
# Launch the exact Debian payload without a host profile, PC/SC, display or network.
set -euo pipefail
cd "$(dirname "$0")/.."
version="$(node -p "require('./package.json').version")"
arch="$(dpkg --print-architecture)"
deb="out/ipi-wallet_${version}_${arch}.deb"
xvfb="${XVFB:-$(command -v Xvfb || true)}"
if [[ ! -x "$xvfb" || ! -f "$deb" ]]; then
  echo "Build the .deb and install Xvfb or set XVFB to its executable" >&2
  exit 1
fi
work="$(mktemp -d)"
trap 'rm -rf -- "$work"' EXIT
node --input-type=module - "$deb" <<'JS'
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
const file = process.argv[2];
const manifest = JSON.parse(readFileSync("out/release-manifest.json"));
const record = manifest.artifacts.find(item => item.name === basename(file));
assert.equal(createHash("sha256").update(readFileSync(file)).digest("hex"), record.sha256);
JS
dpkg-deb --extract "$deb" "$work"
node --input-type=module - "$work/opt/ipi-wallet/resources/ipi-rom" <<'JS'
import { verifyRom } from "@ipi/rom/stage.mjs";
verifyRom(process.argv[2],
  "checkout-terms", "contact-books", "contact-slots", "evm-fees", "evm-payments", "incoming-payments",
  "native-payments", "payment-history", "payment-progress", "payment-receipts", "payment-recovery",
  "payment-retention", "utxo-payments", "wallet-amounts", "wallet-asset-access", "wallet-operations",
  "wallet-portfolios", "wallet-profiles", "wallet-reviews", "wallet-sessions", "vault-budgets",
  "vault-controllers", "vault-inventory", "vault-links", "vault-plans", "vault-rosters", "vault-submissions",
  "station-relays");
JS
for mode in personal shared; do
  timeout 45s bwrap --die-with-parent --unshare-all --clearenv \
    --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --proc /proc --dev /dev --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /home/test \
    --ro-bind "$work/opt" /opt --ro-bind "$xvfb" /test/Xvfb \
    --ro-bind "$PWD/node_modules/playwright-core" /test/node_modules/playwright-core \
    --ro-bind "$PWD/scripts/test-package.mjs" /test/probe.mjs \
    --ro-bind "$(node -p 'process.execPath')" /test/node \
    --setenv PATH /usr/bin:/bin --setenv HOME /home/test --setenv DISPLAY :77 --setenv LANG C.UTF-8 --setenv WALLET_PROBE "$mode" \
    --chdir /tmp /bin/bash -c '
      set -eu
      /test/Xvfb :77 -nolisten tcp -ac -screen 0 1600x1000x24 &
      for _ in {1..50}; do [[ -S /tmp/.X11-unix/X77 ]] && break; sleep .1; done
      if [[ "$WALLET_PROBE" == shared ]]; then
        export IPI_WALLET_SHARED_DEPLOYMENT=/tmp/offline.json
      fi
      /opt/ipi-wallet/ipi-wallet --disable-gpu --remote-debugging-port=9226 --user-data-dir=/tmp/user >/tmp/desktop.log 2>&1 &
      /test/node /test/probe.mjs || { tail -35 /tmp/desktop.log; exit 1; }
    '
done
