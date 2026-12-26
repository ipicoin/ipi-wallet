# Check Vault V2 readiness on R1 Finance

Use this check before configuring the [shared Wallet](SHARED-WALLET.md).
The operator must already have a trusted R1 Finance REST tunnel at
`http://127.0.0.1:11317`. The script makes bounded GET requests only. It
does not start a tunnel, read cards, request passwords, upload Wasm,
instantiate a vault, send transactions or write a deployment profile.

## Run

From the Wallet checkout with Node.js 24 and dependencies installed,
build the current desktop modules. The build updates `dist-electron`.
The preflight itself only reads local release metadata and REST responses.

```sh
npm run build:electron
node scripts/verify-pilot.mjs
```

Leave `IPI_REST_ENDPOINT` unset or set it to the exact loopback origin
above. Disable Node's environment proxy option. If
`IPI_WALLET_NFT_DEPLOYMENT` or `IPI_WALLET_SHARED_DEPLOYMENT` is set,
the value must be an absolute path to the intended profile. Both profiles
must agree with the recorded Finance identities and the tunnel. A profile
for a different origin blocks this preflight before any request.

## Read the report

Standard output contains one JSON report. Exit code 0 means `ok` is true.
Review `evidence` and the proposed `candidate` with the deployment operator.
The candidate alone has the shape required by
[the shared profile](../protocol/shared-deployment.example.json). The script
never saves or activates it. If you already provided a shared profile, the
report preserves its verified vault address and any digital-only setting.
Without a shared profile the candidate includes IPI Objects and has
`vault: null`.

Exit code 1 means `ok` is false. Read `blockers` for the first failed check
and `evidence` for the checks completed so far. The candidate is null.
There is no automatic fallback to another code ID. In particular, code 1
belongs to IPI Objects and code 2 to IPI Digital. A missing upload or
multiple matches require the deployment operator to resolve the issue.
A configured code ID cannot override an ambiguous scan.

The script checks all of the following.

- The node reports `ipi-r1-finance-37905100-1`, has finished syncing and
  returns a latest block on that chain with a valid positive height.
- Both recorded collections are immutable and their code IDs, stored
  checksums and downloaded Wasm bytes match the [Wallet pins](../electron/shared-release.ts).
  IPI Digital must report name `IPI Digital` and symbol `IPID`. IPI Objects
  must report `crates.io:ipi-nft` version `0.2.0` and `ipi-nft-chip-v2`.
- The paginated code catalog contains exactly one matching Vault V2 digest.
  The scan follows at most 32 pages of 100 records, each up to 256 KiB,
  and rejects repeated cursors, unordered IDs and incomplete pagination.
  Vault bytecode and its stored checksum must agree with the release.
  Both the catalog entry and code detail must grant public instantiation
  (`Everybody` or `ACCESS_TYPE_EVERYBODY`) without an address list.
- A configured shared deployment must match the upload. A specified vault
  must have immutable code, version 2, the expected chain, currency and
  collection settings, and at least one member.

The REST operator is trusted for state. The report does not verify consensus
proofs, membership of a particular card or the availability of funds. A later
change to the chain or the profile can invalidate the result. Review again
before deployment. The local virtual-card groups use a separate synthetic
chain and have no authority over a Finance account.

## Test without a tunnel

After building the desktop modules, run the fixture checks. They intercept
all HTTP requests in memory, use temporary profile files, and read the
sibling IPI NFT, IPI Digital and Card Vault V2 Wasm artifacts.

```sh
node --test scripts/test-pilot.mjs
```
