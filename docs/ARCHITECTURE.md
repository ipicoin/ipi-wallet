# IPI Wallet architecture

The physical-card Wallet uses four local components.

1. The sandboxed Svelte renderer uses rom-ui controls and a typed preload
   API to display balances and collect user intent.
2. The Electron main process validates requests, talks to network endpoints,
   builds transactions and verifies card signatures.
3. The main process invokes [ROM rules](../rom/README.md) through a local
   child process. Session decisions use memory. The Multicards store keeps
   link and transaction references in the profile. The renderer cannot
   select a database, executable or arbitrary action.
4. `electron/card_bridge.py` is the PC/SC adapter for IPI Java Card
   applets. It receives arguments on stdin.

The physical-card application never generates or exports a card private
key. The separate [offline lab](VIRTUAL-CARDS.md) generates software keys
for disposable fixtures and uses its own preload. The three physical
applets hold separate keys for IPI, Ethereum and Bitcoin. All supported
EVM networks use the Ethereum profile and its public address. The IPI
R1 Finance adapter builds and broadcasts `SIGN_MODE_DIRECT` transfers.
Each transaction format has a main-process builder. The ETH/BTC launch
switch alone cannot enable additional networks or token transfers.
See [payment formats and checks](PAYMENTS.md) for the execution boundaries.
Protocol v3 password recovery changes only the signing credential. The keys
and addresses remain unchanged inside their applets.

## Chain support

The personal IPI profile uses the native REST gateway for
`ipi-r1-finance-37905100-1`. Its status checks use `node_info`, `syncing`
and `blocks/latest` under `/cosmos/base/tendermint/v1beta1`. IPI has no
dependency on a separate Comet endpoint or EVM RPC. The IPID reader defaults
to the recorded Finance collection on that same gateway. The shared V2
profile requires its own verified deployment file.

The main process owns the [network records](EVM-NETWORKS.md), [token
contracts](TOKENS.md) and [external address readers](WATCH-NETWORKS.md).
IPC returns display fields and accepts a numeric EVM chain ID with a
contract address or `null` for the native currency. The main process
constructs every request. It checks the public wallet session again
before returning a balance. No endpoint, RPC method, transaction bytes
or arbitrary signing payload comes from the asset picker.

The [native selector](../electron/native-coins.ts) accepts a registered
network ID. XRP supports an optional uint32 destination tag. The
[44 Cosmos SDK networks](COSMOS-NETWORKS.md) support an optional public
memo. The main process derives a network address from the selected card
profile's public key and rechecks the full selection on execution.
[XRP](XRP.md), [TRON](TRON.md), [Litecoin](LTC-DOGE.md), [Dash](DASH.md)
and Cosmos SDK use the Ethereum profile. Dogecoin uses the Bitcoin profile.
This keeps the two supported P2WPKH scripts on different keys and separates
the two legacy P2PKH signers. Bitcoin uses its dedicated mainnet path even
when opened through the catalogue. External lookups cannot supply a sender.

Three capabilities must be evaluated separately for each network.

1. Reading a public address requires its encoding rules, provider, network
   identification and units. A new watch adapter has no signing path.
2. Creating a card-controlled account requires a compatible key and a
   reviewed account mapping. The existing Ethereum key can be used on
   compatible EVM networks. Reuse makes those accounts publicly linkable.
3. Signing requires an approved profile, transaction encoding, replay
   protection, fee and spend checks, local verification and review UI.
   A matching curve alone is insufficient. For example, [XRPL supports
   secp256k1](https://xrpl.org/docs/concepts/accounts/cryptographic-keys)
   but requires its own transaction format and account policy.

[Standard Solana transactions](https://solana.com/developers/docs/core/transactions)
require Ed25519 signatures. The existing IPI applets use secp256k1 ECDSA.
Card-backed SOL would require a compatible signer, provisioning and a
Solana transaction builder. The [SOL and SPL reader](SOLANA.md) accepts
public addresses only.
There is no software key or seed phrase fallback.

## Profile initialization

Each of the three applets generates its own secp256k1 key on the card.
Wallet compares the returned point with a fresh read of that profile,
including the reader and credential salt. The setup flow also checks for
repeated compressed points across new and previously initialized profiles.
On a duplicate it locks the session and stops before the next write.
Keep the original card aside for review. A completed write stays on the
card and must never be retried by generating a replacement key.

Readback establishes public identity continuity. It does not test the
chip's entropy or prove possession of a private key. Hardware signing still
requires explicit approval and local signature verification.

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

## Card contacts

The optional IPI Contacts v1 applet uses AID `F0495049410101`. The three
signing applets, production provisioning policy and their key material remain
independent. Wallet checks the initialized IPI v3 public key on the same
PC/SC connection before using the contacts applet. On J3R180 an unknown
SELECT may reach the selected IPI applet. For discovery, probe the Contacts
AID on a fresh connection, then verify the IPI identity even for a missing
result. Only a fresh SELECT returning `6A82` means missing.

The credential starts with NFKC and scrypt (`N=65536, r=8, p=1`, 32 bytes).
Its salt is `IPI_CARD_CONTACTS_PASSWORD_V1` followed by a zero byte and the
16-byte installation salt. The owner is SHA-256 of the uncompressed 65-byte
IPI public key. Two HKDF-SHA-256 invocations use that installation salt and
distinct info strings, each followed by a zero byte and the owner digest.
`IPI_CONTACTS_AUTH_V1` produces the 32-byte HMAC key passed to the bridge.
`IPI_CONTACTS_ENCRYPTION_V1` produces the 32-byte AES key kept by Electron.
See the [threat model](THREAT-MODEL.md#card-contacts) for enrollment limits.

Each 208-byte envelope holds a fresh 12-byte nonce, 180 bytes of AES-256-GCM
ciphertext and a 16-byte tag. Additional authenticated data concatenates
`IPI_CONTACTS_RECORD_V1`, a zero byte, the installation salt, the owner
digest and the one-byte slot number. The plaintext uses fixed offsets.

| Offset | Bytes | Value |
| --- | --- | --- |
| 0 | 4 | Version 1, asset (1 IPI, 2 ETH, 3 BTC), name length in UTF-16 units, address byte length |
| 4 | 16 | UUID v4 |
| 20 | 128 | NFC-normalized UTF-16LE name, zero padded |
| 148 | 32 | Raw address or witness program, 20 bytes or 32 for IPI contracts, zero padded |

The Python bridge authenticates the slot bitmap and every encrypted record
before returning a list. A challenge and client nonce bind each operation.
Writes check the current revision and require a matching authenticated
acknowledgment. If confirmation fails, Wallet closes the book and requires
a new list. There is no disk cache for card contacts.

### Offline integration test

Use the Wallet dependencies, Python environment, JDK 25 and a trusted
`ipi-pokedex` checkout alongside this repository. Set `IPI_CONTACTS_STATION`
to override the sibling path. Supply the pinned `com.klinec:jcardsim:3.0.6.0`
JAR documented by the station in `optional/contacts/README.md`. The test
runs that checkout's gateway script and checks the JAR digest before launch.

```sh
JCARDSIM_JAR=/absolute/path/to/jcardsim.jar npm run test:contacts-sim
```

This test runs the compiled Electron store, Python protocol and simulated
Contacts applet with synthetic records. It stubs the separate IPI identity
and enrollment checks. It exercises failed authentication, all 200 slots,
overflow rejection, edits, removal, replacement and reopening the full book.
It does not use PC/SC, install a CAP or establish hardware compatibility.
A designated spare card is required to qualify the separate CAP, memory
allocation, contact reader and interrupted writes before deployment.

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
consensus proof. Balance refresh happens independently. The [shared V2
profile](SHARED-WALLET.md) has its own receipt reconciliation.

The independent `send:inspect` handler accepts a hash supplied by the
user. It returns only the hash, block, result code and local comparison.
A missing index result is inconclusive. An unknown hash never creates
a local review. A matching locally calculated hash links a receipt to the
signed bytes. If REST also returns the transaction, Wallet checks the
single bank message and exact fee. Conflicting details leave the local
attempt unresolved. Terminal Checkout is disabled on Finance.

## Encrypted pending operations

The main process opens the active account's file after reading the initialized
IPI key. History calls check the displayed owner. Late responses from a
previous session cannot write a new snapshot. Recovered entries grant
read-only status checks and duplicate warnings. They cannot populate
signing reviews, unlock a card or call POST.

With recovery enabled, the personal payment ledger saves a snapshot before
its single POST. A fresh AES-256-GCM key per snapshot is wrapped with Electron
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

[Card Vault V2](SHARED-WALLET.md) uses one owner address from the first
card onward. The main process rechecks the approved code, collection
addresses and controller before signing. For personal imports it includes
a membership assertion in the same transaction. Each controller pays gas.

### Historical V1 and Payment Relay

The following design describes the retired `ipi-testnet-1` profile.
In Finance both legacy code IDs are null. The previous environment
overrides cannot enable these operations. Code ID 2 on Finance belongs
to IPI Digital.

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
native transfers.

The main process queries the exact vault and signer at
`/cosmos/feegrant/v1beta1/allowance/{granter}/{grantee}`. It checks the
vault balance, the `MsgExecuteContract` restriction and the nested
`BasicAllowance` expiry and remaining `aipi`. An explicit empty spend limit
means unlimited sponsorship. Cosmos restricts the message type only, so a
grant can cover execution of other contracts too.

Sponsored acceptance must leave a positive allowance after the network fee.
Otherwise the chain removes the grant before the vault can replace it. A
funded controller can pay when the allowance is too low or exactly one fee
remains. Before signing, Wallet checks the reviewed payer again. Changing
the payer requires a new review.

Card Vault code ID `2` revokes the invitee's grant on both acceptance and
cancellation. Without that grant both operations would fail after charging
fees. Wallet checks the invitee's bounded grant during review and before
signing, even when the controller pays. Cancellation checks the invitee
separately from the member who signs. If Wallet cannot verify the grant,
it blocks both operations.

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
automatically. Only link verified V2 addresses on Finance.

### Reader changes during discovery

Automatic selection refuses duplicate PC/SC slot names before probing.
The Wallet bridge reads the ATR again on the connection used for applet
selection and Contacts. If it differs or cannot be read, rescan before
continuing. Matching ATR bytes alone cannot identify the account. Keep
the profile, key and credential checks in place.
