import { quantity, type EvmRpc } from "./evm-rpc.js";

// Wallet policy, in gwei. L2s with additional settlement or operator fees
// require their own total-fee calculation before they can be enabled here.
const gwei = 1_000_000_000n;
const legacyPrices = new Map([
  [56, 10n], // BNB Smart Chain
  [1116, 150n], // Core
]);

const policies = new Map([
  [1, { maxPrice: 100n, maxTip: 5n, minTip: 0n }],
  [137, { maxPrice: 500n, maxTip: 150n, minTip: 25n }],
  [43114, { maxPrice: 150n, maxTip: 10n, minTip: 0n }],
  [100, { maxPrice: 100n, maxTip: 5n, minTip: 0n }],
  [14, { maxPrice: 2_000n, maxTip: 10n, minTip: 0n }], // Flare
  [25, { maxPrice: 1_000n, maxTip: 20n, minTip: 0n }], // Cronos
  [143, { maxPrice: 500n, maxTip: 20n, minTip: 0n }], // Monad
  [146, { maxPrice: 250n, maxTip: 10n, minTip: 0n }], // Sonic
  [1030, { maxPrice: 100n, maxTip: 10n, minTip: 0n }], // Conflux eSpace
  [1329, { maxPrice: 250n, maxTip: 10n, minTip: 0n }], // Sei EVM
  [80094, { maxPrice: 50n, maxTip: 5n, minTip: 0n }], // Berachain
]);

export function supportsTransfers(chainId: number): boolean {
  return policies.has(chainId) || legacyPrices.has(chainId);
}

export async function evmFees(chainId: number, rpc: EvmRpc) {
  const legacyLimit = legacyPrices.get(chainId);
  if (legacyLimit !== undefined) {
    const price = quantity(await rpc("eth_gasPrice", []));
    if (price <= 0n || price > legacyLimit * gwei) throw new Error("Gas price outside wallet limits");
    return { type: 0 as const, price, required: price, priority: 0n };
  }
  const limits = policies.get(chainId);
  if (!limits) throw new Error("Balance checks only on this network");
  const [fees, tip] = await Promise.all([
    rpc("eth_feeHistory", ["0x1", "latest", []]),
    rpc("eth_maxPriorityFeePerGas", []).then(quantity),
  ]);
  if (!fees || typeof fees !== "object" || !("baseFeePerGas" in fees) ||
      !Array.isArray(fees.baseFeePerGas) || fees.baseFeePerGas.length !== 2) throw new Error("Invalid EVM fee history");
  const [latest, next] = fees.baseFeePerGas.map(quantity);
  const priority = tip < limits.minTip * gwei ? limits.minTip * gwei : tip;
  if (latest <= 0n || next <= 0n || priority <= 0n || priority > limits.maxTip * gwei) {
    throw new Error("EVM fee quote outside wallet limits");
  }
  const required = next + priority;
  const ceiling = limits.maxPrice * gwei;
  // Polygon can quote a 250 gwei base. Let only the optional headroom
  // shrink under the cap, never the required fee or the priority payment.
  // Cronos may charge the entire fee cap. Do not double its base fee.
  const buffered = chainId === 25 ? required : required + next;
  const price = chainId === 137 && buffered > ceiling ? ceiling : buffered;
  if (required > price || price > ceiling) throw new Error("EVM maximum fee exceeds the wallet limit");
  return { type: 2 as const, price, priority, required };
}
