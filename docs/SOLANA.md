# Solana public balances

Use only the **public owner address** for token discovery. An on-chain
[Solana address](https://solana.com/developers/docs/core/accounts/account-structure)
is 32 bytes encoded in Base58. This format has no checksum. Some secrets can
also look like a valid address. Never enter private keys or recovery words.

Wallet can observe SOL and token balances without holding a Solana key.
[Solana transaction signatures](https://solana.com/developers/docs/core/transactions)
require Ed25519. The current IPI payment profiles sign with secp256k1 ECDSA.
This reader cannot create a Solana key, authorize a payment or recover funds.

## Token discovery

The [reader](../electron/solana-tokens.ts) first checks the mainnet
[genesis hash](https://solana.com/developers/docs/rpc/http/getgenesishash).
It queries the public `api.mainnet.solana.com` provider using
[getTokenAccountsByOwner](https://solana.com/developers/docs/rpc/http/gettokenaccountsbyowner)
for both [token programs](https://solana.com/developers/docs/payments/how-payments-work).

| Program | Required owner of the token account on chain |
| --- | --- |
| SPL | `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` |
| Token-2022 | `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` |

Both requests use finalized data. The snapshots may come from different
slots. The RPC provider sees the owner address, IP address and lookup time.
A correct genesis response cannot guarantee an honest or complete listing.

## How to read the results

- The mint address identifies a token. Verify that address with the issuer.
  Anyone can send unsolicited tokens. A balance gives no assurance of
  legitimacy, market value or transferability.
- Each positive public balance sums the integer amounts from the owner's
  token accounts for one mint. This includes [frozen accounts](https://solana.com/developers/docs/tokens/basics/freeze-account)
  and can include wrapped SOL or collectible tokens. The native SOL balance
  is separate.
- Wallet uses mint decimals without floating-point rounding. It ignores
  provider prices, symbols, rounded UI amounts and
  [Token-2022 UI multipliers](https://solana.com/developers/docs/tokens/extensions/scaled-ui-amount/integration-guide).
  Other apps may show a different adjusted quantity. Confidential balances
  are outside this reader.
- Wallet rejects duplicate account IDs, inconsistent mint data, unparsed
  account records, overflows and responses exceeding 256 accounts across
  both programs. The shared network limit is 1 MiB per response. A failed
  query leaves the result unavailable.

Run `node_modules/.bin/vitest run electron/solana-tokens.test.ts` from the
Wallet directory to verify the reader offline with synthetic RPC data.
