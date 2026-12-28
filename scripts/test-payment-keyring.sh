#!/usr/bin/env bash
# Run the compiled transfer and recovery stores in disposable Linux desktop services.
set -euo pipefail
cd "$(dirname "$0")/.."
xvfb="${XVFB:-$(command -v Xvfb || true)}"
if [[ ! -x "$xvfb" || ! -x node_modules/electron/dist/electron ]]; then
  echo "Install Electron and Xvfb or set XVFB to its executable" >&2
  exit 1
fi
node_modules/.bin/tsc -p electron/tsconfig.json
timeout 60s bwrap --die-with-parent --unshare-all --clearenv \
  --ro-bind /usr /usr --ro-bind /etc /etc --symlink usr/bin /bin --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
  --proc /proc --dev /dev --tmpfs /tmp --dir /tmp/.X11-unix --tmpfs /run --perms 0700 --dir /run/test --dir /home/test \
  --ro-bind "$xvfb" /test/Xvfb --ro-bind "$PWD/node_modules/electron/dist" /electron \
  --ro-bind "$(realpath node_modules/@ipi/rom)" /test/node_modules/@ipi/rom \
  --ro-bind "$PWD/../ipi-ecosystem-integration/rom/target/release/ipi-rom" /test/ipi-rom --setenv IPI_ROM_BIN /test/ipi-rom \
  --ro-bind "$PWD/node_modules/@noble" /test/node_modules/@noble \
  --ro-bind "$PWD/node_modules/@scure" /test/node_modules/@scure \
  --ro-bind "$PWD/node_modules/cosmjs-types" /test/node_modules/cosmjs-types \
  --ro-bind "$PWD/dist-electron" /test/dist-electron \
  --ro-bind "$PWD/scripts/test-payment-keyring.mjs" /test/scripts/test-payment-keyring.mjs \
  --setenv PATH /usr/bin:/bin --setenv LANG C.UTF-8 --setenv HOME /home/test \
  --setenv DISPLAY :77 --setenv XDG_CURRENT_DESKTOP GNOME --setenv XDG_RUNTIME_DIR /run/test --setenv GIO_USE_VFS local \
  --chdir /tmp dbus-run-session -- /bin/bash -c '
    set -euo pipefail
    /test/Xvfb :77 -nolisten tcp -ac -screen 0 1024x768x24 >/tmp/display.log 2>&1 &
    for _ in {1..50}; do [[ -S /tmp/.X11-unix/X77 ]] && break; sleep .1; done
    [[ -S /tmp/.X11-unix/X77 ]] || { cat /tmp/display.log >&2; exit 1; }
    openssl rand -hex 32 | gnome-keyring-daemon --unlock --components=secrets
    gdbus wait --session --timeout 5 org.freedesktop.secrets
    TEST_CREATED_AT="$(date +%s%3N)"
    export TEST_CREATED_AT
    check_storage() {
      # System D-Bus is intentionally absent. Show Chromium diagnostics on failure.
      local status=0
      {
        TEST_PHASE="$1" /electron/electron --user-data-dir=/tmp/profile --disable-gpu \
          --password-store="$2" /test/scripts/test-payment-keyring.mjs || status=$?
      } 2>/tmp/electron.log
      if [[ "$status" != "${3:-0}" || ! -f "/tmp/$1.ok" ]]; then
        echo "Unexpected exit or missing checkpoint in $1 (status $status)" >&2
        cat /tmp/electron.log >&2
        exit 1
      fi
    }
    check_storage write gnome-libsecret
    check_storage fallback basic
    DBUS_SESSION_BUS_ADDRESS=unix:path=/run/disabled check_storage offline gnome-libsecret
    check_storage restart gnome-libsecret
    for boundary in before-post after-post; do
      # The disposable main process marks its checkpoint, then kills itself with SIGKILL.
      check_storage "interrupt-$boundary" gnome-libsecret 137
      check_storage "recover-$boundary" gnome-libsecret
    done
  '
