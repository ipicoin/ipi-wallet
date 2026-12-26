# Build the shared Wallet lab bundle

Use the Wallet repository root on Linux with Node 24, installed lockfile
dependencies including Electron, dpkg-deb, bubblewrap, Xvfb and unprivileged
user namespaces. Set `XVFB` to an absolute executable path if needed.
Build and verify the matching [Vault V2 candidate](../../ipi-wallet-multicards/vault-v2/README.md)
in the sibling checkout first.

```sh
bash scripts/package-shared.sh
```

The script uses a fresh build tree under `out/`. It verifies the Wasm checksum,
the public deployment template and the release pins inside the extracted
Debian package. The personal and shared desktop probes use a private display
with no external network or host card access. The script installs nothing.

Each successful run prints a new `out/shared-v2-…/` directory. Keep its
installer, Wasm, template, [operating guide](SHARED-WALLET.md), manifest and
checksums together. The guide retains source checkout links and commands.
The deployment example is also present at the top level of the bundle.
Run `sha256sum --check SHA256SUMS` inside that directory after copying it.
Earlier bundles are left in place. To compare repeated builds
with identical inputs and tooling, export the same `SOURCE_DATE_EPOCH` in
Unix seconds before each build. This also fixes the manifest timestamp.

The bundle is unsigned. Checksums only verify file consistency. The example
leaves the Vault code ID unset. A verified deployment is required before
enabling shared operations. Follow the [release procedure](RELEASE.md) for
distribution.
