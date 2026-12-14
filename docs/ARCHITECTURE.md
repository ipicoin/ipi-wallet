# IPI Wallet architecture

IPI Wallet is an Electron desktop application with three trust boundaries:

1. The sandboxed renderer displays balances and collects user intent.
2. The Electron main process validates requests, talks to network endpoints,
   builds transactions and verifies card signatures.
3. `electron/card_bridge.py` is the narrow PC/SC adapter for IPI Java Card
   applets. Arguments are delivered over stdin, not process arguments.

The application never generates or exports a private key. Each supported
network uses an isolated card applet and key pair. The IPI Testnet adapter can
build and broadcast `SIGN_MODE_DIRECT` transfers. ETH and BTC payments use
separate main-process transaction builders with a launch-time signing gate.
See [payment formats and checks](PAYMENTS.md) for the execution boundaries.
Protocol v3 password recovery changes only the signing credential. The keys
and addresses remain unchanged inside their applets.

## Wallet identity session

The main process starts without an account and creates a process-local identity
session only after reading an initialized IPI applet. That session contains
public keys, derived addresses and the last card profile metadata for IPI,
Ethereum and Bitcoin. It is never persisted and contains neither private keys
nor password-derived credentials.

Removing the card changes the session to view-only instead of removing the
account from the renderer. Public balances and receive addresses can continue
to refresh. A signing request fails closed unless PC/SC can read the same IPI
public key and credential salt that produced the reviewed transaction. Inserting
a different initialized IPI Card replaces the session and invalidates pending
reviews and one-use unlock authorization. Application exit discards the session.

Card firmware, CAP builds, card inspection and issuance belong to the separate
private `ipi-pokedex` repository. The protocol boundary between the repositories
is the versioned APDU contract implemented by the bridge and applets.

## Personal transfer receipts

A review belongs to one form. Changing the recipient or amount discards the
renderer reference. The main process rechecks the review, balance and active
card before signing. It verifies the signature locally and releases the signing
credential before broadcasting. The transfer hash is SHA-256 of the encoded
`TxRaw`.

`CardTransfers` records public review fields, hash, time and result in memory
before the single synchronous broadcast. The 20-row page size limits display.
Only final entries may be evicted to make room for a new attempt. It never stores signed bytes, credentials or
raw network replies in the list. A new card identity invalidates pending work
and drops late responses. A lock or card removal preserves view-only access.

A successful synchronous response starts a bounded wait for block inclusion.
A lost reply, mismatched hash, malformed result or timeout leaves an unresolved
payment. The renderer can request a GET for an unresolved session hash through
`send:recheck`. The process checks the returned hash, block height and result
code. The configured REST node supplies the receipt. Wallet does not verify a
consensus proof. Balance refresh happens independently. Vault actions share
receipt validation and have their own event checks outside this list.

The independent `send:inspect` handler accepts a hash supplied by the
user. It returns only the hash, block, result code and local comparison.
A missing index result is inconclusive. An unknown hash never creates
a local review. A matching locally calculated hash links a receipt to the
signed bytes. If REST also returns the transaction, Wallet checks the
single bank message and exact fee. Conflicting details leave the local
attempt unresolved. Checkout requires its own event and record checks.

## Encrypted pending operations

The main process opens the active account's file after reading the initialized
IPI key. History calls check the displayed owner. Late responses from a
previous session cannot write a new snapshot. Recovered entries grant
read-only status checks and duplicate warnings. They cannot populate
signing reviews, unlock a card or call POST.

With recovery enabled, both ledgers write a shared snapshot before their
one POST. A fresh AES-256-GCM key per snapshot is wrapped with Electron
safeStorage on Linux. Only keyring providers with v11 ciphertext and a
successful round trip are accepted. Each row has an independent random IV.
The authenticated data binds version, network, account and expiry. A file
checksum detects accidental damage during keyring-free expiry sweeps.
The checksum provides no protection against a local writer.

Wallet flushes a private temporary file, renames it in the same directory
and syncs that directory. A failed checkpoint prevents submission. A cleanup
failure after submission preserves the reported outcome and blocks new IPI
card payments. The last durable snapshot may still need rechecking.
[Privacy notes](PRIVACY.md) describe the expiry schedule and exposed metadata.

## Interrupted initialization

The renderer binds the dialog to a snapshot of the three Wallet v3 profiles.
Before resuming, it compares the connected reader, profile names, salts and
public keys to the snapshot. Every completed profile must pass a dedicated
`wallet:verify-profile` request before any factory profile receives credentials.
The main process uses the applet's `VERIFY` command without creating a signing
session. Success resets that profile's Card Password attempts and advances its
authentication counter. Failure spends one attempt and stops the operation.
The renderer checks the snapshot again after verification. The bridge checks
the expected salt and factory state when initializing each remaining profile.

The v3 applets have no separate Recovery Password verification command.
`RECOVER` would replace the Card Password and reset both retry counters.
Resuming never invokes it. The user must confirm reuse of the original
Recovery Password, as the application cannot detect a different value on
already initialized profiles. Blocked cards require explicit recovery in
**Security** before resuming.

## IPI Card Vault

The separate `ipi-wallet-multicards` repository contains the immutable CosmWasm
one-of-N account and its server deployment material. The contract address is
the shared receive address. Every accepted card keeps its own key and controller
address; any active controller can transfer vault funds, invite another
controller, cancel invitations or remove members. There are no card numbers,
labels or privileged roles. An invitation belongs to the vault and becomes
membership only when the invited card signs `accept_invitation` itself.

The renderer may remember a vault address, but that value is untrusted. Before
querying or signing, the main process validates the address, exact configured
code ID, absent migration administrator, contract response schema, current
membership, fee grant and human-readable action. Contract execution uses the
same opaque, expiring `SignDoc` review and local signature verification as
native transfers. The vault sponsors execution fees when its restricted
feegrant and balance are available; otherwise the controller address pays.
The renderer always keeps personal and shared accounts separate. Overview,
Send from card and Receive on card expose the active card's own IPI account.
Vault, Send from vault, Receive on vault and Cards hide shared account details
unless the IPI password session is unlocked. This is a user-interface privacy
gate, not encrypted local storage or protection from a compromised host.

The sibling repository also contains `payment-relay`, an immutable
zero-retention contract instantiated five times for a vault. The main process
verifies code ID, absent admin, bound vault, unique addresses and slots `0..4`.
It cryptographically shuffles all five addresses and builds one atomic
transaction: vault-to-controller execution followed by a funded execution of
the first relay. Recursive contract messages forward the exact amount until the
final relay performs the recipient bank send. The review shows the exact route
and payment ID. The main process retains the mapping of relays to slots for
the reviewed route and rechecks it before signing. Confirmation checks the
event emitter when supplied, slot, action, hop count and all payment details
using either plain or Base64 attributes. A saved relay set is untrusted local
input and is revalidated on-chain before each review.

## Build outputs

`dist/`, `dist-electron/` and Python bytecode are generated artifacts and are
not committed. `npm run build` recreates the web bundle, Electron main/preload
code and the runtime copy of `card_bridge.py`.

## Packaged desktop origin

The packaged renderer runs at `ipi-wallet://desktop/index.html`. The main
process reads a fixed set of renderer files from the ASAR via Electron's
local protocol handler. IPC requires the exact entry URL and top frame.
The application keeps the file-protocol privilege fuse disabled. Vite and
unpacked development builds retain their own storage origins. A previous
file-origin build's theme and remembered Vault addresses do not migrate
automatically. Reconnect an existing Vault by its verified address.
