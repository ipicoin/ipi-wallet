# Wallet rules

## Build inputs

From the Wallet root in a complete workspace, run
`npm --prefix ../ipi-ecosystem-integration run build:rom` before installing
dependencies. Rebuild after changing any product's Rust rules. A standalone
builder can instead extract the approved kit into the parent directory
as described in the [release procedure](../docs/RELEASE.md). The lockfile
selects the Node client in `../ipi-ecosystem-integration/rom/node` and the
compiled rom-ui 0.2.2 package in `../ROM/studio/vendor`. Install again with
`npm ci` after replacing the client or UI package.

## Decision boundaries

Wallet Resources in this directory are session-only. The main process sends
observations through a private pipe, checks the result and performs the next
operation. A missing host stops the operation.

| Decision | Source |
| --- | --- |
| Plan profile verification and writes, restrict session actions and expire reviews | [profiles](profiles.rs), [reviews](reviews.rs) |
| Match recipients, select free slots and group incoming payments | [contacts](contacts.rs), [incoming](incoming.rs) |
| Choose accounts, validate portfolio imports and gate custom token access | [portfolio](portfolio.rs) |
| Calculate amounts, fees, reserves and coin selection | [amounts](amounts.rs), [EVM](evm.rs), [UTXO](utxo.rs), [XRP, Cosmos and TRON](native.rs) |
| Check a purchase, replay indicators, receipt cardinality and settlement time | [Checkout](checkout.rs) |
| Advance payment state, expire old receipts and plan recovery after restart | [payments](payments.rs), [recovery](recovery.rs) |
| Verify the local history prefix, ownership and export or restore eligibility | [virtual lab](lab.rs) |

The shared host also includes Multicards rules for controller access and
inventory, NFT deployment checks, and Pokédex relay checks. For example,
the [inventory reader](../electron/nft-inventory.ts) verifies the code and
contract before querying a card address. The main process discards stale
pages if the card changes.

The renderer uses rom-ui and typed preload methods. It keeps presentation,
form interaction and checks on data received from the main process. The
desktop adapter owns the current card handle, keyring, network transport,
wire formats, signature checks and cancellation of stale responses. Credentials,
raw signed records and private keys stay outside the decision calls. The lab
uses a separate preload and an isolated copy of the same host. Its custody
history is local to the selected profile.

## Shared wallet recovery

[SharedStore](../electron/shared-store.ts) uses the Multicards `vault-links`
resource in `shared-wallets/links.sqlite`. It imports a valid legacy link
only when the deployment and card have no row yet. The local link helps
find a wallet. Membership still comes from the verified contract.

After an interruption, check the original hash before reviewing another
operation. If acknowledgement already wrote the archive, Wallet accepts an
identical file on retry. A conflicting file keeps the operation pending.
Keep the whole directory private and back it up with Wallet closed.
Personal [encrypted payment recovery](../docs/ARCHITECTURE.md#encrypted-pending-operations)
uses a separate store. Run
`npx --no-install vitest run electron/shared-store-rom.test.ts`
from Wallet to exercise legacy import and interrupted acknowledgement.
