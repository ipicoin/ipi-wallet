# XRP Ledger

Wallet uses the compressed public key from the Ethereum card profile to
derive an [XRP classic address](https://xrpl.org/docs/concepts/accounts/addresses).
The address starts with `r`. Derivation is local. The key stays on the
card and is shared with the other networks using this profile. An observer
can link accounts once the public key appears on the ledger. An address
alone does not activate or fund the account.

## Supported payment

Both accounts must already exist on XRPL mainnet. Use the recipient's
classic address and check the [destination tag](https://xrpl.org/docs/concepts/transactions/source-and-destination-tags)
with the recipient. An exchange may need that tag to credit the right
customer even if the ledger permits an omitted tag. Zero is a valid tag
and differs from leaving it blank. A tag must be an unsigned integer through
4294967295. Wallet does not accept a combined X-address.

Only [direct XRP payments](https://xrpl.org/docs/references/protocol/transactions/types/payment)
with a single master-key signature are supported. One XRP is 1,000,000
drops. The sender must retain the [base reserve and owner reserves](https://xrpl.org/docs/concepts/accounts/reserves)
after paying the amount and fee. The balance view can include reserved
funds. Sponsored reserves, multisigning, tickets, issued tokens, paths,
partial payments and account activation are outside this flow.

Real signing requires both `IPI_WALLET_MAINNET_SEND=1` and
`IPI_WALLET_NATIVE_SEND=1` at process launch and explicit review with the
matching card. Both switches default to off. This is a laboratory build.

## Network and review checks

The [payment builder](../electron/native-xrp.ts) queries the public
`s1.ripple.com:51234` HTTPS API. A preview discloses the sender and
recipient addresses to the provider. The provider can associate them
with the user's IP address and can misreport ledger data.

1. [Server state](https://xrpl.org/docs/references/http-websocket-apis/public-api-methods/server-info-methods/server_state)
   must indicate mainnet, full synchronization and a recent validated
   ledger. Wallet reads fee and reserve figures in drops. The
   [open ledger fee](https://xrpl.org/docs/references/http-websocket-apis/public-api-methods/server-info-methods/fee)
   must fit the Wallet limit of 1,000 drops.
2. [Account information](https://xrpl.org/docs/references/http-websocket-apis/public-api-methods/account-methods/account_info)
   for both parties must match the validated ledger hash and index.
   Wallet checks the sender's open-ledger state and transaction queue,
   rejects a disabled master key and honors destination-tag requirements,
   deposit authorization and the advisory disallow-XRP flag.
3. Before signing, Wallet repeats the checks. The account sequence, reserve
   and fee must match the review. The [last eligible ledger](https://xrpl.org/docs/concepts/transactions/reliable-transaction-submission)
   is 30 ledgers after the reviewed checkpoint. Network progress may
   invalidate a review before the desktop timer expires.
4. The builder uses the [canonical binary layout](https://xrpl.org/docs/references/protocol/binary-format)
   and [SHA-512Half prefixes](https://xrpl.org/docs/references/protocol/data-types/basic-data-types)
   for signing and computing the transaction ID. Mainnet omits the
   [NetworkID field](https://xrpl.org/docs/references/protocol/transactions/common-fields#networkid-field).
   Only the locally verified low-S signature enters the signed transaction.

[Submit](https://xrpl.org/docs/references/http-websocket-apis/public-api-methods/transaction-methods/submit)
receives a signed blob once. Even a matching preliminary success can fail
to settle. Save the transaction ID and verify the outcome on a validated
ledger before considering any retry. The in-memory sequence guard clears
when the session ends.

## Offline verification

Run `node_modules/.bin/vitest run electron/native-xrp.test.ts` from the
Wallet directory. The fixed vectors use `ripple-binary-codec` 2.11.1 and
`ripple-keypairs` 3.1.0 as independent references for classic addresses,
digests, canonical blobs and transaction IDs with the tag omitted, zero
or at its upper bound. These libraries are unnecessary at runtime.
