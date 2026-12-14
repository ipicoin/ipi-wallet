import { quantity, type EvmRpc } from "./evm-rpc.js";

// Wallet policy, in gwei. L2s with additional settlement or operator fees
// require their own total-fee calculation before they can be enabled here.
const gwei = 1_000_000_000n;
const legacyPrices = new Map([
  [56, 10n], // BNB Smart Chain
  [1116, 150n], // Core
  [2222, 10n], // Kava EVM
  [8217, 100n], // Kaia
  [42161, 1n], // Arbitrum One
  [42793, 5n], // Etherlink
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
  [1030, { maxPrice: 100n, maxTip: 50n, minTip: 0n }], // Conflux eSpace
  [1329, { maxPrice: 250n, maxTip: 10n, minTip: 0n }], // Sei EVM
  [59144, { maxPrice: 5n, maxTip: 2n, minTip: 0n }], // Linea
  [80094, { maxPrice: 50n, maxTip: 5n, minTip: 0n }], // Berachain
]);

export function supportsTransfers(chainId: number): boolean {
  return policies.has(chainId) || legacyPrices.has(chainId);
}

type PaymentCall = { from: string; to: string; value: string; data: string };

export async function evmFees(chainId: number, rpc: EvmRpc, call?: PaymentCall) {
  const legacyLimit = legacyPrices.get(chainId);
  if (legacyLimit !== undefined) {
    const price = quantity(await rpc("eth_gasPrice", []));
    if (price <= 0n || price > legacyLimit * gwei) throw new Error("Gas price outside wallet limits");
    return { type: 0 as const, price, required: price, priority: 0n };
  }
  const limits = policies.get(chainId);
  if (!limits) throw new Error("Balance checks only on this network");
  // Linea includes the publication cost in a calldata-dependent priority
  // fee. Require the exact call for transfers. The public metadata probe
  // omits the sender and checks a zero-value estimate only.
  if (chainId === 59144) {
    const quote = await rpc("linea_estimateGas", [call ?? { to: "0x" + "11".repeat(20), value: "0x0", data: "0x" }]);
    if (!quote || typeof quote !== "object" || !("gasLimit" in quote) ||
        !("baseFeePerGas" in quote) || !("priorityFeePerGas" in quote)) throw new Error("Invalid Linea gas estimate");
    const estimate = quantity(quote.gasLimit);
    const base = quantity(quote.baseFeePerGas);
    const priority = quantity(quote.priorityFeePerGas);
    const price = base * 2n + priority;
    if (estimate < 21_000n || base <= 0n || priority <= 0n ||
        priority > limits.maxTip * gwei || price > limits.maxPrice * gwei) {
      throw new Error("Linea fee quote outside wallet limits");
    }
    return { type: 2 as const, price, required: base + priority, priority, estimate };
  }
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
  // On Polygon and Flare the next base alone may exceed half the cap.
  // Trim only optional headroom, never the required fee or priority.
  // Cronos may charge the entire fee cap. Do not double its base fee.
  const buffered = chainId === 25 ? required : required + next;
  const price = (chainId === 137 || chainId === 14) && buffered > ceiling ? ceiling : buffered;
  if (required > price || price > ceiling) throw new Error("EVM maximum fee exceeds the wallet limit");
  return { type: 2 as const, price, priority, required };
}
