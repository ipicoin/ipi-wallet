# Changelog

## Unreleased

- Add up to 200 encrypted recipients under **Contacts → On card** for cards
  with the separate Contacts applet. Keep the existing unencrypted local
  book separate. Add a simulator test covering a full book and reopening it.

- Integrate window controls, card status and the Wallet icon into the title bar.
  Add light and dark violet themes, matching scrollbars and token menus.
- Show the selected IPI, ETH or BTC logo beside the balance on Overview.
- Switch card accounts and copy addresses from Overview. Hide previous addresses
  during card changes and discard late balance replies. Lock IPI when minimized.

- Select Bitcoin, 18 EVM networks, 44 Cosmos SDK mainnets, XRP, TRX,
  LTC, DOGE and DASH from **Card**. Copy a local address, show a QR code,
  review a payment and check the signing status. See [profile sharing
  and limits](README.md#networks--tokens) and [offline card checks](docs/NATIVE-CARD-TEST.md).
- Support public Cosmos memos and separate opt-in for native bank transfers.
- Check 190 preset ERC-20 deployments across 31 networks and custom tokens
  across 35 EVM networks. Enable previews for 126 presets.
- Add 63 external address readers with recent checks kept in the current
  view only. Solana stays read-only and supports SPL and Token-2022 by mint.
- License IPI Wallet under GNU AGPL version 3 only and add a new README icon.

- Add optional 30-day encrypted recovery for pending IPI transfers and Checkout
  purchases, including read-only status checks after restart.
- Compare public hash lookup results with the original personal transfer.
  Keep unresolved payments accessible across 20-row pages.
- Exercise Wallet-signed transfers and terminal purchases against an isolated
  IPI chain, REST handlers and transaction index in the integration suite.

- Fix loading the packaged renderer from the ASAR with a restricted Wallet
  origin. Add an isolated startup test for the extracted Debian application.
- Check an outgoing IPI signature against the native Tokenomy Go verifier
  through the independent integration test runner.
- Add incoming IPI payments, per-account contacts and QR amount requests.
- Verify Checkout V2 terminal messages, ownership, replay status and settlement.
- Add ETH and BTC fee previews and explicit opt-in mainnet signing with one
  card profile for Bitcoin and another for Ethereum.
- Update Electron to 44.12.2, refresh the build toolchain and resolve the
  pinned Electron binary during clean Linux packaging.
- Show personal IPI transfer receipts for the current card session. Recheck
  unresolved transfers by hash without signing again, and keep receipts
  available if refreshing the balance fails.
- Display every significant IPI decimal, the transfer fee and the total debit.
  Refresh the review after edits and warn about matching unconfirmed transfers.
- Resume interrupted initialization by verifying each completed profile's
  Card Password. Require explicit confirmation of the original Recovery
  Password before creating the remaining profiles.
- Validate the exact reviewed relay slots and both plain and Base64 public
  receipts. Reject ambiguous contract responses and invalid code IDs.
- Separated personal card accounts from shared Vault, Cards, Send from vault
  and Receive on vault views; shared details require an unlocked IPI session.
- Added five verified immutable Payment Relays, cryptographic route shuffling,
  exact pre-sign review, atomic vault payments and public event verification.
- Added explicit Logout and moved the `Card · 3/3 keys` state into the sidebar.
- Fixed address copying by routing it through Electron's native clipboard and
  showing visible success or failure feedback.
- Kept immutable vault reviews available while unlocking a card, extended their
  lifetime to five minutes and refreshed stale reviews before execution.
- Replaced the raw account-query HTTP 404 with an actionable funding message
  for newly initialized card addresses and clarified the vault creation fee.
- Enabled the independently verified `ipi-testnet-1` Card Vault deployment at
  code ID `2` by default while retaining an explicit environment override.
- Integrated one shared Card Vault address with fully equal, unnumbered one-of-N
  cards and vault-sponsored CosmWasm execution fees.
- Added a process-local, view-only wallet session that survives card removal.
- Required the same physical IPI Card to be present for every signing operation.
- Added automatic session switching when another initialized card is detected.
- Confined scrolling to the active content section while keeping the application chrome fixed.
- Added resumable whole-card initialization for all three isolated card profiles.
- Updated Electron to 44.0.0 and removed vulnerable packaging dependencies.
- Added strict production-profile selection, trusted-origin IPC and bounded HTTPS responses.
- Bound execution to an expiring immutable review and locally verified transaction hash.
- Added zeroable one-use unlock sessions, tests, CodeQL, Dependabot and fused Debian packaging.
- Added reviewed cancellation of pending invitations and removal of active Card Vault members.
- Hardened renderer fallback, single-instance execution, endpoint validation and bounded transaction inputs.
- Fixed Linux package startup by disabling an unsupported browser-specific V8 snapshot fuse.
- Added repository secret/artifact validation and consistent package metadata sourced from `package.json`.
