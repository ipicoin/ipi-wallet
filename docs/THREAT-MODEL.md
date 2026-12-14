# Threat model

## Protected assets

- encrypted card contacts and their separate access credential
- private keys and password-derived card credentials;
- the exact Cosmos `SignDoc` approved by the user;
- card AID/profile selection and chain identity;
- IPI Card Vault membership, invitations and immutable code identity;
- Payment Relay code identity, vault binding, exact five-hop route and amount;
- release artifacts and update provenance.

## Trust boundaries and controls

The renderer is untrusted. It has no Node access, uses a fixed preload API and
all IPC calls require the top-level trusted origin. The main process validates
types, endpoints, response sizes, chain identity and transaction fields. A
review produces an opaque, expiring identifier bound to an immutable `SignDoc`.

For shared accounts, the locally remembered contract address is untrusted. The
main process accepts only the configured Card Vault code ID with no migration
administrator, then rechecks active membership or invitation immediately before
signing. Invitation acceptance proves control of the invited card address.

The vault deliberately uses one-of-N authority. Adding cards increases the
number of independent authorization paths: any active card with valid password
access can transfer all vault funds and invite or remove cards. Losing a locked
card alone does not authorize an attacker, but the card should be removed from
membership when practical. The vault normally sponsors CosmWasm execution
through equal fee grants. An
invited controller receives only a bounded acceptance allowance; active member
allowances are revoked atomically when membership is removed. If sponsorship
is unavailable, the controller must pay the fee itself.

Every relay address remembered by the renderer is untrusted. Before setup or
payment, the main process requires the configured relay code ID, no admin, the
expected vault, five unique contracts and slots `0..4`. The first relay enforces
four remaining unique relay slots. Relays retain no portion of a successful
payment. This system does not defend against public-chain analysis and must not
be represented as anonymity or transaction confidentiality.

The signing credential is held in a zeroable main-process buffer for at most two
minutes and one signing attempt. It is cleared on use, lock, window blur, screen
lock, suspend, confirmed card removal and application quit. Mainnet and
checkout approvals use a separate credential for each attempt. The host
derives it for the reviewed profile and clears the main-process signing
buffer after the operation. JS strings cannot be guaranteed to be erased.

The main process builds the transaction and computes its digest. IPC exposes
only review and execution calls. Terminal signatures are checked against the
configured node's active terminal record. A compromised node can misreport
ownership, balances, fee estimates and settlement. No local light client
verifies the chain. For limitations see [payment checks](PAYMENTS.md).

EVM reviews bind the numeric chain ID, sender, nonce, recipient, amount,
contract and fee parameters. The Ethereum key is shared across EVM networks.
A compromise affects every asset secured by that key. Network identity
checks catch misconfiguration. A dishonest RPC can fabricate even a
successful simulation. A contract may be upgraded, paused, charge transfer
fees or behave differently at execution. A preset is a bundled address and
precision, without guarantees about the issuer or value. A custom token
cannot authorize a transaction. The renderer can request checks of public
addresses on known networks, so a compromised renderer could disclose
addresses to multiple providers.

The Ethereum key also controls XRP, TRX, LTC, DASH and the supported
Cosmos SDK accounts. DOGE shares the Bitcoin key. A compromised profile exposes all its networks. BTC and LTC use
different keys because their supported SegWit signing formats overlap
and omit a chain ID. DOGE and DASH use legacy scripts on separate keys.
Their digests also omit the chain ID. An authenticated card signature
alone does not identify a network. Wallet verifies each
funding outpoint against the transaction bytes. Providers still control
the reported spend state and account data. Check [XRP tags](XRP.md)
independently and allow for changes in [TRON bandwidth costs](TRON.md).

[Cosmos SDK](COSMOS-NETWORKS.md) reviews bind the chain ID, account number,
sequence, recipient, amount, memo, fee and timeout height. The provider can
lie about the current height, spendable balance or simulation result. A wrong
chain ID or changed account state stops signing. Verify the network and exact
memo with the recipient independently. Simulation discloses the memo, even
if the user cancels the payment.

The card remains the key boundary, but it has no trusted display. A fully
compromised host can misrepresent intent before signing; independent review,
transaction policy and a future trusted confirmation device are required for
material-value use.

## Card contacts

Use only a trusted workstation, contact reader and separately reviewed applet.
First setup checks the IPI Card Password in Wallet. The Contacts applet has
no direct link to the IPI signer. Its factory state accepts a one-time owner
identifier and authentication key from the first contact client. An attacker
with physical access before setup can claim or disable the book. Protect the
card through enrollment. Investigate an unexpected active book before entering
passwords.

The setup APDU carries the derived authentication key directly. A hostile
reader could change or delete records and collect material for offline password
guessing. Subsequent exchanges authenticate challenges, revisions, slot choices
and responses. Captured exchanges can still be used to test password guesses
offline. Use a strong, unique Contacts Password and disable APDU tracing.
The on-card counter blocks the book after ten consecutive bad proofs. Physical
access also permits deliberate lockout. Neither the Card Password nor Recovery
Password resets the contacts credential.

The host encrypts each record with a separate key and checks its authentication
tag before display. The card wraps the resulting encrypted record with an
internal key. The design trusts the card for freshness and storage integrity.
It cannot detect a rollback of the entire card state. A compromised renderer,
desktop or reader remains a risk. Names, addresses and password input are
visible to the running application. Clearing buffers and dropping the session
cannot guarantee erasure of JS strings, swap or crash dumps. A write already
sent when the wallet locks may complete. Reopen the book before repeating it.
No automatic retry, plaintext fallback or migration occurs.
