# Release procedure

Before installing dependencies, prepare the [ROM inputs](../rom/README.md#build-inputs).
On a clean standalone builder, verify the approved kit's SHA-256 and
extract it with `tar --keep-old-files -xzf /path/to/kit.tar.gz -C ..`
from the Wallet root. The CI and package workflows accept
`IPI_ROM_KIT_URL` and `IPI_ROM_KIT_SHA256` as repository variables.
Use a credential-free HTTPS URL and an archive cleared for the job's
audience. Without a download, the builder needs the sibling files in place.
Verify that `resources/ipi-rom` in the extracted package matches the
approved executable. The virtual lab is a separate build.

1. Run `npm ci`, `npm run validate:repo`, `npm run check`, `npm test`, `npm audit --audit-level=high` and `npm run package:linux` on a clean Linux builder.
2. Save `npm run sbom` output next to `out/release-manifest.json`.
3. Verify Electron fuses and inspect the `.deb` contents before installation testing.
4. Sign the manifest and package with organization-controlled offline or CI keys.
5. Publish the package, manifest, SBOM, signature and release notes together.

Signing keys and certificate identities are intentionally not stored here. The
release job must fail closed when the organization has not configured them.

## Offline package acceptance on Debian

After building, run `npm run test:payments-ui` for the synthetic Chromium
payment flows. Run `npm run test:package` with bubblewrap, Xvfb, dpkg-deb and
unprivileged user namespaces available. Set `XVFB` to an Xvfb binary path
if needed. The test verifies the manifest hash, extracts the Debian payload
and launches the packaged application on a disposable X display in a private
network namespace. It checks the wallet origin, preload IPC, mainnet gate
and no-card navigation. It installs nothing and cannot access host PC/SC.
This checksum test does not authenticate the publisher.

## Offline recovery acceptance on Linux

Run `npm run test:payment-keyring` with Electron installed, Xvfb, bubblewrap,
D-Bus, gdbus, openssl and GNOME Keyring available. The test starts disposable
desktop services and denies external network and host PC/SC access. It checks
keyring persistence, fallback refusal and account isolation. Two disposable
Electron processes terminate abruptly, one just before the simulated POST and
one during it. A fresh process in each case makes only GET requests. The
initial 404 preserves the pending state. A synthetic receipt exercises cleanup
in both cases. This does not imply a transaction interrupted before POST
reached the chain.
