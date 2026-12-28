import { decide } from "@ipi/rom";
import { quantity, type EvmRpc } from "./evm-rpc.js";

const empty = { models: {} as Record<string, string>, price: "", priority: "", required: "", issue: null };
let catalog: Record<string, string> | undefined;
function model(chainId: number) {
  catalog ??= decide("evm-fees", empty, "models", null).models;
  return catalog[chainId];
}

export function supportsTransfers(chainId: number): boolean {
  return model(chainId) !== undefined;
}

type PaymentCall = { from: string; to: string; value: string; data: string };

export async function evmFees(chainId: number, rpc: EvmRpc, call?: PaymentCall) {
  const scheme = model(chainId);
  let latest = 0n, next: bigint, tip = 0n, estimate: bigint | undefined;
  if (scheme === "legacy") {
    next = quantity(await rpc("eth_gasPrice", []));
  } else if (scheme === "linea") {
    // Linea includes publication costs in the quote for this specific call.
    const quote = await rpc("linea_estimateGas", [call ?? { to: "0x" + "11".repeat(20), value: "0x0", data: "0x" }]);
    if (!quote || typeof quote !== "object" || !("gasLimit" in quote) ||
        !("baseFeePerGas" in quote) || !("priorityFeePerGas" in quote)) throw new Error("Invalid Linea gas estimate");
    estimate = quantity(quote.gasLimit);
    next = quantity(quote.baseFeePerGas);
    tip = quantity(quote.priorityFeePerGas);
  } else if (scheme === "dynamic") {
    const [fees, priority] = await Promise.all([
      rpc("eth_feeHistory", ["0x1", "latest", []]),
      rpc("eth_maxPriorityFeePerGas", []).then(quantity),
    ]);
    if (!fees || typeof fees !== "object" || !("baseFeePerGas" in fees) ||
        !Array.isArray(fees.baseFeePerGas) || fees.baseFeePerGas.length !== 2) throw new Error("Invalid EVM fee history");
    [latest, next] = fees.baseFeePerGas.map(quantity);
    tip = priority;
  } else throw new Error("Balance checks only on this network");
  const fees = decide("evm-fees", empty, "quote", {
    chain: chainId, latest: String(latest), next: String(next), tip: String(tip), estimate: estimate?.toString() ?? null,
  });
  if (fees.issue) throw new Error(fees.issue);
  return { type: scheme === "legacy" ? 0 as const : 2 as const, price: BigInt(fees.price),
    priority: BigInt(fees.priority), required: BigInt(fees.required), estimate };
}
