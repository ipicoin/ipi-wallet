# ERC-20 balances and transfers

Choose the [EVM network](EVM-NETWORKS.md) first. Then select a preset or
enter the contract address from the issuer's documentation for that network.
The wallet checks the token balance of the existing Ethereum card profile.
Verify that you can send the asset before accepting a deposit. The same
public account address can link your activity across networks.

The [bundled catalogue](../electron/erc20.ts) covers 190 contract deployments
across 31 networks, with 69 distinct display labels. Other compatible
contracts can be checked on any supported EVM network. A matching chain ID
**and** the full 20-byte contract address identify a preset. Anyone can
publish a contract with the same ticker. Wrapped, bridged and native assets
can have different issuers, risks and balances.

Custom contracts are for balance checks only. The reader sends no
transactions or approvals. For a preset, the separate
[transfer policy](../electron/evm-assets.ts) also checks whether the selected
[network supports transfers](../electron/evm-fees.ts). A listing does not
guarantee value, contract safety, liquidity or future availability.

## What the wallet can send

The wallet can prepare transfers for 126 bundled token deployments.
The 64 other presets support balance checks only.

| Network | Chain ID | Eligible presets | Fee currency |
| --- | ---: | ---: | --- |
| Ethereum | 1 | 40 | ETH |
| Cronos | 25 | 3 | CRO |
| BNB Smart Chain | 56 | 7 | BNB |
| Gnosis | 100 | 8 | XDAI |
| Polygon PoS | 137 | 13 | POL |
| Monad | 143 | 10 | MON |
| Sonic | 146 | 4 | S |
| Core | 1116 | 1 | CORE |
| Sei EVM | 1329 | 1 | SEI |
| Kava EVM | 2222 | 1 | KAVA |
| Kaia | 8217 | 1 | KAIA |
| Arbitrum One | 42161 | 14 | ETH |
| Etherlink | 42793 | 1 | XTZ |
| Avalanche C-Chain | 43114 | 15 | AVAX |
| Linea | 59144 | 6 | ETH |
| Berachain | 80094 | 1 | BERA |

The default installation offers fee previews. Token signing requires both
`IPI_WALLET_MAINNET_SEND=1` and `IPI_WALLET_MULTICHAIN_SEND=1` in the
[desktop process](../electron/main.ts), the initialized Ethereum card and
explicit confirmation. Verify the network, full contract address, recipient
and amount on the review screen. Use the recipient's account address as the
destination. The wallet supports ordinary accounts only.

The token amount and network fee have different units. For example, sending
USDC on Polygon PoS requires USDC for the transfer and POL for the fee.
The maximum native debit is the maximum fee for token sends. For a native
coin transfer it includes both the amount and the fee.

The [transfer code](../electron/mainnet-ethereum.ts) simulates
`transfer(address,uint256)` and rechecks the balances, nonce, fees and gas
before signing. It has no allowance, swap or bridge flow. A simulation may
fail or the provider may lack a required RPC method. If submission is
uncertain, save the transaction ID and verify it on the selected network
before considering another transfer. Session activity is temporary.

## What the wallet reads

The wallet checks the RPC's chain ID before calling the reader. A contract
address must have a `0x` prefix and 40 hex digits. The wallet verifies
mixed-case checksums, normalizes accepted addresses and excludes the low
address range through `0xffff`, including zero and common precompiles.

| Call | Validation |
| --- | --- |
| `decimals()` | One ABI word in the range 0–255. A preset must match its bundled precision. |
| `symbol()` | Custom contracts only. An ABI string or legacy zero-padded `bytes32` with 1–32 ASCII letters or digits. Dots, underscores and hyphens are allowed after the first character. |
| `balanceOf(holder)` | One unsigned 256-bit word, kept as a decimal string in base units to preserve precision. |

The [ERC-20 standard](https://eips.ethereum.org/EIPS/eip-20) makes both
metadata methods optional. Contracts with missing required metadata,
unsupported symbols or malformed [ABI data](https://docs.soliditylang.org/en/latest/abi-spec.html)
can therefore fail a balance check. Treat a failed lookup as unavailable.
The wallet uses the bundled symbol for a preset.

The RPC provider sees the contract and the user's IP address. After
metadata validation the balance call also discloses the public account
address. Calls use `latest` and can span different blocks. Both the RPC
provider and the contract can return misleading information, and upgradeable
contracts can change behavior.

## Preset sources

The following sources were reviewed on 14 December 2026. Runtime lookups
use the bundled data without downloading third-party token lists.

- Circle publishes mainnet addresses for [USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses)
  and [EURC](https://developers.circle.com/stablecoins/eurc-contract-addresses).
  The catalogue includes 17 USDC and six EURC deployments. For World Chain
  the USDC address uses the checksum casing shown on
  [Worldscan](https://worldscan.org/address/0x79A02482A880bCE3F13e09Da970dC34db4CD24d1).
- [Chainlink's network table](https://docs.chain.link/resources/link-token-contracts)
  provides the addresses, chain IDs and precision for 25 LINK entries.
  On Polygon PoS the preset uses Chainlink's listed deployment
  `0xb0897686c545045aFc77CF20eC7A532E3120E0F1`. A separately bridged
  token with the same name can be checked using its own address.
- [Tether's protocol list](https://tether.to/en/supported-protocols/)
  identifies USDT on Ethereum, Avalanche C-Chain, Celo, Kaia and Kava EVM
  and XAUt on Ethereum and BNB Smart Chain. Explorer records include
  [Kaia USDT](https://kaiascan.io/token/0xd077a400968890eacc75cdc901f0356c943e4fdb)
  and [BNB Smart Chain XAUt](https://bscscan.com/token/0x21caef8a43163eea865baee23b9c2e327696a3bf).
- Other entries use the corresponding mainnet `AaveV3<Network>.sol` records in
  [Aave's address book at 5cda402](https://github.com/bgd-labs/aave-address-book/tree/5cda402a6636d34c8ba67760bf586a161031b4e7/src).
  Pair each `*_UNDERLYING` with its `*_DECIMALS` value. For example,
  [Ethereum's file](https://github.com/bgd-labs/aave-address-book/blob/5cda402a6636d34c8ba67760bf586a161031b4e7/src/AaveV3Ethereum.sol)
  contains WETH, WBTC, DAI and UNI. Display labels may differ from
  registry identifiers, such as `1INCH` for `ONE_INCH` and `WETH.e` for
  Avalanche's `WETHe`.

When adding a preset, verify the network, full contract address, units and
any bridge or migration against the current sources. Check the transfer
policy as a new preset on a transfer-enabled network also affects signing.
Update this document and run
`node_modules/.bin/vitest run electron/erc20.test.ts` from `ipi-wallet`.
These tests use simulated RPC responses and do not verify live deployments.
