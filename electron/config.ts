import { IPI_CHAIN_ID, IPI_REST_TUNNEL, ipiRestOrigin } from "./ipi-network.ts";

export const CHAIN = Object.freeze({
  cosmosChainId: IPI_CHAIN_ID,
  baseDenom: "aipi",
  displayDenom: "IPI",
  decimals: 18,
  feeBase: "300000000000000",
  gasLimit: 200_000n,
  bech32Prefix: "ipi",
  publicKeyTypeUrl: "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey",
});

function secureEndpoint(name: string, fallback: string): string {
  const raw = process.env[name] ?? fallback;
  const endpoint = new URL(raw);
  if (endpoint.protocol !== "https:" || endpoint.username || endpoint.password || raw.includes("#") || raw.includes("?")) {
    throw new Error(`${name} must be an HTTPS URL without credentials, a query or a fragment`);
  }
  endpoint.pathname = endpoint.pathname.replace(/\/$/, "");
  return endpoint.toString().replace(/\/$/, "");
}

function financeEndpoint(): string {
  try {
    return ipiRestOrigin(process.env.IPI_REST_ENDPOINT ?? IPI_REST_TUNNEL);
  } catch {
    throw new Error("IPI_REST_ENDPOINT must be a trusted R1 HTTPS origin or " + IPI_REST_TUNNEL);
  }
}

// The deployed Checkout module requires the retired chain ID. No R1 release is recorded.
export const CHECKOUT_AVAILABLE = false;

// Legacy IDs and environment overrides belong to a different chain. R1 code 2 is IPID.
export const CARD_VAULT = Object.freeze({
  codeId: null as string | null,
  executeFeeBase: "1200000000000000",
  executeGasLimit: 800_000n,
  instantiateFeeBase: "2250000000000000",
  instantiateGasLimit: 1_500_000n,
});

export const PAYMENT_RELAY = Object.freeze({
  codeId: null as string | null,
  count: 5,
  setupFeeBase: "7500000000000000",
  setupGasLimit: 5_000_000n,
  paymentFeeBase: "7500000000000000",
  paymentGasLimit: 5_000_000n,
});

export const ENDPOINTS = Object.freeze({
  rest: financeEndpoint(),
  ethereumMainnet: secureEndpoint("IPI_ETHEREUM_MAINNET_RPC", "https://ethereum-rpc.publicnode.com"),
  bitcoinMainnet: secureEndpoint("IPI_BITCOIN_MAINNET_API", "https://mempool.space/api"),
});

export const NETWORK_ORIGINS = new Set(Object.values(ENDPOINTS).map((endpoint) => new URL(endpoint).origin));
