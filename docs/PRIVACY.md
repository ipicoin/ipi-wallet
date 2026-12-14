# Network privacy

Balance and transaction queries disclose wallet addresses and timing to the
configured IPI REST/Comet/EVM, Ethereum and Bitcoin providers. Overrides must be
HTTPS URLs without embedded credentials. The application does not send private
keys or passwords to these endpoints.

The personal transfer list lives in process memory for the active card identity.
It remains visible to anyone using that session after a lock or card removal.
Switching card identities, logging out or quitting discards the list. A status
check sends the transaction hash to the configured IPI REST endpoint. **Copy
hash** places it on the system clipboard, where it may outlive the session.

Opening incoming payments sends an address filter and page number to the
IPI REST provider. Checkout verification looks up merchant, terminal, product
and replay identifiers before signing. ETH fee previews disclose the sender
and intended recipient to the RPC provider. Bitcoin previews disclose the
sender, candidate transaction ID and input index to the Esplora provider.
Providers can associate lookups with the device's network address.

Wallet saves contacts as unencrypted JSON in its Electron user-data directory,
under `contacts/<sha256(ipi-address)>.json`. Files use mode 0600. A separate
file per account prevents accidental mixing in the UI. Other processes with
access to the desktop account can read or edit these files. Card removal
leaves contacts visible in the view-only session. Logout leaves the address
book on disk. QR images are decoded locally. Mainnet and checkout receipts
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
