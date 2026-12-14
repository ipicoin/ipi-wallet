# Payment formats and checks

## IPI Testnet QR

**Receive on card** produces a bare bech32 IPI address, or a request with
an explicit testnet and a positive display amount of at most 18 decimals.

```text
ipi:<address>?chain=ipi-testnet-1&amount=<decimal IPI>
```

A plain request has no merchant authentication. The renderer fills the form,
then the main process validates the recipient, amount, balance and network
during review. No QR can select a signing digest, node URL or RPC method.
Wallet accepts scanner text and PNG, JPEG or WebP files up to 8 MB each.
It does not request access to a camera.

## Checkout V2 transport

The native payload is the JSON message for
`/ipi.checkout.v1.MsgExecuteCheckoutV2`, with the exact snake_case field
names in `electron/checkout-types.ts`. The terminal must sign the canonical
request for the intended buyer. The input must exclude all wrapper fields,
account keys, fees and signatures from a Cosmos SignDoc. Amounts are decimal
strings in aipi. The card counter is a uint64 decimal string or an integer
token. The parser preserves the original integer lexeme.

Wallet accepts the message JSON directly or in the following **Wallet-local**
transport. There is no assumption that a deployed terminal uses these QR
wrappers. Let E be the UTF-8 message encoded as unpadded base64url.

```text
IPIQR3:<E>
IPIQR3:<sha256-of-E>:<index>/<count>:<chunk>
```

The first form holds a whole request. For multipart transport, split E into
2–128 nonempty chunks of at most 2048 characters. Use one-based decimal
indices and the same lowercase hex SHA-256 of E's ASCII bytes on every part.
Wallet accepts any part order and identical repeated parts while assembling.
Mixed sets, conflicting parts and checksum mismatches fail. The assembled
JSON size limit is 131072 bytes. The checksum detects mixing. The terminal
signature authenticates the request.

Wallet checks the chain ID, buyer, merchant, product totals, validity window,
request hash, active terminal public key, signature and five replay fields.
It reads current product owners and transferability from the checkout module.
The keeper enforces the highest card read counter during settlement. Wallet
cannot query that value independently. The main process rebuilds the exact
SignDoc immediately before approval and rejects a changed sequence, account,
owner or expired request. The gas budget starts at 200000 with 50000 per
additional product. The price follows the configured IPI transfer fee per gas.

**Check settlement** queries a checkout ID known to this card, including a
pending purchase restored from [encrypted recovery](PRIVACY.md). Success requires
matching transaction hash, code, height, payment and ownership events and
the module's SETTLED record. An unavailable index or differing evidence
leaves a pending or unverified receipt. Keep the hash and avoid paying again
until the status is known. The original signed terms remain necessary even
after the terminal request expires. The first successful inclusion height
stays pinned across checks and restarts. A session holds up to 100 checkout
attempts, including restored entries.

## ETH and BTC boundaries

A review expires after 90 seconds. Signing requires an explicit process opt-in,
a matching connected recovery-enabled profile and a fresh Card Password
approval. The main process checks the network and spend state again, calls
the card for one digest, verifies the DER signature locally and constructs
the final transaction. Changing cards or locking invalidates the plan.

- ETH uses [EIP-1559](https://eips.ethereum.org/EIPS/eip-1559) on chain 1.
  Both accounts must have empty code. The amount is native ETH, with empty
  data, 21000 gas, a maximum of 100 gwei per gas and 5 gwei priority. Pending
  nonces are rejected. Wallet derives the recovery bit by matching the sender.
- BTC uses [BIP-143](https://bips.dev/143/) with SIGHASH_ALL. It requires a
  mempool.space-compatible Esplora service and verifies the mainnet genesis
  hash, funding transaction ID, amount, script and unspent status. One
  confirmed P2WPKH input must cover the amount and fee. Change can only go
  to the same card. The wallet supports 1–100 sat/vB, a minimum output of
  546 sat and budgets 110 or 141 vbytes for one or two outputs.

The history holds up to 20 mainnet submissions in the current card session.
A successful RPC submission is an acknowledgement. Independently check the
locally calculated hash for confirmation. A timeout or mismatched response
is ambiguous. The wallet never retries POST and blocks reuse of the same
ETH nonce or BTC input during this session. Switching cards or restarting
clears this guard. Before retrying, verify the original result externally.
