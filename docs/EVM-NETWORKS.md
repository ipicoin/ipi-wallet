# EVM network catalogue

Wallet identifies each EVM mainnet by its numeric chain ID. Networks sharing
the ETH symbol have independent balances. The same Ethereum card address can
appear on multiple chains, so an address or ticker alone cannot establish
the intended network. For example, Avalanche here means C-Chain and Conflux
means eSpace. Selecting an EVM network does not create another card key,
bridge assets or grant the wallet permission to sign.

The [main-process catalogue](../electron/evm-networks.ts) pins one HTTPS
RPC endpoint per network. Ethereum retains the existing
`IPI_ETHEREUM_MAINNET_RPC` override. The table shows defaults. Providers may
rate-limit requests and can associate a queried address with the user's IP.
Treat a missing response as an unavailable balance.

## Transfer coverage

Wallet offers native and [listed token transfers](TOKENS.md) on 18 networks.
The remaining networks provide balance checks. A preview needs a fresh
quote from the selected RPC. Signing stays off by default. See the [payment
checks](PAYMENTS.md) for the opt-in switches and account restrictions.

The following [wallet limits](../electron/evm-fees.ts) are in gwei. They
bound the price per unit of gas and the priority fee. They are local policy,
independent of market prices. Follow each network link for its fee model.

| Network | Transaction | Price ceiling | Priority ceiling |
| --- | --- | ---: | ---: |
| Ethereum | EIP-1559 | 100 | 5 |
| Flare ([fees](https://dev.flare.network/network/overview)) | EIP-1559 | 2000 | 10 |
| Cronos ([fee market](https://docs.cronos.org/cronos-chain-protocol/module_overview/module_feemarket)) | EIP-1559 | 1000 | 20 |
| BNB Smart Chain | EIP-155 | 10 | — |
| Gnosis | EIP-1559 | 100 | 5 |
| Polygon PoS | EIP-1559 | 500 | 150 |
| Monad ([gas pricing](https://docs.monad.xyz/developer-essentials/gas-pricing)) | EIP-1559 | 500 | 20 |
| Sonic ([gas pricing](https://docs.soniclabs.com/sonic/build-on-sonic/gas-pricing)) | EIP-1559 | 250 | 10 |
| Conflux eSpace ([transactions](https://doc.confluxnetwork.org/docs/espace/build/transaction/)) | EIP-1559 | 100 | 50 |
| Core ([legacy signing and gas estimates](https://docs.coredao.org/docs/Learn/rev-plus/compatibility-guide)) | EIP-155 | 150 | — |
| Sei EVM ([fees](https://docs.sei.io/evm/evm-parity/gas-and-fees)) | EIP-1559 | 250 | 10 |
| Kava EVM ([EVM compatibility](https://docs.kava.io/docs/ethereum/overview/)) | EIP-155 | 10 | — |
| Kaia ([fees](https://docs.kaia.io/learn/transaction-fees/)) | EIP-155 | 100 | — |
| Arbitrum One | EIP-155 | 1 | — |
| Etherlink | EIP-155 | 5 | — |
| Avalanche C-Chain | EIP-1559 | 150 | 10 |
| Linea | EIP-1559 | 5 | 2 |
| Berachain ([execution environment](https://docs.berachain.com/general/introduction/what-is-berachain)) | EIP-1559 | 50 | 5 |

Legacy transactions use the node's positive `eth_gasPrice` quote. Type 2
transactions normally allow twice the next base fee plus a positive tip.
Polygon requires at least 25 gwei in priority. Polygon and Flare can trim
the extra base fee allowance to fit the ceiling. Cronos uses the next base fee plus tip
without doubling because the entire cap can be charged. Monad charges for
the gas limit and Flare charges for at least half the limit. Check the
maximum debit even if a simulation reports lower gas usage.

Kaia allows an account to change its signing key. The wallet verifies
[`AccountKeyLegacy`](https://docs.kaia.io/build/transactions/basic/) for the
sender in both latest and pending state using
[`kaia_getAccountKey`](https://docs.kaia.io/references/json-rpc/kaia/get-account-key/).
A missing account, different key type or unavailable method blocks signing.

### Fees on supported rollups

The wallet uses only routes where the signed gas limit and price cap cover
data publication as well as execution. It obtains a second estimate for the
same payment before signing. Other rollups stay in balance-only mode.

- [Arbitrum One](https://docs.arbitrum.io/arbitrum-essentials/how-to-estimate-gas)
  includes posting costs in `eth_estimateGas`. Wallet rounds up the estimate
  with a 25% buffer. It caps native gas at 100,000 and token gas at 250,000.
- [Etherlink](https://docs.etherlink.com/evm/developing/estimating-fees/)
  includes data costs in gas units too. Wallet uses the same buffer with
  caps of 1,000,000 for native gas and 2,000,000 for token gas. A price
  change can still prevent inclusion. Verify the transaction independently.
- [Linea](https://docs.linea.build/network/how-to/gas-fees) prices publication
  in the priority fee. Wallet requires `linea_estimateGas` for the exact call,
  checks the gas limit and signs with the quoted priority plus room for twice
  the base fee. A higher required priority invalidates the review.

## Checking the catalogue

After a local build, `node scripts/check-public-networks.mjs` makes **live**
HTTPS requests to the public providers below. It checks each network ID,
obtains fee quotes for networks with transfer previews and reads `decimals()`
on each [listed contract](TOKENS.md). On Linea the fee probe uses a zero-value
call without a sender. It discloses your IP address and the
public contracts queried. It uses no wallet, user addresses or signatures.
Run it separately from the offline tests. A successful response only checks
these metadata fields at that moment. It cannot establish that a transfer
will work, that a token is genuine or that the RPC is honest.

## Network records

Each network name links to the corresponding record in the
[ethereum-lists registry snapshot](https://github.com/ethereum-lists/chains/tree/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains)
from 14 December 2026. All 35 selected records list 18 decimals for their
native EVM currency. ERC-20 contracts have their own units. Chain IDs, symbols,
precision and RPC URLs were checked against this snapshot offline. Endpoint
uptime and signing support require separate verification.

| Network | Chain ID | Native currency | Default RPC endpoint |
| --- | ---: | --- | --- |
| [Ethereum](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1.json) | 1 | ETH | `https://ethereum-rpc.publicnode.com` |
| [Arbitrum One](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-42161.json) | 42161 | ETH | `https://arb1.arbitrum.io/rpc` |
| [Avalanche C-Chain](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-43114.json) | 43114 | AVAX | `https://api.avax.network/ext/bc/C/rpc` |
| [Base](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-8453.json) | 8453 | ETH | `https://mainnet.base.org` |
| [Berachain](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-80094.json) | 80094 | BERA | `https://rpc.berachain.com` |
| [BNB Smart Chain](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-56.json) | 56 | BNB | `https://bsc-dataseed1.bnbchain.org` |
| [Celo](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-42220.json) | 42220 | CELO | `https://forno.celo.org` |
| [Conflux eSpace](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1030.json) | 1030 | CFX | `https://evm.confluxrpc.com` |
| [Core](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1116.json) | 1116 | CORE | `https://rpc.coredao.org` |
| [Cronos](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-25.json) | 25 | CRO | `https://evm.cronos.com` |
| [Etherlink](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-42793.json) | 42793 | XTZ | `https://node.mainnet.etherlink.com` |
| [Flare](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-14.json) | 14 | FLR | `https://flare-api.flare.network/ext/C/rpc` |
| [Flow EVM](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-747.json) | 747 | FLOW | `https://mainnet.evm.nodes.onflow.org` |
| [Fraxtal](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-252.json) | 252 | FRAX | `https://rpc.frax.com` |
| [Gnosis](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-100.json) | 100 | XDAI | `https://rpc.gnosischain.com` |
| [Ink](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-57073.json) | 57073 | ETH | `https://rpc-gel.inkonchain.com` |
| [Kaia](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-8217.json) | 8217 | KAIA | `https://public-en.node.kaia.io` |
| [Kava EVM](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-2222.json) | 2222 | KAVA | `https://evm.kava.io` |
| [Linea](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-59144.json) | 59144 | ETH | `https://rpc.linea.build` |
| [Mantle](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-5000.json) | 5000 | MNT | `https://rpc.mantle.xyz` |
| [Metis Andromeda](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1088.json) | 1088 | METIS | `https://metis-rpc.publicnode.com` |
| [Monad](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-143.json) | 143 | MON | `https://rpc.monad.xyz` |
| [Moonbeam](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1284.json) | 1284 | GLMR | `https://rpc.api.moonbeam.network` |
| [Moonriver](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1285.json) | 1285 | MOVR | `https://rpc.api.moonriver.moonbeam.network` |
| [OP Mainnet](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-10.json) | 10 | ETH | `https://mainnet.optimism.io` |
| [Polygon PoS](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-137.json) | 137 | POL | `https://polygon.drpc.org` |
| [Scroll](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-534352.json) | 534352 | ETH | `https://rpc.scroll.io` |
| [Sei EVM](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1329.json) | 1329 | SEI | `https://evm-rpc.sei-apis.com` |
| [Sonic](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-146.json) | 146 | S | `https://rpc.soniclabs.com` |
| [Soneium](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-1868.json) | 1868 | ETH | `https://rpc.soneium.org` |
| [Unichain](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-130.json) | 130 | ETH | `https://mainnet.unichain.org` |
| [World Chain](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-480.json) | 480 | ETH | `https://worldchain-mainnet.g.alchemy.com/public` |
| [X Layer](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-196.json) | 196 | OKB | `https://rpc.xlayer.tech` |
| [ZetaChain](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-7000.json) | 7000 | ZETA | `https://zetachain-evm.blockpi.network/v1/rpc/public` |
| [ZKsync Era](https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-324.json) | 324 | ETH | `https://mainnet.era.zksync.io` |

## Reviewing additions

1. Check the project's current documentation, the matching registry record
   and any chain ID reuse or deprecation flags. Examples include
   [BNB Smart Chain](https://docs.bnbchain.org/bnb-smart-chain/developers/json_rpc/json-rpc-endpoint/),
   [Polygon PoS](https://docs.polygon.technology/pos/reference/rpc-endpoints),
   [Ink](https://docs.inkonchain.com/general/network-information) and
   [Fraxtal](https://docs.frax.com/fraxtal/network/network-information).
2. Confirm the native JSON-RPC precision and choose a public HTTPS endpoint
   without credentials, templates, queries or fragments. Check its operator
   and whether it serves the methods needed for the planned feature.
3. Review the catalogue and this table together. Run
   `node_modules/.bin/vitest run electron/evm-networks.test.ts` with Node 24.
   Review fee models, transaction encoding and replay protection separately
   before adding any signing capability.
