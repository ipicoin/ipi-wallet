import { decide } from "@ipi/rom";

const initial = { size: 0, rate: 0, fee: 0, change: 0, index: null as number | null, valid: false };

export function feeRate(symbol: string, quote: unknown) {
  const { valid, rate } = decide("utxo-payments", initial, "rate", {
    symbol, quote: typeof quote === "number" && Number.isSafeInteger(quote) && quote >= 0 ? quote : 0,
  });
  if (!valid) throw new Error((symbol === "BTC" ? "Bitcoin" : symbol) + " fee quote outside wallet limits");
  return BigInt(rate);
}

type Budget = { minimum: bigint; maximum: bigint; oneOutput: number; twoOutputs: number; symbol: string };

export function selectInput<T extends { value: bigint }>(chain: Budget, coins: T[], amount: bigint, rate: bigint) {
  // All supported UTXO adapters reject values outside the safe integer range on receipt.
  const plan = decide("utxo-payments", { ...initial, rate: Number(rate) }, "select", {
    values: coins.map(c => Number(c.value)), amount: String(amount), minimum: Number(chain.minimum),
    maximum: Number(chain.maximum), single: chain.oneOutput, double: chain.twoOutputs,
  });
  if (!plan.valid || plan.index === null) throw new Error(chain.symbol === "BTC"
    ? "A single confirmed Bitcoin input must cover the amount and fees without dust change"
    : "One confirmed " + chain.symbol + " input must cover the amount and fee without dust change");
  return { input: coins[plan.index], size: plan.size, fee: BigInt(plan.fee), change: BigInt(plan.change) };
}

export function inputCurrent(symbol: string, rate: bigint, current: bigint, unspent: boolean) {
  return decide("utxo-payments", { ...initial, rate: Number(rate) }, "check", {
    bitcoin: symbol === "BTC", current: Number(current), unspent,
  }).valid;
}
