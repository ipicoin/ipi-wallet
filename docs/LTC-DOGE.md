# Litecoin and Dogecoin card transfers

An initialized card provides these two public addresses without replacing a
key or provisioning an applet. Use the same card and profile to sign. A
balance lookup for a different public address gives no spending authority.

| Mainnet | Card key | Sender, recipient and change | Minimum output | Fee policy |
| --- | --- | --- | ---: | --- |
| [Litecoin](https://github.com/litecoin-project/litecoin/blob/master/src/chainparams.cpp) | Ethereum profile | Native SegWit P2WPKH, lowercase `ltc1q…` | 0.00003 LTC | 1–100 litoshi per virtual byte |
| [Dogecoin](https://github.com/dogecoin/dogecoin/blob/master/src/chainparams.cpp) | Bitcoin profile | Legacy P2PKH, Base58Check version 30, `D…` | 0.01 DOGE | 1,000 koinu per byte |

The [profile mapping](../electron/native-coins.ts) keeps Bitcoin and
Litecoin P2WPKH scripts on separate keys. Dogecoin uses the Bitcoin key
with a different script type. Key reuse still allows observers to link
addresses across chains. A compromised key affects every account it
controls. Neither legacy nor SegWit v0 signatures include a chain ID.
Verify the selected network and funding transaction independently.
The app validates provider responses but does not verify block proofs.

## Reviewing the payment

Use one confirmed, ordinary funding output. The [builder](../electron/native-utxo.ts)
chooses the smallest sufficient output among those returned on the provider's
first page. Combining outputs, coinbase funds, unconfirmed change and
Litecoin MWEB transactions are unsupported. Both assets use eight decimals.
A balance can exceed the amount available to this single-input flow.

Wallet verifies the genesis hash, network name, sender address and reported
spend state. It parses the complete funding transaction and checks the
transaction ID, output index, script and value against the selected coin.
The spend must pay the reviewed recipient. Any change goes back to the
same card address. The review shows the funding outpoint, rate, size
budget, change and exact fee. Insufficient change blocks the plan.
If the input equals the amount plus the single-output fee, Wallet omits
change. Before signing, Wallet repeats the checks and rejects a different
funding output or an increased fee rate.

- Litecoin uses [BIP-143](https://bips.dev/143/) with `SIGHASH_ALL`.
  The medium per-kilobyte quote is divided by 1,000 and rounded up.
  Wallet budgets 110 or 141 virtual bytes for one or two outputs.
- Dogecoin uses [legacy SIGHASH_ALL](https://github.com/dogecoin/dogecoin/blob/master/src/script/interpreter.cpp).
  The fixed rate follows [Dogecoin Core's fee recommendation](https://github.com/dogecoin/dogecoin/blob/master/doc/fee-recommendation.md).
  Wallet budgets 192 or 226 bytes. Its minimum output avoids the soft
  dust surcharge. The legacy signature omits the input value, so validating
  the raw funding transaction is essential to calculating the debit.

## Provider, privacy and signing

Wallet uses [BlockCypher](https://www.blockcypher.com/dev/bitcoin/) for
both chains. Read requests disclose the sender, funding transaction ID,
selected output and client IP. No provider token is needed to preview.
The service can restrict requests or lack data for an address or script
type. In that case the review stops.

The default mode is preview only. In addition to a connected supported
card, successful review and fresh password approval, the desktop process
requires both `IPI_WALLET_MAINNET_SEND=1` and `IPI_WALLET_NATIVE_SEND=1`
and a provider token in `IPI_WALLET_BLOCKCYPHER_TOKEN`. Wallet accepts
16–128 ASCII letters and digits for the token. This is a provider credential.
Do not place card passwords, private keys or recovery secrets there.

BlockCypher receives the token as an HTTPS query parameter on the single
broadcast request. Keep the environment and provider logs private.
The app computes the signed transaction ID locally. An acknowledgement
does not establish confirmation. An uncertain submission may still have
reached the network. Check the original ID before attempting another
payment. The guard against resubmitting the same outpoint is session-only.

The [offline tests](../electron/native-utxo.test.ts) compare both signing
digests with a separate wire encoder and the final bytes with direct
library signing. They use synthetic payments, mocked network replies and a
dummy provider token. They do not establish live acceptance.
