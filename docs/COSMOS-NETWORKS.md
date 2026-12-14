# Cosmos SDK mainnets

Use **My card** to display the card address for one of the 44 networks below.
Use [Watch](WATCH-NETWORKS.md) for another public address. Each network uses
a single native asset for balances, transfers and fees. Transfers stay on
the selected mainnet. IBC, staking, token contracts and multisignature accounts
are outside this flow.

## Address and transfer checks

- **Receiving.** The wallet uses the card's Ethereum profile for its secp256k1
  public key. It [hashes the compressed key](https://github.com/cosmos/cosmos-sdk/blob/v0.53.4/crypto/keys/secp256k1/secp256k1.go)
  with SHA-256 followed by RIPEMD-160 and encodes the 20 bytes in Bech32.
  The same key yields linkable accounts across networks. Check the chain ID
  before sharing or funding an address. Terra and Terra Classic share a prefix.
- **Sending.** Use a funded, ordinary [BaseAccount](https://github.com/cosmos/cosmos-sdk/blob/v0.53.4/proto/cosmos/auth/v1beta1/auth.proto).
  The wallet prepares a single [MsgSend](https://github.com/cosmos/cosmos-sdk/blob/v0.53.4/proto/cosmos/bank/v1beta1/tx.proto)
  with [SIGN_MODE_DIRECT](https://github.com/cosmos/cosmos-sdk/blob/v0.53.4/proto/cosmos/tx/signing/v1beta1/signing.proto).
  Confirm the lowercase recipient and any required deposit memo. A memo is public.
  Use up to 128 printable ASCII characters without leading or trailing spaces.
- **Fees.** The [transaction builder](../electron/native-cosmos.ts) multiplies
  simulated gas by 1.4, rounds up, applies a 100,000 gas floor and rejects
  estimates above 400,000 gas after adjustment. The fee is the gas limit times
  the listed price, rounded up to whole base units. A final limit of 150,000 gas
  at 0.025 uatom per gas costs 3,750 uatom, or 0.00375 ATOM. Node policies
  and network fees can change. A simulation or broadcast can fail.
- **Privacy.** The selected HTTPS provider sees the requested addresses and
  connection metadata. Simulation also reveals the proposed amount, recipient
  and memo before signing. Network identity checks detect a wrong chain.
  They cannot establish that a provider reports honest data.

## Mainnets

The [local registry](../electron/cosmos-networks.ts) pins chain and fee
parameters at build time. Each network links to the [Cosmos chain registry snapshot](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf).
Prices use `average_gas_price` in the native base unit per gas. The last column
records a positive validator-set height returned by that host during the
2026-12-14 review.

| Mainnet | Asset | Prefix | Chain ID | Base unit | Decimals | Price per gas | HTTPS host | Height |
| --- | --- | --- | --- | --- | ---: | ---: | --- | ---: |
| [Cosmos Hub](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/cosmoshub) | ATOM | `cosmos1` | `cosmoshub-4` | `uatom` | 6 | 0.025 | `cosmos-rest.publicnode.com` | 34332322 |
| [Osmosis](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/osmosis) | OSMO | `osmo1` | `osmosis-1` | `uosmo` | 6 | 0.1 | `osmosis-api.polkachu.com` | 78004488 |
| [Agoric](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/agoric) | BLD | `agoric1` | `agoric-3` | `ubld` | 6 | 0.05 | `agoric-api.polkachu.com` | 28740747 |
| [Akash](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/akash) | AKT | `akash1` | `akashnet-2` | `uakt` | 6 | 0.05 | `akash-api.polkachu.com` | 29958633 |
| [Arkeo](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/arkeo) | ARKEO | `arkeo1` | `arkeo-main-v1` | `uarkeo` | 8 | 0.025 | `arkeo-api.polkachu.com` | 9294483 |
| [Axelar](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/axelar) | AXL | `axelar1` | `axelar-dojo-1` | `uaxl` | 6 | 0.007 | `axelar-api.polkachu.com` | 39249706 |
| [Babylon Genesis](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/babylon) | BABY | `bbn1` | `bbn-1` | `ubbn` | 6 | 0.007 | `babylon-rest.publicnode.com` | 5337022 |
| [Band Protocol](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/bandchain) | BAND | `band1` | `laozi-mainnet` | `uband` | 6 | 0.003 | `band-api.polkachu.com` | 80386539 |
| [BeeZee](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/beezee) | BZE | `bze1` | `beezee-1` | `ubze` | 6 | 0.05 | `rest.getbze.com` | 25988536 |
| [BitCanna](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/bitcanna) | BCNA | `bcna1` | `bitcanna-1` | `ubcna` | 6 | 0.0025 | `bitcanna.api.m.anode.team` | 28135115 |
| [BitSong](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/bitsong) | BTSG | `bitsong1` | `bitsong-2b` | `ubtsg` | 6 | 10 | `bitsong.api.m.stavr.tech` | 31337426 |
| [C4E](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/chain4energy) | C4E | `c4e1` | `perun-1` | `uc4e` | 6 | 0.025 | `api.c4e.validatus.com` | 22275352 |
| [Celestia](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/celestia) | TIA | `celestia1` | `celestia` | `utia` | 6 | 0.02 | `celestia-rest.publicnode.com` | 16810961 |
| [Cheqd](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/cheqd) | CHEQ | `cheqd1` | `cheqd-mainnet-1` | `ncheq` | 9 | 7500 | `api.cheqd.nodestake.org` | 27611604 |
| [Chihuahua](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/chihuahua) | HUAHUA | `chihuahua1` | `chihuahua-1` | `uhuahua` | 6 | 1250 | `api.chihuahua.wtf` | 26641972 |
| [Cronos POS Chain](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/cryptoorgchain) | CRO | `cro1` | `crypto-org-chain-mainnet-1` | `basecro` | 8 | 0.03 | `cryptocom-api.polkachu.com` | 33336385 |
| [Decentr](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/decentr) | DEC | `decentr1` | `mainnet-3` | `udec` | 6 | 0.025 | `api.decentr.chaintools.tech` | 28541738 |
| [Divine](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/divine) | DRC | `divine1` | `divine-1` | `uDRC` | 6 | 0.005 | `rest-mainnet.divineray.ca` | 4297432 |
| [Dora Vota](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/doravota) | DORA | `dora1` | `vota-ash` | `peaka` | 18 | 100000000000 | `dora-rest.publicnode.com` | 18703487 |
| [dYdX](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/dydx) | DYDX | `dydx1` | `dydx-mainnet-1` | `adydx` | 18 | 12500000000 | `dydx-api.polkachu.com` | 117997268 |
| [Fetch.ai](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/fetchhub) | FET | `fetch1` | `fetchhub-4` | `afet` | 18 | 0.025 | `fetch-rest.publicnode.com` | 30585739 |
| [FIRMACHAIN](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/firmachain) | FCT | `firma1` | `colosseum-1` | `ufct` | 6 | 0.25 | `firma.api.m.stavr.tech` | 26531167 |
| [GGEZ1 Chain](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/ggezchain) | GGEZ1 | `ggez1` | `ggezchain` | `uggez1` | 6 | 0.5 | `rest.ggez.one` | 10817016 |
| [Gitopia](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/gitopia) | LORE | `gitopia1` | `gitopia` | `ulore` | 6 | 0.0016 | `gitopia.api.m.stavr.tech` | 67827702 |
| [Juno](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/juno) | JUNO | `juno1` | `juno-1` | `ujuno` | 6 | 0.1 | `juno-rest.publicnode.com` | 44740194 |
| [KYVE](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/kyve) | KYVE | `kyve1` | `kyve-1` | `ukyve` | 6 | 80 | `kyve-api.polkachu.com` | 20446894 |
| [LUXA Network](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/luxa) | LUXA | `luxa1` | `luxa-1` | `uluxa` | 6 | 0.025 | `luxa-api.onenov.xyz` | 695835 |
| [Medibloc](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/panacea) | MED | `panacea1` | `panacea-3` | `umed` | 6 | 7 | `api.gopanacea.org` | 29823100 |
| [MuCoin](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/mucoin) | MUC | `muc1` | `mucoin-1` | `umuc` | 6 | 0.005 | `rest.mucoin.org` | 1476819 |
| [Neutron](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/neutron) | NTRN | `neutron1` | `neutron-1` | `untrn` | 6 | 0.0053 | `neutron-api.polkachu.com` | 62625547 |
| [Nolus](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/nolus) | NLS | `nolus1` | `pirin-1` | `unls` | 6 | 0.05 | `nolus-api.polkachu.com` | 30151246 |
| [Oraichain](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/oraichain) | ORAI | `orai1` | `Oraichain` | `orai` | 6 | 0.005 | `oraichain-rest.publicnode.com` | 134001964 |
| [Passage](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/passage) | PASG | `pasg1` | `passage-2` | `upasg` | 6 | 12.5 | `api.passage.io` | 22338063 |
| [Persistence](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/persistence) | XPRT | `persistence1` | `core-1` | `uxprt` | 6 | 0.025 | `persistence-api.polkachu.com` | 30625341 |
| [Pocket Network](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/pocket) | POKT | `pokt1` | `pocket` | `upokt` | 6 | 0.01 | `pocket-api.polkachu.com` | 1051610 |
| [Regen](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/regen) | REGEN | `regen1` | `regen-1` | `uregen` | 6 | 0.025 | `regen-api.polkachu.com` | 30231817 |
| [Saga](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/saga) | SAGA | `saga1` | `ssc-1` | `usaga` | 6 | 0.025 | `saga-api.polkachu.com` | 14991785 |
| [SEDA](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/seda) | SEDA | `seda1` | `seda-1` | `aseda` | 18 | 15000000000 | `seda-api.polkachu.com` | 10174509 |
| [Sentinel](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/sentinel) | P2P | `sent1` | `sentinelhub-2` | `udvpn` | 6 | 0.25 | `sentinel-rest.publicnode.com` | 33552269 |
| [Shentu](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/shentu) | CTK | `shentu1` | `shentu-2.2` | `uctk` | 6 | 0.025 | `shentu-api.polkachu.com` | 32507074 |
| [Sommelier](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/sommelier) | SOMM | `somm1` | `sommelier-3` | `usomm` | 6 | 0.025 | `sommelier-api.polkachu.com` | 29303339 |
| [Sovren](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/sovr) | SOVR | `sovr1` | `sovr-1` | `usovr` | 6 | 0.025 | `api.sovrchain.net` | 3329783 |
| [Terra](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/terra2) | LUNA | `terra1` | `phoenix-1` | `uluna` | 6 | 0.02 | `terra-rest.publicnode.com` | 24199532 |
| [Unification](https://github.com/cosmos/chain-registry/tree/e9e9013ad0a1cc7cd9f1d2c85da9079324c9f4cf/unification) | FUND | `und1` | `FUND-MainNet-2` | `nund` | 9 | 400 | `rest.unification.io` | 24902111 |

## Verification and limits

To review a network, compare its `chain.json` with `assetlist.json`. Check the
live mainnet ID, account prefix, staking token, native fee token, display unit,
decimal exponent and HTTPS REST host. Reject ambiguous units, Ethereum-style
key or address schemes and chains requiring a separate fee asset or transfer
tax. [Terra removed its treasury tax logic](https://docs.terra.money/migration/migrating-to-terra2/).
Terra Classic remains watch-only.

The review used read-only requests to registry-listed endpoints. Each selected
host returned the expected `node_info` network, `syncing: false`, a positive
`block_height` at `validatorsets/latest?pagination.limit=1` under
`/cosmos/base/tendermint/v1beta1/` and enabled native sends in bank parameters.
Where advertised, the provider's native minimum gas price was checked against
the pinned rate.

For each network, a successful public bank transfer showed a single direct
secp256k1 signer and native payment and fee. The compressed public key reproduced
the sender's address payload. The same host returned a matching BaseAccount and
native balance for that public sender.

A separate check sent unsigned test payments to each REST simulation endpoint.
All 44 returned errors consistent with missing or unfunded synthetic accounts.
This confirms that the requests reached the simulators. A funded simulation
and live broadcast remain unverified. No user address or card was involved.

In the offline interoperability check, [Cosmos SDK for Go v0.53.6](https://github.com/cosmos/cosmos-sdk/tree/v0.53.6)
decoded and verified two synthetic transactions per network, including
an account with a number and sequence above the safe JavaScript integer
range. All 88 signatures verified with their original sign documents and
failed with either a changed chain ID or a changed account number.

Run `npx vitest run electron/native-cosmos.test.ts electron/watch-networks.test.ts`
for offline checks of the local registry, balance reader and transfer builder.
The fixtures cover wrong chains, malformed addresses, denominations, gas and
balance limits, signing and uncertain submissions.
