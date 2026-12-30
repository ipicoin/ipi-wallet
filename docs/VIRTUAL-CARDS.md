# Offline virtual cards and NFTs

## Run on this workspace

Use the [Wallet source setup](../README.md) with Node.js 24 and the adjacent
framework inputs. The lab builds its own Svelte and rom-ui renderer with
the same offline file allowlist. It keeps its isolated preload and the
existing encrypted formats. `./start-ipi-virtual.sh --files-only` skips the
contract build. Test that mode with `npm run test:virtual` from Wallet.

From the IPI workspace root run `./start-ipi-virtual.sh`. This opens a
separate Linux Electron lab with a local V2 contract rehearsal. Nothing is
submitted to Finance, uploaded to IPFS or written to a physical card.
The installed personal Wallet and the earlier shared Wallet package
use their existing hardware paths.

1. Select **Nowa karta**. Enter a name, choose a unique password of
   12–128 characters, repeat it and save a new `.ipicard` in a private
   directory. Existing files are never replaced. Each new card creates
   a new account even when the name and password match another card.
   Before encryption, Wallet signs a fresh local challenge and verifies it
   against the compressed secp256k1 point that will go into the file.
   A mismatch stops creation. This checks that the pair works together.
   It cannot establish the quality of the system random number generator.
2. Select **Nowe NFT**. Set a name and a token ID. IDs use 1–128 ASCII
   letters, digits or `._:-`. Keep the suggested ID or choose your own.
   The default artwork is the Wallet icon. Optional custom artwork must
   be a static PNG up to 1 MiB and 4096 pixels per side. The original bytes
   may include private metadata. Choose an independent password for this
   object, confirm it and choose a parent directory.
3. Keep the new `ipi-nft-…` directory together. Its exact contents and
   line endings matter. The app displays its location and the metadata URI.
   The URI is derived locally. No hosting or pinning is implied.
4. To check a backup, close the card with **Zamknij kartę** or restart.
   Choose **Otwórz kartę**, enter its password and select its file.
   Choose **Sprawdź pakiet**, enter the object's password and select
   the folder containing both `private` and `public`.

| File | Contents |
|---|---|
| `*.ipicard` | Encrypted secp256k1 account key. Name, compressed public key and IPI address are visible. |
| `private/token.ipi` | Encrypted P-256 object key in the NFT Studio v1 file format. Keep it private. |
| `public/mint.json` | Execution message with the object proof for the lab issuer and initial owner. |
| `public/metadata.json` and `public/artwork.png` | Exact NFT metadata and original image. Treat both as potentially identifying. |

Save private backups and keep passwords separately. There is no password
reset. A copied file can be tried offline with no card retry counter. Both
formats use scrypt (N = 131072, r = 8, p = 1) and AES-256-GCM. This does
not protect passwords on a compromised host. Clearing buffers is best
effort, especially in JavaScript. Never send real funds to these addresses.
The desktop requests a fresh local signature on creation and opening.
It keeps the public identity, selected paths and file fingerprints in
memory to detect changes before signing. It reopens encrypted files
with passwords supplied for the current operation.
The object signs the mint proof. Selecting a card supplies the initial
owner address and never authorizes a live transaction.

## Transfer between your own test cards

Use the contract-enabled launcher. These are personal addresses. Sharing
an account across cards is a separate [Vault V2 feature](SHARED-WALLET.md).

1. Create a test recipient B, close it with **Zamknij kartę** and create
   or open a sender A. Prepare an NFT for A or open A's existing package.
2. Select **Przekaż NFT**. Enter the password for your second test card
   and select B's `.ipicard`. The app checks control of the destination.
   Never ask someone else to provide their key file or password.
3. Check both addresses and the token ID. The review lasts three minutes.
   Enter A's password and the separate object password. Choose
   **Podpisz i przekaż NFT**. Cancelling leaves the owner unchanged.
   Each signing attempt consumes the review.
4. Choose **Otwórz kartę odbiorcy** and authenticate B. Use **Sprawdź pakiet**
   to open the same folder with the same object password. Expand
   **Historia właścicieli**. B can now transfer it back to A.
5. After interruption or an uncertain write, reopen the package and
   check the current owner and transfer count before retrying. If the
   former owner is refused, check with the intended recipient.

The lab checks a fresh owner signature and an independent object proof,
then verifies the resulting owner and sequence with the V2 contract.
A changed card, package, history or expired review blocks the transfer.
Each history supports up to 64 transfers. The operation never moves
or rekeys the original files. This local exercise does not hand a unique
private key to another person.

## What survives a restart

Keep the original files. The app uses a fresh
collection on synthetic `ipi-virtual-lab-1` for each rehearsal. The
[local runner](../../ipi-ecosystem-integration/tests/nft-wallet/lab/)
receives the public mint message and signed transfers. It instantiates
the pinned V2 Wasm, executes the mint as the synthetic issuer and replays
each transfer, checking the owner and sequence after every step. Closing
it discards all contract state. Separate mint documents can
reuse IDs. A successful check establishes neither global uniqueness nor
current ownership on a deployed chain. A rehearsal error leaves the saved
files available for rechecking.

Wallet stores the signed transfer records in the Electron profile under
`ipi-wallet-virtual-lab/virtual-history/<sha256 of mint.json>/`, normally
inside `~/.config` on Linux. Only public proofs and checksums enter this
directory. They can still link addresses and token IDs. Each record is
published without replacing a previous one. Back up the entire history
directory while the lab is closed, together with the original packages
and encrypted cards. Protect these backups and keep passwords separate.

An identical package copy in the same profile shares the same history.
A different profile starts with the initial owner unless the history is
restored too. The checks detect altered records and missing intermediate
steps. They cannot detect complete removal of the latest records or
rollback of a profile. No global ownership registry exists in this lab.

On reopening a package with zero records, **Brak historii w tym profilu**
means that only the original issuance is available. If transfers are
expected, stop before signing. With both instances closed, restore a
trusted copy of the complete `virtual-history` directory to a fresh lab
profile. Keep directory permissions at 0700 and file permissions at 0600,
owned by the Linux user running the lab. Reopen with the last known
owner's card. Check the addresses and transfer count before continuing.
Never overwrite or combine divergent histories.

The binding includes the chain and collection. This package cannot be
redirected to a live contract. An actual deployment would need its own
authorized issuer and new proof. A software object can be copied. It
represents no physical chip and belongs in a dedicated collection.

## Portable backup and manual synchronization

The contract profile adds **Kopie**. Use **Kopia karty** to copy the
authenticated encrypted card into a new private file. The copy has the
same address, password and authority. It is not a second controller.

Use **Pełna kopia NFT** with the current owner's card and object password.
The `.ipibackup` file contains the encrypted object key, original artwork,
metadata, mint and signed records. Only the key is encrypted. Keep it
private. It excludes card keys, card names, local paths and passwords.

Use **Eksportuj historię NFT** for a second device already holding the
identical package. A past owner can export an update after sending an
item. The `.ipisync` file contains public proofs and checksums, no key
or artwork. It exposes participant addresses. Use **Wczytaj kopię lub
historię** to review the owner, token and counts before importing.
Confirm within three minutes with the NFT password. A full restore
creates a new directory. A history import extends the local record
without changing the original files. The app refuses older and divergent
data. If interrupted during import, review the same file again. A verified
prefix may be visible even when the import was not fully completed.

## Several cards for one owner

The separate **Vault** tab replays signed membership operations on the
pinned V2 Wasm in a temporary local VM. Create a group, invite a public
address, switch to its card and accept the invitation. A card file picked
as an address hint is unauthenticated until its holder signs. Compare
the address before inviting. Each active card has equal authority,
including removal of another member. A group must retain at least one.

Use `.ipivault` to carry the signed group log to another device. Export
after each change, including acceptance, and use **Wczytaj grupę** on
the other device. Compare the SHA-256 with the export on the other
screen, check the selected card's role and inspect the operations after
the common prefix. Choosing a file leaves the profile unchanged. Import
requires a separate one-use confirmation bound to the reviewed file,
local history and open card. Joining still requires a signature.
Earlier snapshots cannot replace newer local actions.
Conflicting branches are rejected. The lab accepts 64 groups per profile,
64 operations per group including creation, and 32 pending invitations
per issuing card. The review identifies the signer of the most recent
outstanding invitation to the accepting card. The count shown to members
covers their own outstanding offers. With one history position left,
Wallet allows acceptance and cancellation but refuses a new invitation.
Another action may consume that position. Existing 64-action documents
remain readable. Snapshots expose public membership and action history.
They carry no keys. The profile uses the same local `virtual-history`
root for groups with separate group-specific records.

Files do not synchronize automatically. Only an updated device knows
about a revocation. Coordinate one writer at a time. The lab exercises
membership with simulated contract-info responses and has no balances.
NFT packages above remain personal. The separate Finance Wallet uses
[verified on-chain membership](SHARED-WALLET.md) and shared custody.
See [the Polish pilot guide](PILOT-PL.md) for a step-by-step rehearsal.

## Build and test

Use Node 24, installed locked Wallet dependencies including Electron and
the adjacent `ipi-nft-studio` checkout with its dependencies. The Linux
file layer uses `/proc/self/fd` and refuses symbolic links. Run
`npm run virtual` from Wallet for file generation and signature checks.
This mode reads local ownership history and cannot create transfers.
The root launcher's `--files-only` switch selects this same mode.

The contract profile (`IPI_VIRTUAL_CONTRACT=1`) also uses the neighboring
Integration, NFT, Wallet Multicards and Tokenomy sources, the pinned
NFT and Vault V2 Wasm artifacts and a cached
Go 1.26.11 toolchain and modules on Linux amd64 with CGO. The release
app and its IPC do not include the lab. For a desktop test with an
isolated display and no host network, install Bubblewrap and Xvfb or set
`XVFB` to an Xvfb executable. Run these checks from Wallet.

```bash
npm run check
npm test
npm run test:pilot
npm run package:pilot
```

The Electron test substitutes only the file dialogs and uses disposable
credentials. It writes screenshots of synthetic data under
`out/virtual-screens/`. The [native tests](../../ipi-ecosystem-integration/tests/nft-wallet/README.md#encrypted-virtual-cards)
cover account-signed transactions, object transfers, IPI Digital and
Vault V2 using additional disposable accounts on an in-memory chain.
The Linux archive includes Electron, the local runner and pinned VM.
Packaging re-extracts it and tests both profiles without a host network.
The archive is unsigned and intended for local acceptance testing.

### Export checks on Linux

Wallet writes a private staging file for each card, full backup, group or
history export. It syncs the bytes, reads them back, links the complete file under
the selected name without replacement, syncs the parent and checks the
published bytes. Package members also pass readback before the directory
is reported as saved. Use storage with hard links and directory sync.
A late error can leave the destination present. Keep the original and
verify the copy before relying on it. A power loss can leave a private
`.stage-*` file. Treat it as sensitive and keep it out of shared folders.
Readback detects immediate discrepancies. Repeat the restore exercise on
independent media to check durability.
