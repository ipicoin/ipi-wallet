# Public address balances

The **Watch** filter opens external address mode. For [XRP](XRP.md),
[TRX](TRON.md), [LTC and DOGE](LTC-DOGE.md), [DASH](DASH.md) and the [supported Cosmos SDK
mainnets](COSMOS-NETWORKS.md), **My card** switches to the address derived
from your card. For [Solana](SOLANA.md), use
**Check SPL tokens** separately to look up token accounts by owner.

Select the network and enter a **public address only**. Never paste recovery
words, a seed or a secret key. A valid address format does not prove ownership.
For example, [Solana](https://solana.com/developers/docs/core/accounts/account-structure)
uses 32-byte Base58 addresses without a checksum. Both Ed25519 public keys
and program-derived addresses can be queried. A 32-byte secret encoded in
Base58 could also pass the format check.

These lookups cover one address and one native currency. They cannot create
a key, sign a transaction or recover a wallet. Totals can include reserves or
locked funds. The reader does not add up other addresses, tokens, delegations
or staking rewards. Some chains, such as Sei and Kava, also offer an EVM
interface. Adding figures across interfaces can count the same funds twice.

The [reader](../electron/watch-networks.ts) checks the selected network's
address format locally, then requests public chain metadata before sending
the address. The listed HTTPS provider can associate the address with your
IP and query time. The reader stores no local history. Providers can rate-limit
requests or return incomplete or incorrect information. A chain ID or genesis
check helps detect misconfiguration. It cannot verify a provider's honesty.
An unavailable balance or unknown account should never be interpreted as zero.

## Address formats and sources

| Asset | Supported address | Provider and balance check |
| --- | --- | --- |
| SOL | 32 bytes encoded in Base58 | [Solana mainnet](https://solana.com/developers/docs/references/clusters) at `api.mainnet.solana.com`. Compare [getGenesisHash](https://solana.com/docs/rpc/http/getgenesishash) with the [mainnet hash](https://docs.rs/crate/solana-sdk/1.17.6/source/src/genesis_config.rs) before [finalized lamports](https://solana.com/docs/rpc/http/getbalance). |
| XRP | [Classic address](https://xrpl.org/docs/concepts/accounts/addresses) beginning with `r` | [Ripple](https://xrpl.org/docs/tutorials/public-servers) at `s1.ripple.com:51234`. Require [network ID 0](https://xrpl.org/docs/references/http-websocket-apis/public-api-methods/server-info-methods/server_info) and the [validated account balance](https://xrpl.org/docs/references/http-websocket-apis/public-api-methods/account-methods/account_info) in drops. |
| TRX | TRON Base58Check beginning with `T` | [PublicNode](https://tron.publicnode.com/) at `tron-evm-rpc.publicnode.com`. Check [chain ID](https://developers.tron.network/reference/eth_chainid) and request [sun](https://developers.tron.network/reference/eth_getbalance) using the 20-byte account. |
| ADA | [Shelley mainnet](https://cips.cardano.org/cip/CIP-19) base or enterprise payment address, beginning with `addr1` | [Koios](https://developers.cardano.org/docs/get-started/koios/) at `api.koios.rest`. Check network ID and magic, then read the [address balance](https://api.koios.rest/koiosapi.yaml) in lovelace. |
| XLM | [Stellar account ID](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0023.md) beginning with `G` | [Horizon](https://developers.stellar.org/docs/data/apis/horizon/api-reference/resources/accounts) at `horizon.stellar.org`. Check the public network passphrase and convert the single native entry to stroops. |
| ALGO | [Base32 address](https://dev.algorand.co/docs/algokit-utils/python/latest/examples/common/02-address-encoding/) with SHA-512/256 checksum | [Nodely](https://dev.algorand.co/resources/nodely/) at `mainnet-api.algonode.cloud`. Compare [genesis parameters](https://dev.algorand.co/reference/rest-api/algod/operations/transactionparams/) with [mainnet](https://dev.algorand.co/concepts/protocol/networks/) and read the [microAlgo total](https://dev.algorand.co/reference/rest-api/algod/operations/accountinformation/). |
| DOGE | [Dogecoin](https://github.com/dogecoin/dogecoin/blob/master/src/chainparams.cpp) Base58Check beginning with `D` or `9` | BlockCypher, `DOGE.main` |
| LTC | [Litecoin](https://github.com/litecoin-project/litecoin/blob/master/src/chainparams.cpp) Base58Check beginning with `L` or `M`, or SegWit v0 beginning with `ltc1q` | BlockCypher, `LTC.main` |
| DASH | [Dash](https://github.com/dashpay/dash/blob/develop/src/chainparams.cpp) Base58Check beginning with `X` or `7` | BlockCypher, `DASH.main` |

For DOGE, LTC and DASH, [BlockCypher](https://www.blockcypher.com/dev/bitcoin/)
at `api.blockcypher.com` supplies the chain name and confirmed `balance`
in base units. This excludes the pending changes in `final_balance`.

## Cosmos SDK networks

The reader accepts 20-byte Bech32 account addresses. It checks the
[node's network ID](https://github.com/cosmos/cosmos-sdk/blob/main/proto/cosmos/base/tendermint/v1beta1/query.proto)
and requests the [bank balance for exactly one denomination](https://github.com/cosmos/cosmos-sdk/blob/main/proto/cosmos/bank/v1beta1/query.proto).
Choose Terra or Terra Classic carefully, since their address prefix and
base denomination match.

The [native transfer registry](COSMOS-NETWORKS.md#mainnets) lists the 44
Cosmos SDK networks that also support card addresses. Balance lookup uses
the same provider, chain ID, address prefix, denomination and decimal places.

### Additional watch-only networks

The following 10 networks are available for external balances only. A matching
Bech32 prefix alone cannot establish compatibility with the card's public key,
account type, fee currency or signing rules.

Each row links to the corresponding Cosmos chain registry snapshot.
The chain ID, prefix, REST provider, staking denomination, symbol and
decimals were checked against `chain.json` and `assetlist.json`.

| Network | Currency | Prefix | Chain ID | Base unit | Decimals | HTTPS host |
| --- | --- | --- | --- | --- | ---: | --- |
| [AtomOne](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/atomone) | ATONE | `atone1` | `atomone-1` | `uatone` | 6 | `atomone-rest.publicnode.com` |
| [CONX](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/xpla) | XPLA | `xpla1` | `dimension_37-1` | `axpla` | 18 | `xpla-rest.publicnode.com` |
| [Dymension](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/dymension) | DYM | `dym1` | `dymension_1100-1` | `adym` | 18 | `api.dymension.nodestake.org` |
| [Haqq Network](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/haqq) | ISLM | `haqq1` | `haqq_11235-1` | `aISLM` | 18 | `haqq-rest.publicnode.com` |
| [Injective](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/injective) | INJ | `inj1` | `injective-1` | `inj` | 18 | `injective-rest.publicnode.com` |
| [Kava](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/kava) | KAVA | `kava1` | `kava_2222-10` | `ukava` | 6 | `kava-rest.publicnode.com` |
| [Nibiru](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/nibiru) | NIBI | `nibi1` | `cataclysm-1` | `unibi` | 6 | `lcd.nibiru.fi` |
| [Sei](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/sei) | SEI | `sei1` | `pacific-1` | `usei` | 6 | `sei-rest.publicnode.com` |
| [Terra Classic](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/terra) | LUNC | `terra1` | `columbus-5` | `uluna` | 6 | `terra-classic-lcd.publicnode.com` |
| [TX](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/coreum) | TX | `core1` | `coreum-mainnet-1` | `ucore` | 6 | `coreum-rest.publicnode.com` |

## Verification

Run `npx vitest run electron/watch-networks.test.ts` from the Wallet directory.
The tests use synthetic responses, including amounts above JavaScript's safe
integer limit. They do not send addresses or test live provider availability.
