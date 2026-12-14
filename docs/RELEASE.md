# Release procedure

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
