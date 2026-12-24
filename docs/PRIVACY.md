# Network privacy

Balance and transaction queries disclose wallet addresses and timing to the
configured IPI REST/Comet/EVM, Ethereum and Bitcoin providers. Overrides must be
HTTPS URLs without embedded credentials. The application does not send private
keys or passwords to these endpoints.

By default, outgoing IPI and Checkout history lives in process memory.
It remains visible to anyone using that session after a lock or card removal.
Switching card identities, logging out or quitting discards the list. A status
check sends the transaction hash to the configured IPI REST endpoint. **Copy
hash** places it on the system clipboard, where it may outlive the session.

## Networks and tokens

**Overview** saves the networks and tokens you add in local storage under
a hash of the current public IPI address. The records contain network IDs,
token contract addresses and optional display symbols for custom tokens.
Anyone with access to the profile can read them and match a known IPI
address to its list. They survive logout. Hiding all additional rows removes
the stored list. Different app profiles and launch modes can have separate
storage on the same computer.

**Transfer account list** exports an unencrypted JSON file containing
network and contract identifiers and a fingerprint of the IPI address.
The fingerprint helps detect a different card. It cannot authenticate the
file. Check every contract before merging. Imports preserve existing rows
and cannot enable signing, change a provider or trigger a balance request.
The file contains no keys, credentials, wallet addresses or balances.

Browsing and searching the asset catalogue happens locally. The existing
IPI, Ethereum and Bitcoin refreshes continue separately. **Check balance**
contacts the selected [EVM provider](EVM-NETWORKS.md), Bitcoin provider or
[public address provider](WATCH-NETWORKS.md). That service can see the public address,
time, IP address and any queried contract. EVM addresses repeat across
chains. Providers can link those accounts or associate a watch address
with your other requests, regardless of who controls it.

The Ethereum public key also yields the XRP, TRX, LTC, DASH and
[Cosmos SDK](COSMOS-NETWORKS.md) card addresses. The Bitcoin key yields DOGE.
A TRON address reveals the Ethereum address bytes. The supported Cosmos
SDK address formats encode the same 20 bytes under different prefixes.
A public address on one of these chains can reveal the others. Wallet generates address QR codes
locally. **Copy address** places the public address on the system clipboard,
which may retain it after logout. **Check SPL tokens** discloses the
Solana owner to the provider for both token programs.

**Recent checks** keeps up to 20 results, including public addresses,
while the account picker is open. **Clear all** removes the list. Closing
the picker discards these snapshots. An added row can still display its last
checked balance until you leave or reload Overview or change cards.
These results and custom contracts stay out
of contacts and the encrypted recovery file. The wallet does not control
provider logs. Never enter private keys or recovery words into any address
field.

## My NFTs

Opening [My NFTs](../README.md#my-nfts), changing pages or refreshing sends
requests to the configured IPI Digital REST provider. After the collection
checks pass, that provider can link the public IPI address to token IDs and
query times. The wallet relies on the provider for current ownership. It
does not contact artwork hosts. Use the loopback HTTP option only with a
trusted local tunnel.

## Optional encrypted recovery

With recovery enabled, Wallet also saves pending IPI hashes, addresses,
amounts, reviewed fees and attempt times. For pending or unverified Checkout
purchases it retains the signed terms needed for comparison, including the
product list, merchant, terminal and card proof identifiers, plus the first
observed inclusion height if available. The file excludes passwords,
credentials, signing sessions, terminal signatures and signed transaction
bytes. Mainnet, Vault, contacts and incoming payments are outside this file.

A file under **payment-recovery** in Electron user data belongs to one chain
and account. Its filename is a hash of the scope. Someone who knows an
address can test whether a filename matches it. File size, record count
and expiry times are visible. Wallet uses the desktop keyring. Processes
with access to that keyring or control of the desktop can compromise privacy.
An attacker with write access could remove or roll back saved data.

A final result removes its saved row. Unresolved copies expire after
30 periods of 24 hours from the attempt according to the host clock.
Status checks never extend this deadline. Wallet cleans inactive accounts
too, at startup, on resume and while running. While the app is closed or
the disk is inaccessible, cleanup must wait. A damaged file may need manual
deletion. Turning recovery off deletes the account file. Deletion does
not erase backups, public records, or current in-memory session history.

## Providers and contacts

Opening incoming payments sends an address filter and page number to the
IPI REST provider. Checkout verification looks up merchant, terminal, product
and replay identifiers before signing. EVM fee previews disclose the sender
and intended recipient to the RPC provider. Gas estimation and token
simulation can also disclose the amount and contract. Bitcoin previews disclose the
sender, candidate transaction ID and input index to the Esplora provider.
Providers can associate lookups with the device's network address.

[XRP](XRP.md) and [TRON](TRON.md) previews disclose both parties to their
respective providers. [Cosmos SDK](COSMOS-NETWORKS.md) simulation sends
both addresses, the public key, amount, fee and any memo to the REST provider
before signing. Never put sensitive information in a memo. [Litecoin and
Dogecoin](LTC-DOGE.md) and [Dash](DASH.md) previews disclose the sender
and funding details to BlockCypher. Submission sends
the signed transaction to the provider. The optional BlockCypher token
goes in the HTTPS query string only for submission and can appear in
provider logs. Keep it private.

**On card** stores up to 200 encrypted names and addresses in a separate
applet. Opening the book brings decrypted entries into Wallet memory. The
card contacts code writes no local address book, recovery file or network
request. The 30-day payment recovery limit does not expire card contacts.
A contact reader can observe the public card identity, book metadata,
activity and encrypted records. First setup additionally sends the book
authentication key through the reader. Use a trusted desktop and reader
without APDU logging. See the [security limits](THREAT-MODEL.md#card-contacts).

**Send** copies the chosen destination into the payment form. That address
can then appear in network queries, payment history, recovery data and public
transactions. Removing a card contact cannot erase those records. Removal
hides the entry and frees its slot. Old encrypted bytes can remain on the card.

**Local** saves contacts as unencrypted JSON in its Electron user-data directory,
under `contacts/<sha256(ipi-address)>.json`. Files use mode 0600. A separate
file per account prevents accidental mixing in the UI. Other processes with
access to the desktop account can read or edit these files. Card removal
leaves local contacts visible in the view-only session. Logout leaves the address
book on disk. QR images are decoded locally. Mainnet receipts
are kept in memory for the card session.

Vault payments use five public, zero-retention relay contracts in randomized
order. This keeps the vault from being the immediate bank sender displayed by a
basic merchant receiver, but it does not hide the route from the chain. The
vault, active controller, amount, recipient and every hop are deliberately
recoverable from public transaction events. Anyone with explorer or REST access
can trace them; the **Deanonimizer** tab in `ipi-pokedex` automates that public
analysis.

Vault address and balance are hidden in the UI while IPI is locked. The locally
remembered association is not encrypted against someone who already controls
the desktop account or process. Logout clears process memory and closes the
application; it does not erase public chain history or the remembered vault.

For stronger privacy, operate organization-controlled endpoints and set the
documented environment overrides. Do not attach card analysis logs, addresses
or derived credentials to public issues.
