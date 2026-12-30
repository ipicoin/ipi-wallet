#!/usr/bin/env bash
# Real Electron, private display, private filesystem, no host network or PC/SC.
set -euo pipefail
cd "$(dirname "$0")/.."
xvfb="${XVFB:-$(command -v Xvfb || true)}"
if [[ ! -x "$xvfb" ]]; then
  echo "Install Xvfb or set XVFB to its executable" >&2
  exit 1
fi
probe="test-virtual.mjs"
if [[ ${1:-} == --pilot ]]; then probe="test-pilot-ui.mjs"; fi
mkdir -p out/virtual-screens
runtime="${IPI_PILOT_RUNTIME:-$PWD/node_modules/electron/dist}"
lab="${IPI_PILOT_APP:-$PWD/out/virtual}"
timeout 120s bwrap --die-with-parent --unshare-all --clearenv \
  --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --dir /home/test \
  --ro-bind "$xvfb" /test/Xvfb --ro-bind "$runtime" /test/electron \
  --ro-bind "$PWD/node_modules/playwright-core" /test/node_modules/playwright-core \
  --ro-bind "$lab" /test/virtual --bind "$PWD/out/virtual-screens" /screens \
  --ro-bind "$PWD/scripts/$probe" /test/probe.mjs \
  --ro-bind "$(node -p 'process.execPath')" /test/node \
  --setenv PATH /usr/bin:/bin --setenv HOME /home/test --setenv DISPLAY :77 --setenv LANG C.UTF-8 \
  --setenv EXPECT_REHEARSAL "${IPI_VIRTUAL_CONTRACT:-0}" \
  --chdir /tmp /bin/bash -c '
    set -eu
    /test/Xvfb :77 -nolisten tcp -ac -screen 0 1600x1000x24 &
    for _ in {1..50}; do [[ -S /tmp/.X11-unix/X77 ]] && break; sleep .1; done
    /test/node /test/probe.mjs
  '
