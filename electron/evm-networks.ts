import { ENDPOINTS } from "./config.js";

export type EvmNetwork = Readonly<{
  chainId: number;
  name: string;
  symbol: string;
  rpc: string;
}>;

// Main-process allowlist. All native assets here have 18 decimals in the
// EVM RPC interface. See docs/EVM-NETWORKS.md for the pinned registry records.
export const EVM_NETWORKS: readonly EvmNetwork[] = Object.freeze([
  { chainId: 1, name: "Ethereum", symbol: "ETH", rpc: ENDPOINTS.ethereumMainnet },
  { chainId: 42161, name: "Arbitrum One", symbol: "ETH", rpc: "https://arb1.arbitrum.io/rpc" },
  { chainId: 43114, name: "Avalanche C-Chain", symbol: "AVAX", rpc: "https://api.avax.network/ext/bc/C/rpc" },
  { chainId: 8453, name: "Base", symbol: "ETH", rpc: "https://mainnet.base.org" },
  { chainId: 80094, name: "Berachain", symbol: "BERA", rpc: "https://rpc.berachain.com" },
  { chainId: 56, name: "BNB Smart Chain", symbol: "BNB", rpc: "https://bsc-dataseed1.bnbchain.org" },
  { chainId: 42220, name: "Celo", symbol: "CELO", rpc: "https://forno.celo.org" },
  { chainId: 1030, name: "Conflux eSpace", symbol: "CFX", rpc: "https://evm.confluxrpc.com" },
  { chainId: 1116, name: "Core", symbol: "CORE", rpc: "https://rpc.coredao.org" },
  { chainId: 25, name: "Cronos", symbol: "CRO", rpc: "https://evm.cronos.com" },
  { chainId: 42793, name: "Etherlink", symbol: "XTZ", rpc: "https://node.mainnet.etherlink.com" },
  { chainId: 14, name: "Flare", symbol: "FLR", rpc: "https://flare-api.flare.network/ext/C/rpc" },
  { chainId: 747, name: "Flow EVM", symbol: "FLOW", rpc: "https://mainnet.evm.nodes.onflow.org" },
  { chainId: 252, name: "Fraxtal", symbol: "FRAX", rpc: "https://rpc.frax.com" },
  { chainId: 100, name: "Gnosis", symbol: "XDAI", rpc: "https://rpc.gnosischain.com" },
  { chainId: 57073, name: "Ink", symbol: "ETH", rpc: "https://rpc-gel.inkonchain.com" },
  { chainId: 8217, name: "Kaia", symbol: "KAIA", rpc: "https://public-en.node.kaia.io" },
  { chainId: 2222, name: "Kava EVM", symbol: "KAVA", rpc: "https://evm.kava.io" },
  { chainId: 59144, name: "Linea", symbol: "ETH", rpc: "https://rpc.linea.build" },
  { chainId: 5000, name: "Mantle", symbol: "MNT", rpc: "https://rpc.mantle.xyz" },
  { chainId: 1088, name: "Metis Andromeda", symbol: "METIS", rpc: "https://metis-rpc.publicnode.com" },
  { chainId: 143, name: "Monad", symbol: "MON", rpc: "https://rpc.monad.xyz" },
  { chainId: 1284, name: "Moonbeam", symbol: "GLMR", rpc: "https://rpc.api.moonbeam.network" },
  { chainId: 1285, name: "Moonriver", symbol: "MOVR", rpc: "https://rpc.api.moonriver.moonbeam.network" },
  { chainId: 10, name: "OP Mainnet", symbol: "ETH", rpc: "https://mainnet.optimism.io" },
  { chainId: 137, name: "Polygon PoS", symbol: "POL", rpc: "https://polygon.drpc.org" },
  { chainId: 534352, name: "Scroll", symbol: "ETH", rpc: "https://rpc.scroll.io" },
  { chainId: 1329, name: "Sei EVM", symbol: "SEI", rpc: "https://evm-rpc.sei-apis.com" },
  { chainId: 146, name: "Sonic", symbol: "S", rpc: "https://rpc.soniclabs.com" },
  { chainId: 1868, name: "Soneium", symbol: "ETH", rpc: "https://rpc.soneium.org" },
  { chainId: 130, name: "Unichain", symbol: "ETH", rpc: "https://mainnet.unichain.org" },
  { chainId: 480, name: "World Chain", symbol: "ETH", rpc: "https://worldchain-mainnet.g.alchemy.com/public" },
  { chainId: 196, name: "X Layer", symbol: "OKB", rpc: "https://rpc.xlayer.tech" },
  { chainId: 7000, name: "ZetaChain", symbol: "ZETA", rpc: "https://zetachain-evm.blockpi.network/v1/rpc/public" },
  { chainId: 324, name: "ZKsync Era", symbol: "ETH", rpc: "https://mainnet.era.zksync.io" },
].map(network => Object.freeze(network)));

export function evmNetwork(id: unknown): EvmNetwork {
  const network = EVM_NETWORKS.find(entry => entry.chainId === id);
  if (!network) throw new Error("Unsupported EVM network");
  return network;
}

// System addresses may report empty bytecode. Include Coreth ranges,
// Flare system contracts and the Sonic and Conflux reserved prefixes.
export function reservedAddress(chainId: number, address: string): boolean {
  if (BigInt(address) <= 0xffffn) return true;
  if ((chainId === 43114 || chainId === 14) && /^0x0[123]0{36}[0-9a-f]{2}$/i.test(address)) return true;
  if (chainId === 14) return /^0x10{35}[0-9a-f]{4}$/i.test(address);
  if (chainId === 146) return /^0xfc00face0{28}[0-9a-f]{4}$/i.test(address);
  if (chainId === 1030) return /^0x08880{32}[0-9a-f]{4}$/i.test(address);
  return false;
}
