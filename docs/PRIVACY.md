# Network privacy

Balance and transaction queries disclose addresses and timing to the chosen
providers. Native IPI uses the R1 Finance REST gateway. The default origin
`http://127.0.0.1:11317` requires a trusted local tunnel. Remote overrides
must use HTTPS. Ethereum and Bitcoin use separate providers. Wallet never
sends private keys or passwords to these providers.

By default, outgoing personal IPI history lives in process memory.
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
amounts, reviewed fees and attempt times. Older testnet recovery files can
include Checkout terms. They belong to the retired chain and cannot be
used to resume a Finance payment. The file excludes passwords, credentials,
signing sessions and signed transaction bytes. Mainnet, shared wallets,
contacts and incoming payments stay outside this file.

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
IPI REST provider. EVM fee previews disclose the sender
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

An IPI contact stores the destination address without a chain ID. Check it
on Finance even when it came from a previously used card or computer.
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

## Shared wallet records

[Card Vault V2](SHARED-WALLET.md) stores membership and controller actions
publicly on the chain. The local `shared-wallets/links.sqlite` database can
contain the vault address, transaction hash, timeout and invitee. The
directory also retains imported JSON and acknowledged transaction files.
Anyone with access to the profile can read this unencrypted data. Closing
the session leaves these records in place. See [shared wallet recovery](../rom/README.md#shared-wallet-recovery).

The configured REST operator sees the public card address in recent-wallet
searches during setup and wallet switching. The desktop also queries recent
transactions for digital token IDs when reading inventories, including the
overview check for earlier card assets. A wallet link QR reveals the public
vault address, network and version. QR image decoding runs locally.

The retired V1 vault and five-hop Payment Relay are unavailable on Finance.
Historical transfers remain traceable through public events, including the
vault, controller, recipient, amount and each relay address.

For stronger privacy, operate organization-controlled endpoints and set the
documented environment overrides. Do not attach card analysis logs, addresses
or derived credentials to public issues.
