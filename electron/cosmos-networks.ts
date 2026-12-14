// Reviewed native Cosmos SDK mainnets. Gas prices are base units per gas.
// Registry snapshot, compatibility checks and limits are in docs/COSMOS-NETWORKS.md.
export const COSMOS_NETWORKS = [
  { id: "cosmos", name: "Cosmos Hub", symbol: "ATOM", decimals: 6, prefix: "cosmos", chainId: "cosmoshub-4", denom: "uatom", origin: "https://cosmos-rest.publicnode.com", gasPrice: "0.025" },
  { id: "osmosis", name: "Osmosis", symbol: "OSMO", decimals: 6, prefix: "osmo", chainId: "osmosis-1", denom: "uosmo", origin: "https://osmosis-api.polkachu.com", gasPrice: "0.1" },
] as const;

export type CosmosId = (typeof COSMOS_NETWORKS)[number]["id"];
