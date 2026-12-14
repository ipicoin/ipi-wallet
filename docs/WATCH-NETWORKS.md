# Public address balances

The **Watch** filter opens external address mode. For [XRP](XRP.md),
[TRX](TRON.md), [LTC and DOGE](LTC-DOGE.md), **My card** switches to a
different address derived from your card. For [Solana](SOLANA.md), use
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

Each row links to the corresponding Cosmos chain registry snapshot.
The chain ID, prefix, REST provider, staking denomination, symbol and
decimals were checked against `chain.json` and `assetlist.json`.

| Network | Currency | Prefix | Chain ID | Base unit | Decimals | HTTPS host |
| --- | --- | --- | --- | --- | ---: | --- |
| [Cosmos Hub](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/cosmoshub) | ATOM | `cosmos1` | `cosmoshub-4` | `uatom` | 6 | `cosmos-rest.publicnode.com` |
| [Osmosis](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/osmosis) | OSMO | `osmo1` | `osmosis-1` | `uosmo` | 6 | `osmosis-rest.publicnode.com` |
| [Akash](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/akash) | AKT | `akash1` | `akashnet-2` | `uakt` | 6 | `akash-rest.publicnode.com` |
| [AtomOne](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/atomone) | ATONE | `atone1` | `atomone-1` | `uatone` | 6 | `atomone-rest.publicnode.com` |
| [Axelar](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/axelar) | AXL | `axelar1` | `axelar-dojo-1` | `uaxl` | 6 | `axelar-rest.publicnode.com` |
| [Babylon Genesis](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/babylon) | BABY | `bbn1` | `bbn-1` | `ubbn` | 6 | `babylon-rest.publicnode.com` |
| [Celestia](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/celestia) | TIA | `celestia1` | `celestia` | `utia` | 6 | `celestia-rest.publicnode.com` |
| [Cheqd](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/cheqd) | CHEQ | `cheqd1` | `cheqd-mainnet-1` | `ncheq` | 9 | `cheqd-rest.publicnode.com` |
| [Chihuahua](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/chihuahua) | HUAHUA | `chihuahua1` | `chihuahua-1` | `uhuahua` | 6 | `api.chihuahua.validatus.com` |
| [CONX](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/xpla) | XPLA | `xpla1` | `dimension_37-1` | `axpla` | 18 | `xpla-rest.publicnode.com` |
| [Cronos POS Chain](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/cryptoorgchain) | CRO | `cro1` | `crypto-org-chain-mainnet-1` | `basecro` | 8 | `cro-chain-rest.publicnode.com` |
| [Dora Vota](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/doravota) | DORA | `dora1` | `vota-ash` | `peaka` | 18 | `dora-rest.publicnode.com` |
| [dYdX](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/dydx) | DYDX | `dydx1` | `dydx-mainnet-1` | `adydx` | 18 | `dydx-rest.publicnode.com` |
| [Dymension](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/dymension) | DYM | `dym1` | `dymension_1100-1` | `adym` | 18 | `api.dymension.nodestake.org` |
| [Fetch.ai](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/fetchhub) | FET | `fetch1` | `fetchhub-4` | `afet` | 18 | `fetch-rest.publicnode.com` |
| [Haqq Network](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/haqq) | ISLM | `haqq1` | `haqq_11235-1` | `aISLM` | 18 | `haqq-rest.publicnode.com` |
| [Injective](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/injective) | INJ | `inj1` | `injective-1` | `inj` | 18 | `injective-rest.publicnode.com` |
| [Juno](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/juno) | JUNO | `juno1` | `juno-1` | `ujuno` | 6 | `juno-rest.publicnode.com` |
| [Kava](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/kava) | KAVA | `kava1` | `kava_2222-10` | `ukava` | 6 | `kava-rest.publicnode.com` |
| [Nibiru](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/nibiru) | NIBI | `nibi1` | `cataclysm-1` | `unibi` | 6 | `lcd.nibiru.fi` |
| [Oraichain](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/oraichain) | ORAI | `orai1` | `Oraichain` | `orai` | 6 | `oraichain-rest.publicnode.com` |
| [Persistence](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/persistence) | XPRT | `persistence1` | `core-1` | `uxprt` | 6 | `api.persistence.validatus.com` |
| [Saga](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/saga) | SAGA | `saga1` | `ssc-1` | `usaga` | 6 | `saga-rest.publicnode.com` |
| [Sei](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/sei) | SEI | `sei1` | `pacific-1` | `usei` | 6 | `sei-rest.publicnode.com` |
| [Sentinel](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/sentinel) | P2P | `sent1` | `sentinelhub-2` | `udvpn` | 6 | `sentinel-rest.publicnode.com` |
| [Shentu](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/shentu) | CTK | `shentu1` | `shentu-2.2` | `uctk` | 6 | `rest.shentu.org` |
| [Terra](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/terra2) | LUNA | `terra1` | `phoenix-1` | `uluna` | 6 | `terra-rest.publicnode.com` |
| [Terra Classic](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/terra) | LUNC | `terra1` | `columbus-5` | `uluna` | 6 | `terra-classic-lcd.publicnode.com` |
| [TX](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/coreum) | TX | `core1` | `coreum-mainnet-1` | `ucore` | 6 | `coreum-rest.publicnode.com` |

## Verification

Run `npx vitest run electron/watch-networks.test.ts` from the Wallet directory.
The tests use synthetic responses, including amounts above JavaScript's safe
integer limit. They do not send addresses or test live provider availability.
