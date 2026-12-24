# TRON Mainnet

Choose TRON under **Overview → Add account**. The card view derives a TRX
address from the Ethereum profile's public key. The [TRON address](https://developers.tron.network/docs/account)
uses the last 20 bytes of Keccak-256 of the uncompressed public key
coordinates, prefixed with `41` and encoded with Base58Check. Anyone can
link this address to the corresponding Ethereum account. Both depend on
one card key. The external address view can only check balances.

The [native transfer builder](../electron/native-tron.ts) supports one
TRX payment between existing ordinary accounts. One TRX equals 1,000,000
sun. Check your recipient's requirements independently. Wallet cannot
activate accounts, include a memo, send TRC-10 or TRC-20 tokens, or call
smart contracts. Both `IPI_WALLET_MAINNET_SEND=1` and
`IPI_WALLET_NATIVE_SEND=1` are required for signing. Leave both disabled
for local tests.

## Review and signing

1. Wallet checks the [complete mainnet genesis ID](https://github.com/tronprotocol/tips/blob/master/tip-474.md)
   before transmitting any account address to the transfer provider. It
   checks the latest block time and the [solidified reference block](https://developers.tron.network/reference/getblock-2).
   It reconstructs both block IDs from the protobuf headers and fetches
   the same reference height again before signing.
2. Both the latest and solidified [account records](https://developers.tron.network/reference/account-getaccount)
   must identify the exact addresses as ordinary accounts. The sender
   must have [owner and active permissions](https://developers.tron.network/docs/multi-signature)
   with just the card address, weight 1 and threshold 1. Only the owner
   permission signs. Missing records, unsupported configurations and
   integers outside safe JavaScript precision stop the review.
3. The wallet builds a single [TransferContract](https://github.com/tronprotocol/protocol/blob/master/core/contract/balance_contract.proto)
   and the [protobuf envelope](https://github.com/tronprotocol/protocol/blob/master/core/Tron.proto)
   locally. The solidified block provides the [TAPOS reference](https://developers.tron.network/docs/tron-protocol-transaction).
   Transaction expiry is 120 seconds after the latest block timestamp.
   The review closes at least 30 seconds before that deadline.
4. The wallet hashes serialized raw data with SHA-256, verifies the
   card signature and recovers its public key. The signature contains
   32-byte r, 32-byte low-S s and one recovery parity byte. A single
   [broadcast](https://developers.tron.network/reference/broadcasthex)
   must return success and the exact local transaction ID. An ambiguous
   response may follow inclusion. Check the transaction independently.

TRON lacks a per-account nonce for ordinary transfers. Changing the block
reference can give an identical payment a new ID. Wallet blocks another
payment of the same amount to the same recipient from the same address
after submission during that card session. Changing cards or restarting
clears this guard.

## Costs and provider visibility

Wallet reserves enough TRX to pay for every [Bandwidth unit](https://developers.tron.network/docs/bandwidth-and-energy)
even if the account has free resources. The estimate uses the signed
protobuf size plus 64 bytes, multiplied by the current
[`getTransactionFee` price](https://developers.tron.network/reference/wallet-getchainparameters).
Wallet rejects quotes above 0.3 TRX, price changes before signing and
insufficient balances in either view. Native TRX transfers have no
protocol-level fee cap. Free bandwidth can reduce the actual charge,
and chain parameters can change before inclusion.

[PublicNode](https://tron.publicnode.com/) receives the sender and recipient
during review and revalidation at `https://tron-rpc.publicnode.com`.
Broadcast discloses the signed transaction. The separate balance check
uses `https://tron-evm-rpc.publicnode.com`. A provider can link addresses
and IP information. Header checks detect inconsistent replies. A dishonest
provider could still fabricate chain state.

The [offline tests](../electron/native-tron.test.ts) compare a synthetic
payment to TronWeb 6.5.2 serialization, transaction ID and signature.
TronWeb was used separately to generate the fixture. The app has no
TronWeb dependency. These tests establish no live settlement guarantee.
