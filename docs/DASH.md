# Dash card transfers

Choose **Overview → Add account → Dash → My card** to display the Dash Mainnet
address, copy it or show its QR code. Wallet derives the address locally
from the Ethereum profile’s compressed secp256k1 public key. It uses
[Dash Mainnet’s Base58Check prefix 76](https://github.com/dashpay/dash/blob/master/src/chainparams.cpp)
for P2PKH addresses beginning with `X`. Reusing the key links activity
across networks. A key compromise affects every account on that profile.

## Review a payment

1. Confirm the recipient uses Dash Mainnet and a standard `X…` address.
   **Watch** checks an external address and grants no signing authority.
2. Enter the amount in DASH, up to eight decimal places. One DASH equals
   100,000,000 duffs. Each payment and any change must be at least
   3,000 duffs (0.00003 DASH) under Wallet policy.
3. Check the recipient, amount, fee, input and change. Wallet selects the
   smallest sufficient confirmed output on the first page returned by
   [BlockCypher](https://www.blockcypher.com/dev/bitcoin/). A displayed
   balance can span several outputs. This flow spends exactly one.
4. Any change returns to the same card address. An exact match for the
   payment plus the single-output fee produces no change. Wallet rejects
   a remainder below the minimum and requires another eligible input.

The [builder](../electron/native-utxo.ts) accepts a positive integer
`medium_fee_per_kb` up to 100,000 from the [Dash fee endpoint](https://api.blockcypher.com/v1/dash/main).
It rounds up to 1–100 duffs per byte and budgets 192 bytes for one output
or 226 for two. The review shows the exact fee. Actual inclusion depends
on [network demand and relay policy](https://docs.dash.org/en/stable/docs/core/guide/transactions-transaction-fees-and-change.html).

## Verification and limits

Wallet checks the genesis hash and `DASH.main` before requesting outputs.
It verifies the raw funding transaction ID, output index, ownership script
and value. Only ordinary [type 0 transactions](https://github.com/dashpay/dash/blob/master/src/primitives/transaction.h)
of versions 1–3 can fund the payment. Coinbase, witness and special Dash
transactions with additional payloads are unsupported.

Wallet builds a version 2, type 0 payment using legacy
[`SIGHASH_ALL`](https://github.com/dashpay/dash/blob/master/src/script/interpreter.cpp)
and [double SHA-256](https://github.com/dashpay/dash/blob/master/src/hash.h).
The signature covers the selected outpoint and all outputs. It omits the
input amount and chain ID. Before signing, Wallet repeats funding checks and
stops on an increased fee rate or changed outpoint. It trusts the provider
for chain state and confirmation status. It verifies no block proofs.

## Signing and privacy

Preview mode is the default. Signing requires a connected, recovery-enabled
card, password approval, `IPI_WALLET_MAINNET_SEND=1`,
`IPI_WALLET_NATIVE_SEND=1` and `IPI_WALLET_BLOCKCYPHER_TOKEN`. Keep the
provider token private. BlockCypher sees the address, funding transaction,
selected output and client IP. Submission also sends the token in the HTTPS
query and the signed transaction in the request body.

Verify the locally calculated transaction ID independently. An uncertain
submission may already have reached the network. The duplicate spending
guard lasts for this session only.

The [offline tests](../electron/native-utxo.test.ts) compare the digest with
an independent serializer and the signed bytes with library signing. They
use synthetic inputs and mocked replies. Live acceptance remains untested.
See [security limits](../SECURITY.md) before considering real funds.
