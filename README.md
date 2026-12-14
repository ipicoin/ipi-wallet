<p align="center">
  <img src="icon.png" alt="IPI Wallet icon" width="160">
</p>

# IPI Wallet

Desktop wallet prototype for Linux, built with Electron, TypeScript and Vite.
Private keys are generated and retained by isolated Java Card applets; the
application only reads public keys and requests authorized signatures.

## Current scope

- IPI Testnet account, balance, receive and card-signed Send;
- an in-memory, view-only wallet session after the identified card is removed;
- optional immutable CosmWasm IPI Card Vault with one-of-N shared access,
  delegated card invitations, card revocation and card-signed contract transfers;
- separate personal card and shared-vault flows: Overview, Send from card and
  Receive on card always use the true physical-card address, while Vault,
  Send from vault and Receive on vault require an unlocked IPI session;
- five immutable, vault-bound Payment Relay contracts used in a fresh random
  order for each atomic vault payment, with the complete route still public;
- a dedicated Cards view containing equal active members and Add another equal
  card, without card numbering or privileged roles;
- on-demand incoming IPI bank payments and a local address book per card account,
- IPI amount requests, QR image import and terminal-signed Checkout V2,
- Bitcoin and Ethereum mainnet receive, fee previews and opt-in transfers,
- on-demand balances on 35 EVM networks, including listed and custom ERC-20s,
- card addresses, QR codes, previews and opt-in payments for XRP, TRX, LTC and DOGE,
- 38 external address readers, including SOL with SPL and Token-2022 balances,
- opt-in transfers for five EVM networks and eligible listed tokens,
- isolated password/KDF domains for every card profile;
- one-pass, resumable initialization of all factory profiles with one shared
  Card Password and one shared Recovery Password; both become three
  profile-domain-separated credentials;
- local signature verification and low-S normalization before IPI broadcast;
- sandboxed renderer, isolated preload API and PC/SC bridge over stdin;
- dark/light UI and QR receive codes.

This is an unaudited laboratory build. Mainnet signing is off by default.
Read [SECURITY.md](SECURITY.md) before connecting a card.

## Requirements

- Linux with PC/SC (`pcscd`) and a compatible reader;
- Node.js 24 and npm;
- Python 3.11+ with `pyscard`;
- an IPI Card carrying compatible applets from the private `ipi-pokedex`
  repository.

After Pokédex provisions the three applets, open **IPI Card** and choose
**Initialize card**. Wallet generates one independent private key inside each
factory applet. Individual currency initialization is disabled.

If interrupted, return to **IPI Card** and resume with the current Card Password
and the original Recovery Password. Wallet checks the Card Password on every
completed profile before initializing the remaining ones. A wrong entry costs
one attempt on the failing profile. Review the counters in **Security**.

**Use the original Recovery Password.** Wallet v3 cannot verify it on a completed
profile without resetting access. Resuming leaves existing passwords intact and
uses the value you confirm for the remaining profiles. A different value would
leave the card with different recovery passwords. If unsure, stop before resuming.

At every application start the wallet has no account selected. Inserting or
tapping an initialized card opens an in-memory session containing only public
addresses and profile metadata. The card can then be removed while balances and
receive addresses remain visible. Every signing operation still requires the
same physical card to be present and unlocked; another initialized card switches
the active session. Closing the application discards the session.
The sidebar Logout control explicitly clears unlocks and closes the process.

## Checking a card transfer

Open **Send from card** on IPI Testnet. The review shows the full amount down
to one aipi, the fee and the total debit. Editing either input requires a fresh
review. You need to unlock the card in **Security** to sign.

**Recent transfers** appears here and on **Overview** with IPI selected.
It shows 20 payments per page. Older unresolved transfers remain available
for status checks and duplicate warnings. Locking or removing the card
keeps the active view readable.

**Look up a transaction by hash** checks a 64-digit hexadecimal IPI hash
without signing. The first result comes from the network. The second says
whether Wallet has a locally signed transfer with that hash and whether the
indexed sender, recipient, amount and fee agree. A public lookup cannot
establish who submitted a transaction or verify a Checkout purchase.

- **Unconfirmed** means the outcome is unknown. Use **Check status** before
  considering another payment. This looks up the original hash without signing
  or broadcasting again. A new review warns about a matching unresolved payment.
- **Confirmed** means the configured node reported success in the shown block.
- **Failed on-chain** shows the block and the execution error code.
- **Rejected** shows a rejection code from the initial submission.

A balance refresh can fail independently of confirmation. The overview labels
the last known balance when the endpoint becomes unavailable. Vault payments
and incoming transfers are outside this session list.

## Recovering payment status after restart

**Payment recovery** starts off for each IPI account. Open it under
**Recent transfers** or **QR & Checkout** and select **Enable encrypted
recovery** with the card connected. This includes unresolved attempts
already in memory. Wallet uses the Linux desktop keyring and keeps each
saved copy until resolution or 30 days from the original attempt. Closing
Wallet leaves the encrypted file in place. Cleanup resumes on startup.

After restarting, connect the same initialized card. Use **Check status**
or **Check settlement** while locked. Wallet never resends an attempt.
An interruption before submission and a node still indexing a payment
can both leave its outcome unknown. Avoid paying again until verified.

**Turn off and delete…** removes this account's saved copies after
confirmation. Current receipts remain in memory until a card switch or
exit. If the file cannot be read, check the desktop keyring and restart
before considering deletion. See [local storage and limits](docs/PRIVACY.md).

## Incoming IPI and saved addresses

Expand **Incoming payments** on Overview with IPI selected or on Send from
card. Wallet checks the REST network and searches indexed bank transfer events
for the active IPI destination, ten transactions per page. Open a row for the
sender, block and transaction ID. An unavailable or incomplete index can omit
payments. This list covers successful bank transfers with an identified sender.
It excludes self-transfers, failed transactions and other denominations.

Use **Contacts** to add, edit, find or remove up to 200 named recipients for
the current IPI address. The address book is local and unencrypted. Selecting
**Send** fills the form on the matching network. Check the entire address
before signing, including after an edit or a QR import.

## Paying by QR

On **Receive on card**, select IPI and enter an optional payment amount.
**Update QR** generates a request. Clearing the amount restores the plain
address code. Under **QR & Checkout**, select QR images or paste scanner
text. An unsigned IPI request only fills the transfer form.

A Checkout V2 request needs an authorized terminal, products owned by the
merchant, a matching buyer and a compatible IPI Testnet REST service.
Review the merchant and terminal identifiers, items, fee and total. The IPI
profile signs only after explicit approval with the Card Password. Keep the
transaction ID. **Check settlement** reads both indexed events and the module
record without submitting again. See [payment formats](docs/PAYMENTS.md)
for supported inputs, trust boundaries and limitations.

## Networks & tokens

Browse the catalogue before opening a card. Search by name, ticker, chain ID
or full token contract. **Open IPI Card** takes you to the existing profile
setup. If the Ethereum profile is ready, you already have the EVM address.
Selecting a network needs no new key, applet or recovery phrase.

| Selection | What you can do |
| --- | --- |
| [35 EVM networks](docs/EVM-NETWORKS.md) | Check the balance of the same card address on each network. Each chain has its own ledger. |
| [190 ERC-20 entries on 31 networks](docs/TOKENS.md) | Select the network and contract. The list includes multiple deployments of the same asset. Use **Other ERC-20 contract** to inspect another compatible token. |
| [XRP](docs/XRP.md), [TRX](docs/TRON.md), [LTC and DOGE](docs/LTC-DOGE.md) | Choose **My card** to see a local address, copy it, show its QR code or preview a payment. XRP, TRX and LTC use the Ethereum key. DOGE uses the Bitcoin key. |
| [38 external address readers](docs/WATCH-NETWORKS.md) | Check an existing public address. Four of these networks also have a separate **My card** mode. External addresses never grant spending access. |
| [Solana](docs/SOLANA.md) | Check SOL or choose **Check SPL tokens** for balances by mint, including Token-2022. The current card profiles cannot sign Solana transactions. |

Use **Preview** to list the nine networks in this catalogue with transfer
previews. Bitcoin is separate under **Send from card**. The four additional
card addresses reuse existing keys. Activity can be linked across networks,
and losing access to a key affects all accounts using it. Displaying an
address does not create an account on chain. The QR encodes only the address.

With a card session open, click **Check balance** to query just that selection.
**Recent checks** shows up to 20 results while this view stays open. Selecting
one refills the form. Click again to refresh. Never paste recovery words or
private keys. Providers can link public addresses to your device and to each
other. See [network privacy](docs/PRIVACY.md).

**Avoid deposits on balance-only networks.** The ability to view an address
does not guarantee Wallet can spend its funds. There is no bridge, swap or
automatic conversion between networks. Check the full contract and chain ID
independently, even when the ticker matches.

## Mainnet transfers

Choose **ETH** or **BTC** in **Send from card**, or select an eligible
asset in **Networks & tokens** and open the transfer preview. This requires
a connected, initialized, recovery-enabled profile.

- Bitcoin supports one confirmed native SegWit input and one P2WPKH recipient.
- Litecoin and Dogecoin each require a single confirmed input. Use a
  lowercase `ltc1q` recipient for LTC or a `D` address for DOGE.
- XRP and TRX payments require existing accounts. Verify the XRP destination
  tag with the recipient. Zero and an omitted tag have different meanings.
  TRX transfers have no memo support and bandwidth charges can change.
- Ethereum, Polygon PoS, Avalanche C-Chain, Gnosis and BNB Smart Chain
  support native transfers to ordinary accounts. The [83 eligible token
  deployments](docs/TOKENS.md) also require successful simulation and enough
  native currency for gas. A custom token is always view-only.
- Launch-time `IPI_WALLET_MAINNET_SEND=1` permits BTC and native ETH on
  Ethereum. Other supported EVM transfers, including Ethereum tokens, also
  require `IPI_WALLET_MULTICHAIN_SEND=1`.
- XRP, TRX, LTC and DOGE require `IPI_WALLET_MAINNET_SEND=1` and
  `IPI_WALLET_NATIVE_SEND=1`. LTC and DOGE also need a BlockCypher API token
  in `IPI_WALLET_BLOCKCYPHER_TOKEN` to send. All switches default to off.
  Every signature still requires a review and explicit password approval.

Keep signing disabled during local tests. A submitted transaction still
needs an independent confirmation check. Read [transfer limits](docs/PAYMENTS.md)
and [security status](SECURITY.md) before considering mainnet use. This
laboratory build is unsuitable for material value.

## Development setup

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npm ci
npm run dev
```

After `npm run build`, run `npm run test:payments-ui` with a local Chromium
installation. Set `CHROMIUM` to override `/usr/bin/chromium`. The test uses
synthetic profiles, blocks external requests and writes screenshots under
`out/preview`. It never uses the PC/SC bridge.

`IPI_WALLET_PYTHON` can point Electron at a specific Python interpreter. RPC
overrides are available through `IPI_ETHEREUM_MAINNET_RPC` and
`IPI_BITCOIN_MAINNET_API`.

The shared-card contract, tracked Wasm artifact and node-operator handoff live
in the separate sibling repository `ipi-wallet-multicards`. Its verified IPI
Testnet deployment uses code ID `2`, which is the built-in default. It can be
explicitly overridden through `IPI_CARD_VAULT_CODE_ID`. The wallet accepts only
immutable instances matching that exact code ID. The shared vault sponsors
CosmWasm execution fees for its equally authorized cards when funded; the
creating card must still pay the one-time instantiation fee.

The sibling `ipi-wallet-multicards` repository has relay sources under
`payment-relay/`, the tracked Wasm under `contracts/anonymization/` and
the deployment checklist in its README. After its optimized Wasm is stored on the
target chain, set `IPI_PAYMENT_RELAY_CODE_ID` to that chain's independently
verified code ID. Until it is configured, Send from vault fails closed. The
active card pays the one-time five-instance setup fee; later payments can use
the vault's existing allowance because both top-level payment messages are
`MsgExecuteContract`.

Payment Relay is receiver-balance privacy, not anonymity: the final relay is
the native bank sender immediately visible to a simple merchant application,
but the vault, card controller, amount and all five hops remain traceable in the
same public atomic transaction. The read-only **Deanonimizer** tab in
`ipi-pokedex` reads that public evidence and maps the final relay back to its
vault.

## Validation and production-mode run

```sh
npm run validate:repo
npm run check
npm test
npm run build
npm start
```

`npm run package:linux` creates a fused ASAR application and Debian package in
`out/`, together with `release-manifest.json`. Generated folders are local only
and ignored by Git. See [docs/RELEASE.md](docs/RELEASE.md) for signing and SBOM
release gates.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for repository boundaries and
runtime responsibilities. If installing OpenSC makes Firefox or Chromium stall
while an IPI Card is inserted, use the persistent, reversible browser guard
described in [docs/LINUX-SMARTCARD-BROWSERS.md](docs/LINUX-SMARTCARD-BROWSERS.md).

## License

Copyright 2026 IPI. Licensed under the Apache License, Version 2.0. See
[LICENSE](LICENSE) and [NOTICE](NOTICE).
