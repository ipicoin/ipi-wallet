# Payment formats and checks

## IPI Finance QR

IPI receive requests specify `ipi-r1-finance-37905100-1`, including requests
without an amount. The optional amount is a positive decimal in IPI with up
to 18 decimal places.

```text
ipi:<address>?chain=ipi-r1-finance-37905100-1
ipi:<address>?chain=ipi-r1-finance-37905100-1&amount=<decimal IPI>
```

Personal IPI payments use a Cosmos bank transfer with 200,000 gas and
a fixed fee of 300,000,000,000,000 aipi (0.0003 IPI). Check an unresolved
payment by hash before preparing another one. An unavailable transaction
index leaves the outcome uncertain.

A plain request has no merchant authentication. The renderer fills the form,
then the main process validates the recipient, amount, balance and network
during review. No QR can select a signing digest, node URL or RPC method.
Wallet accepts scanner text and PNG, JPEG or WebP files up to 8 MB each.
It does not request access to a camera.

## Historical Checkout V2 transport

The following protocol describes the retired `ipi-testnet-1` integration
and its offline fixtures. The deployed Checkout keeper requires that chain
ID as well as equality with the executing chain. R1 Finance cannot settle
these requests. Wallet blocks terminal Checkout in both the user interface
and IPC. The native IPI QR format above remains available.

The native payload is the JSON message for
`/ipi.checkout.v1.MsgExecuteCheckoutV2`, with the exact snake_case field
names in `electron/checkout-types.ts`. The terminal must sign the canonical
request for the intended buyer. The input must exclude all wrapper fields,
account keys, fees and signatures from a Cosmos SignDoc. Amounts are decimal
strings in aipi. The card counter is a uint64 decimal string or an integer
token. The parser preserves the original integer lexeme.

Wallet accepts the message JSON directly or in the **IPIQR3** format produced
by the [Go lab adapter](../../ipi-tokenomy/lab/r1_native/chain/tools/checkoutqr/README.md).
Hardware terminal compatibility still needs a separate trial.
Let E be the UTF-8 message encoded as unpadded base64url.

```text
IPIQR3:<E>
IPIQR3:<sha256-of-E>:<index>/<count>:<chunk>
```

The first form holds a whole request. For multipart transport, split E into
2–128 nonempty chunks of at most 2048 characters. Use one-based decimal
indices and the same lowercase hex SHA-256 of E's ASCII bytes on every part.
Add up to 128 images at a time or paste one part per line. Wallet accepts
any order and ignores identical duplicates. It lists up to eight missing
indices at a time. If a selection mixes requests, contains conflicting
parts or fails the checksum, Wallet keeps only previously accepted parts.
Use **Clear** to start over. The assembled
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

## Mainnet payments

A review lasts at most 90 seconds. Signing requires an explicit process opt-in,
a matching connected recovery-enabled profile and a fresh Card Password
approval. The main process checks the network and spend state again, calls
the card for one digest, verifies the normalized signature locally and constructs
the final transaction. Changing cards or locking invalidates the plan.

All mainnet payments require `IPI_WALLET_MAINNET_SEND=1`. BTC and
native ETH on Ethereum need no additional switch. Other assets also
require their [launch settings](../.env.example).

| Transfers | Additional setting |
| --- | --- |
| Listed ERC-20s and other eligible EVM networks | `IPI_WALLET_MULTICHAIN_SEND=1` |
| XRP, TRX, LTC, DOGE and DASH | `IPI_WALLET_NATIVE_SEND=1`. The last three also require `IPI_WALLET_BLOCKCYPHER_TOKEN` to sign and submit. |
| Cosmos SDK bank payments | `IPI_WALLET_COSMOS_SEND=1` |

All switches default to off. The selector, sender, profile and credential
salt must agree at execution. The renderer cannot authorize an altcoin by
omitting the selector.

The [EVM fee table](EVM-NETWORKS.md#transfer-coverage) lists the 18
eligible networks, local gas caps, special account checks and supported
rollups. The [fee policy](../electron/evm-fees.ts) checks quotes for both
[EIP-1559](https://eips.ethereum.org/EIPS/eip-1559) and chain-bound
[legacy signatures](https://eips.ethereum.org/EIPS/eip-155).

- EVM requests check the chain ID before disclosing the sender. Both
  sender and recipient must have empty code at latest and pending state.
  Wallet excludes low addresses and the [Coreth precompile ranges](https://github.com/ava-labs/coreth/blob/master/precompile/modules/registerer.go)
  on Avalanche. Native transfers use empty data and 21,000 gas except on
  Arbitrum One and Etherlink, where gas also covers publication. Pending
  nonces are rejected. Wallet derives the recovery bit by matching the sender.
- [Listed ERC-20 transfers](TOKENS.md) have zero native value and fixed
  `transfer(address,uint256)` calldata. The contract, precision, balance
  and simulation are checked before review and again before signing.
  Only ABI true is accepted, with an empty response allowed for the
  [original Ethereum USDT contract](https://tether.to/en/supported-protocols/).
  A false return always blocks signing. The gas limit includes a 25%
  margin rounded up and cannot exceed 150,000 except under the
  [rollup limits](EVM-NETWORKS.md#fees-on-supported-rollups) for Arbitrum
  One and Etherlink. The native maximum is shown separately from the token amount.
- BTC uses [BIP-143](https://bips.dev/143/) with SIGHASH_ALL. It requires a
  mempool.space-compatible Esplora service and verifies the mainnet genesis
  hash, funding transaction ID, amount, script and unspent status. One
  confirmed P2WPKH input must cover the amount and fee. Change can only go
  to the same card. The wallet supports 1–100 sat/vB, a minimum output of
  546 sat and budgets 110 or 141 vbytes for one or two outputs.
- [LTC and DOGE](LTC-DOGE.md) and [DASH](DASH.md) verify one confirmed
  input. LTC uses native SegWit. DOGE and DASH use legacy P2PKH.
- [Cosmos SDK](COSMOS-NETWORKS.md) transfers use one native bank message.
  Check the chain ID and any public memo. A simulation estimates gas.
  Before signing, Wallet rechecks the chain, account number, sequence,
  balance, block height and gas. The transaction expires 60 blocks after
  the first observed height. The simulation includes the proposed memo.
- [XRP](XRP.md) binds both accounts, destination tag if present, sender
  sequence, fee, reserves and last eligible ledger to a direct Payment.
- [TRX](TRON.md) checks both accounts, sender permissions and a solidified
  reference block. The bandwidth estimate cannot cap the protocol fee.

The history holds up to 20 mainnet submissions in the current card session.
A successful RPC submission is an acknowledgement. Independently check the
locally calculated hash for confirmation. A timeout or mismatched response
is ambiguous. Wallet never retries submission. Within one session it blocks
reuse of an EVM nonce across assets on the same chain, a funding outpoint
across BTC, LTC, DOGE and DASH, an XRP account sequence or a Cosmos SDK
sequence on the same chain and account. For TRX it guards
against the same sender, recipient and amount. Switching cards or restarting
clears this guard. Before retrying, verify the original result externally.
