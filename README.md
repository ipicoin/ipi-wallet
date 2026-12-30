<p align="center">
  <img src="docs/assets/ipi-wallet.png" alt="Purple IPI Wallet and smart card with the IPI emblem" width="208">
</p>

<h1 align="center">IPI Wallet</h1>

IPI Wallet is a Linux desktop prototype. The default card account sends and
receives native IPI on R1 Finance (`ipi-r1-finance-37905100-1`) and shows
its IPI Digital NFTs. The applets on a physical IPI Card generate and retain
the private keys. See [other networks and tokens](#customize-card-accounts)
for the separate Ethereum and Bitcoin profiles.

> **Unaudited laboratory software.** Use test funds only. Approved IPI transfers
> can reach R1. Other mainnets require explicit signing flags.
> Read [SECURITY.md](SECURITY.md) before connecting a
> card. Never enter private keys or recovery words into the wallet.

### Virtual cards and NFTs

The [offline virtual lab](docs/VIRTUAL-CARDS.md) can generate encrypted
`.ipicard` files, open an existing card and create a virtual NFT with
its own NFT Studio `.ipi` key. The workspace launcher `../start-ipi-virtual.sh`
also rehearses issuance and transfers between two test cards on the local
V2 contract. The lab keeps a signed transfer history per desktop profile and has its own
window in Polish and no broadcast feature. Keep the files private and
never send funds to a test address.

The [Polish pilot guide](docs/PILOT-PL.md) covers the **Vault** and **Kopie**
tabs, file-based updates between two profiles and the offline Linux archive.
For the file-only desktop test, install the adjacent `ipi-nft-studio`
dependencies and run `npm run test:virtual`. The contract-enabled
`npm run test:pilot` also builds the lab helper. It needs the local Wasm
artifacts and the Go environment described in
`../ipi-ecosystem-integration/tests/nft-wallet/lab/README.md`.
The separate [read-only Finance check](docs/PILOT-PREFLIGHT.md) verifies
the public deployment prerequisites without submitting transactions.

### One wallet for several cards

The opt-in [Card Vault V2 profile](docs/SHARED-WALLET.md) uses a single owner
address from the first card. It supports shared IPI, digital NFT purchases
and sales, personal imports and physical NFT transfers with a fresh chip
proof. Shared mode requires a verified V2 deployment. The [offline
checks](#validate-build-and-package) cover Wallet's handling of these operations.

## Run from source

Use Linux, Node.js 24 or later, npm and Python 3.11 or later. Card operations
require PC/SC (`pcscd`), a compatible reader and an IPI Card provisioned
with the three Wallet applets by the private `ipi-pokedex` project.

On Debian or Ubuntu, install the build dependencies for
[`pyscard`](https://pypi.org/project/pyscard/2.3.1/) before using pip.
Use development headers matching the Python interpreter in your virtual
environment.

```sh
sudo apt-get update
sudo apt-get install build-essential pkg-config swig libpcsclite-dev python3-dev python3-venv pcscd
```

Prepare the [ROM build inputs](rom/README.md#build-inputs) before `npm ci`.
The full workspace needs Rust 1.99, a C compiler and the sibling projects
listed in `../ipi-ecosystem-integration/rom/README.md`. Run these commands
from Wallet. If a builder already supplies the verified ROM kit, omit the
`build:rom` step.

```sh
python3 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npm --prefix ../ipi-ecosystem-integration run build:rom
npm ci
npm run dev
```

The packaged app includes the ROM binary. [Wallet application rules](rom/README.md)
run in memory through the main process. The renderer uses rom-ui and typed
preload calls. The keyring, card and address book keep their existing roles.
Wallet imports shared links and pending transaction references into
`shared-wallets/links.sqlite` on first use. Close Wallet before backing up the
whole folder, including the original JSON files. Older versions cannot see
newer link changes. See [shared recovery](rom/README.md#shared-wallet-recovery).

The Python environment supplies `pyscard` to the PC/SC bridge. Keep it
active when launching from source or set `IPI_WALLET_PYTHON` to its Python
executable. The packaged app uses `/usr/bin/python3`. If Firefox or Chromium
stalls with OpenSC and a card inserted, see the [reversible browser guard](docs/LINUX-SMARTCARD-BROWSERS.md).

If a reader exposes the same card through both contact and NFC slots, close
Wallet and run `IPI_WALLET_READER='Exact PC/SC contact slot name' npm run dev`
with the full, case-sensitive name of the trusted slot. Source runs use only
that slot for all card operations and events. An empty, invalid, missing or
duplicate selection blocks access. Unset the variable to restore automatic
selection. Packaged Wallet ignores this setting.

## Connect to R1 Finance

Wallet expects a trusted REST gateway through a private tunnel at
`http://127.0.0.1:11317`. For another trusted gateway, set `IPI_REST_ENDPOINT`
to its HTTPS origin before launch. Run `npm run check:r1` for a read-only
check. Wallet checks the node identity, synchronization and latest block
through REST. Native IPI payments do not require a separate Comet endpoint
or EVM RPC.

The same card address can exist on multiple chains. Confirm the recipient on
Finance before paying. Funds, NFT ownership and pending payment records from
the retired testnet do not move to Finance when you change the endpoint.

## Set up a card

Drag the title bar to move the window. The sun or moon switches between
light and dark themes. Select **Overview** in the sidebar to return to your
accounts. Use **Add account** next to **Card accounts** to browse the
available networks even before connecting a card.

Insert or tap an initialized card to open its session. In **Overview**, select
IPI, ETH or BTC to see the full address, copy it or open **Receive** for a QR
code. Check the network label first. IPI uses R1 Finance. ETH and BTC
use Mainnet. A dash in place of a balance means no amount is available yet.

1. For a newly provisioned card, open **IPI Card** and choose **Initialize
   card**. Wallet initializes the IPI, Ethereum and Bitcoin profiles together.
   Each factory applet generates an independent key pair.
2. Choose one **Card Password** and a different **Recovery Password**.
   Each must contain 10 to 128 normalized characters. Wallet derives
   separate credentials for each profile and purpose. Keep the recovery
   password safe. It can reset access on the original card and cannot
   recreate a lost private key.
3. Check the addresses and attempt counters in the app. **Security** shows
   the remaining password and recovery attempts per profile.

**If initialization stops partway through**, resume under **IPI Card** with
the current Card Password and the **original Recovery Password**. Wallet
checks the Card Password on completed profiles first. A wrong entry costs
one attempt on the failing profile. Wallet v3 cannot verify the Recovery
Password there without resetting access. Resuming with a different value
gives the remaining profiles a different recovery password. Stop if unsure.

Removing the card leaves the account, balances and history visible in a
view-only session. Signing requires the same physical card. A different
initialized card switches accounts. Wallet hides the previous addresses and
QR codes while checking the card. **Log out** clears the session and closes
the app. Wallet clears IPI access and cancels a pending unlock when you lock
the wallet, minimize it, switch focus to another window or suspend the system.

## Pay and receive on R1 Finance

**Overview**, **Send from card** and **Receive on card** use the personal card
address. Shared funds have a [separate vault address](#shared-card-vault).

| Task | Steps |
| --- | --- |
| Request IPI | In **Receive on card**, select IPI, enter an optional amount and choose **Update QR**. Clear the amount to request only the address. Both IPI QR formats carry the Finance chain ID. |
| Pay from the card | Select IPI in **Send from card**. Verify the full recipient, amount, fee and total. Editing the address or amount requires a new review. Unlock in **Security** or enter the Card Password during review. |
| Find incoming payments | Open **Incoming payments** on the IPI overview or send page. Wallet queries indexed bank transfers on demand, ten transactions per page. |
| Save a recipient | In [Contacts](#contacts), choose **On card** or **Local**. Use **Send** beside a name to prefill the transfer form and verify the full address again. |

One IPI equals 10¹⁸ `aipi`. Personal transfers use a gas limit of 200,000
and a fixed **0.0003 IPI** fee. Balances are displayed in IPI without an
assumed exchange rate. The IPI unlock lasts up to two minutes and permits one signing
attempt. Wallet verifies the signature locally and normalizes it to low-S
before broadcast.

The incoming list includes successful `aipi` bank transfers to the active
account with an identified sender. It excludes self-transfers. A missing or
incomplete index can leave payments out.

### Contacts

IPI contacts store an address without a chain ID. Reconfirm any saved
recipient, especially an old testnet address, before sending on Finance.

**On card** holds up to **200 encrypted contacts** in the optional IPI Contacts
applet. It needs an initialized IPI v3 profile, the separate applet and a trusted
contact reader. Existing three-applet cards do not include it. Wallet shows
its absence and leaves the card unchanged. Wallet cannot install the applet.
Do not reset or reissue a card to enable contacts.

1. Insert the card and choose **Contacts → On card**. At first setup, verify
   the existing Card Password once and enter a separate strong Contacts Password
   twice. Keep these passwords and the Recovery Password distinct.
2. Open the book with the Contacts Password. Each name and destination uses one
   slot. Supported addresses are IPI accounts or contracts, Ethereum
   Mainnet accounts and Bitcoin Mainnet native SegWit P2WPKH addresses.
3. Search by name, address or network. A full book still permits edits.
   Confirm removal to free a slot. If a change is interrupted, unlock the
   card and check the list before trying again.
4. **Send** fills the matching form. It still requires the usual review and
   signing authorization. **Lock contacts** hides the list immediately.
   Leaving the page, losing window focus or removing the card also locks it.
   A session expires three minutes after opening or the last successful change.

**Ten consecutive failed Contacts Password attempts permanently block this
book.** There is no password reset or backup. The IPI recovery process cannot
restore these contacts. Use synthetic data for testing.

**Local** keeps a separate, unencrypted file on this computer with up to 200
recipients per IPI account. Neither book automatically copies entries to the
other. The saved-recipient dropdown in the send form reads the local file.
See [privacy](docs/PRIVACY.md#providers-and-contacts) and the
[card contact design and simulator](docs/ARCHITECTURE.md#card-contacts).

### Pay an IPI QR request

Paste scanner text or select a PNG, JPEG or WebP image up to 8 MB.
An unsigned [Finance QR request](docs/PAYMENTS.md#ipi-finance-qr)
prefills the transfer form. Verify the destination and amount before signing.
Terminal Checkout V2 is unavailable on Finance. Wallet blocks it in the
interface and the main process.

### Check a transfer before paying again

**Recent transfers** on the IPI overview and personal send page lists 20
payments per page. Older unresolved transfers still trigger duplicate
warnings. This list excludes vault payments and incoming transfers.

| Status | Meaning |
| --- | --- |
| **Unconfirmed** | The outcome is unknown. Use **Check status** to query the original hash without signing or sending again. Verify before making another payment. |
| **Confirmed** | The configured node reported success in the displayed block. The balance refresh can still fail independently. |
| **Failed on-chain** | The transaction reached a block and returned an execution error code. |
| **Rejected** | The initial submission returned a rejection code. |

**Look up a transaction by hash** accepts a 64-digit hexadecimal IPI hash.
It shows the network result and checks any matching local transfer against
the indexed sender, recipient, amount and fee. A public lookup cannot prove
who submitted the transaction.

### Recover pending payments after restart

**Payment recovery** starts off for each IPI account. With the card connected,
open **Recent transfers** and select **Enable encrypted
recovery**. This includes unresolved attempts already in memory.

- Wallet encrypts pending personal IPI transfers with AES-256-GCM
  and protects the key with the Linux desktop keyring. Passwords, signed
  transactions, Vault and mainnet payments stay out of the file.
- A final result removes the saved entry. Unresolved entries expire **30 days
  from the original attempt** by the host clock. Status checks never extend
  the deadline. Wallet cleans up at startup, on resume and while running.
  When closed, cleanup waits until the next launch.
- Reconnect the same initialized card after restart. **Check status**
  works while locked. Wallet never resends a saved attempt.
- **Turn off and delete…** removes this account's saved copies after
  confirmation. Current receipts remain in memory until a card switch or exit.
  If recovery is unreadable, check the desktop keyring and restart before
  considering deletion. See [local storage and privacy](docs/PRIVACY.md).

## Shared Card Vault

Use the [Card Vault V2 profile](docs/SHARED-WALLET.md) only after verifying
its deployment. Each active card has full control of shared funds, NFTs and
membership. Each card needs its own Finance balance for network fees.

The V1 Card Vault and Payment Relay are unavailable. Wallet ignores the old
`IPI_CARD_VAULT_CODE_ID` and `IPI_PAYMENT_RELAY_CODE_ID` settings. Code ID
`2` referred to V1 on the retired `ipi-testnet-1` chain. On Finance it
identifies IPI Digital. Never send payments directly to an NFT collection.

## Customize Card accounts

Open **Overview → Card accounts → Add account**. Search by ticker, network,
chain ID or full token contract. The **Card** filter shows the 68 entries
with a transfer preview. The **Watch** filter lets you look up external
addresses separately.

1. Select a network and, where offered, **My card**. For a token, select
   its network and contract. For an unknown ERC-20 contract, paste its
   address, choose the network and select **Check balance** first.
2. Select **Add to Overview**. The row appears alongside IPI, Ethereum
   and Bitcoin. Tokens appear under their network when it is on the list.
   Adding a row uses an existing card key. It creates no key or on-chain
   account and sends no transaction.
3. Open an added row to check its balance, view its address or review a
   supported transfer. Verify the network before using **Copy address**
   or **Show QR**. The QR contains only the address. **Hide from Overview**
   removes the row and leaves keys and funds unchanged. Add it again to
   restore access from the list.

Wallet reloads the selection for the current IPI address from this computer
after a restart or card change. The card stores the three key pairs. To
move the extra rows, use **Transfer account list → Download list**. Open
the same card on the other computer, choose **Import list**, review the
networks and contracts and select **Merge into Overview**. The file is
unencrypted and cannot restore a lost card. See [privacy](docs/PRIVACY.md#networks-and-tokens).

**Check balance** contacts the provider for the selected network. **Recent checks**
keeps up to 20 results while the account picker is open. Use
**Preview transfer** to review the recipient, amount and network fee.
**Prepare transfer** appears when signing is enabled for the selected asset.

| Catalogue | How to use it |
| --- | --- |
| Bitcoin | Use the Bitcoin profile here or under **Send from card**. |
| [35 EVM networks](docs/EVM-NETWORKS.md) | The same Ethereum address works on separate ledgers. **18** support transfers and **17** offer balance checks only. |
| [190 ERC-20 deployments on 31 networks](docs/TOKENS.md) | **126** support transfers. Verify the full contract even when tickers match. Custom contracts are view-only. |
| [44 Cosmos SDK networks](docs/COSMOS-NETWORKS.md) | Select the chain ID for a Bech32 address and a native transfer on that chain. Check the recipient’s public memo requirements. |
| [XRP](docs/XRP.md), [TRX](docs/TRON.md), [LTC, DOGE](docs/LTC-DOGE.md) and [DASH](docs/DASH.md) | Switch between the card account and an external public address. |
| [63 external address readers](docs/WATCH-NETWORKS.md) | **Watch** covers 49 networks also available in **My card** and 14 watch-only entries. External addresses have no signing rights. |
| [Solana](docs/SOLANA.md) | Inspect SOL, SPL and Token-2022 balances by mint. Solana requires Ed25519 signatures. Current card profiles support secp256k1 ECDSA only. |

**Avoid deposits on balance-only networks.** The 99 entries in **All** share
card profiles or rely on external addresses. The Ethereum key controls EVM,
Cosmos SDK, XRP, TRX, LTC and DASH accounts. The Bitcoin key controls BTC and
DOGE. Reusing a key links activity across networks. Losing it affects every
associated account. Displaying an address does not create an account on-chain.
Wallet has no bridge, swap or automatic conversion.

### Mainnet previews and signing limits

Signing requires a connected, initialized profile with recovery support,
a fresh review and password approval. A mainnet review expires within 90 seconds.

| Asset | Transfer limits |
| --- | --- |
| BTC, LTC, DOGE, DASH | One confirmed input must cover the amount and fee. Use native SegWit P2WPKH for BTC, lowercase `ltc1q` for LTC, a `D` address for DOGE or an `X` address for DASH. |
| XRP, TRX | Both accounts must exist. Verify the XRP classic address and destination tag. Zero and an omitted tag differ. TRX has no memo support and bandwidth estimates cannot cap the fee. |
| [Eligible EVM networks](docs/EVM-NETWORKS.md#transfer-coverage) | Native payments between ordinary accounts and listed ERC-20 transfers. Tokens require successful simulation and enough native currency for gas. |
| Cosmos SDK | A funded ordinary account and successful simulation are required. The provider sees the amount, recipient and optional memo before signing. No IBC transfers. |

All switches default to off. **Keep signing disabled for tests.** Setting
these environment variables at launch permits real mainnet transactions.

| Scope | Required settings |
| --- | --- |
| BTC and native ETH on Ethereum | `IPI_WALLET_MAINNET_SEND=1` |
| Other supported EVM transfers, including Ethereum tokens | `IPI_WALLET_MAINNET_SEND=1` and `IPI_WALLET_MULTICHAIN_SEND=1` |
| XRP, TRX, LTC, DOGE and DASH | `IPI_WALLET_MAINNET_SEND=1` and `IPI_WALLET_NATIVE_SEND=1`. LTC, DOGE and DASH also require `IPI_WALLET_BLOCKCYPHER_TOKEN` for broadcast. |
| Cosmos SDK | `IPI_WALLET_MAINNET_SEND=1` and `IPI_WALLET_COSMOS_SEND=1` |

Check confirmation independently before retrying. The
[offline card test](docs/NATIVE-CARD-TEST.md) verified synthetic XRP, TRX, LTC and DOGE
signatures without submitting transactions. See [transfer limits](docs/PAYMENTS.md).

## My NFTs

This section describes the default card reader. For purchases and shared ownership use the [V2 guide](docs/SHARED-WALLET.md).

Open **My NFTs** to view IPI Digital (IPID) token IDs owned by the current
card's IPI address on R1 Finance. After a purchase or transfer to that address,
choose **Refresh** to reload from the first page. This view cannot sign or
transfer assets. It leaves the wallet's payment network unchanged.

Source and packaged builds use the [Finance IPID deployment](electron/nft-inventory.ts)
and its [pinned code checksum](electron/shared-release.ts)
on the same REST gateway as personal payments. Set `IPI_WALLET_NFT_DEPLOYMENT`
to the absolute path of a trusted local JSON file to override the reader.
Restart after changing the file. The default deployment fields are shown below.

```json
{
  "chainId": "ipi-r1-finance-37905100-1",
  "rest": "http://127.0.0.1:11317",
  "collection": "ipi1nc5tatafv6eyq7llkr2gv50ff9e22mnf70qgjlv737ktmt4eswrq5df8fy",
  "codeId": "2",
  "wasmSha256": "d315bbd60df038f07eba2d748a683ca7b947d6379f9384edc8870e9678e30031"
}
```

Use a trusted HTTPS origin or the exact loopback origin above with your own
trusted tunnel. Each page checks the chain, immutable contract, downloaded
Wasm and collection identity before querying the address. It rechecks each
displayed ID with `owner_of`. The REST operator sees the address and can
return stale or incorrect data. Wallet does not verify consensus proofs,
load token URLs or download artwork.

## Configuration and privacy

Set overrides in the launch environment. See [.env.example](.env.example)
for `IPI_REST_ENDPOINT`, `IPI_ETHEREUM_MAINNET_RPC` and
`IPI_BITCOIN_MAINNET_API`. Use trusted HTTPS origins
without credentials, queries or fragments. Providers can link addresses,
contracts, request times and IP addresses. Review the [threat model](docs/THREAT-MODEL.md)
and [architecture](docs/ARCHITECTURE.md) for the sandboxed renderer, isolated
preload API and Python bridge in this Electron and TypeScript app.

## Validate, build and package

Run the following from the repository root with the Python environment active.
`npm run check` includes `npm run validate:repo`, TypeScript checks and Biome.

```sh
npm run check
npm test
npm run test:dev-ui
npm run build
npm run test:payments-ui
npm start
```

The development UI check starts a temporary Vite server and exercises the
browser preview, recovery checkbox and navigation with Svelte's development
diagnostics enabled. The payment UI test uses synthetic profiles and writes
screenshots to `out/preview`. Both tests block external requests and require
Chromium at `/usr/bin/chromium` or the path in `CHROMIUM`. `npm start` launches
the built app in production mode.

Run `openspec validate --all --strict --no-interactive` from the Wallet root.
The five specifications cover the [card portfolio](openspec/specs/card-portfolio/spec.md),
[personal payments](openspec/specs/ipi-finance/spec.md),
[NFT inventory](openspec/specs/nft-inventory/spec.md),
[shared custody](openspec/specs/shared-wallet/spec.md) and
[virtual cards](openspec/specs/virtual-cards/spec.md).

With the full source workspace installed, run
`npm --prefix ../ipi-ecosystem-integration run verify:rom`. It reopens
payment records after a lost reply and checks the signed transaction,
receipts, Vault messages and card initialization. The terminal fixture
runs here with simulated replies. The Finance build keeps Checkout disabled.

| Additional command | Purpose |
| --- | --- |
| `npm run test:shared-ui` | Check the shared Wallet renderer with simulated sessions and transactions. |
| `npm run test:contacts-sim` | Run the [optional 200-contact integration test](docs/ARCHITECTURE.md#card-contacts) with the separate station sources and jCardSim. |
| `npm run test:payment-keyring` | Exercise encrypted recovery with disposable desktop services. |
| `npm run package:linux` | Create the fused ASAR app, Debian package and `out/release-manifest.json`. |
| `npm run test:package` | Check and launch the extracted package offline after packaging. |
| `npm run sbom` | Print the CycloneDX software bill of materials. |

See the [release procedure](docs/RELEASE.md) for Xvfb, bubblewrap, keyring
and packaging prerequisites, artifact verification and signing requirements.

## License

Copyright 2026 IPI. IPI Wallet is licensed under the [GNU Affero General
Public License, version 3 only](LICENSE) (`AGPL-3.0-only`). See [NOTICE](NOTICE).
Third-party components retain their own licenses.
