import { decide } from "@ipi/rom";

export function nativePolicy(action: string, facts: string | Record<string, string | number | boolean | null>) {
  const plan = decide("native-payments", { fee: "", reserve: "", gas: 0, deadline: "", issue: null }, action, facts);
  if (plan.issue) throw new Error(plan.issue);
  return plan;
}

export function nativeAmount(network: "cosmos" | "xrp" | "tron", amount: bigint) {
  nativePolicy("amount", { network, value: typeof amount === "bigint" ? String(amount) : "" });
}
