import { decide } from "@ipi/rom";

type Channel = "mainnet" | "transfer" | "checkout" | "vault" | "shared" | "lab";

function timing(limit?: number, attempted = false) {
  return { now: Date.now(), limit: limit === undefined ? null : Number.isSafeInteger(limit) && limit > 0 ? limit : 0, attempted };
}

function unavailable(channel: Channel, attempted: boolean): never {
  if (attempted) throw new Error("This payment, nonce or input was already submitted. Check the previous transaction before continuing.");
  throw new Error(channel === "checkout" ? "Checkout expired or wallet changed" : "Mainnet review expired");
}

export function reviewDeadline(channel: Channel, limit?: number, attempted = false): number {
  const review = decide("wallet-reviews", { deadline: 0, valid: false }, "open", { channel, ...timing(limit, attempted) });
  if (!review.valid) unavailable(channel, attempted);
  return review.deadline;
}

type Outcomes = Record<"matched" | "other", import("./mainnet-types.js").MainnetResult["state"]>;

export function mainnetReview(amount: bigint, fee: bigint, token: boolean, limit: number | undefined, attempted: boolean) {
  const review = decide<{ deadline: number; valid: boolean; total?: string; outcomes?: Outcomes }>(
    "wallet-reviews", { deadline: 0, valid: false }, "mainnet",
    { ...timing(limit, attempted), amount: String(amount), fee: String(fee), token },
  );
  if (!review.valid || !review.total || !review.outcomes) unavailable("mainnet", attempted);
  return { deadline: review.deadline, total: review.total, outcomes: review.outcomes };
}

export function reviewValid(deadline: number, current = true, matched = true, busy = false) {
  return decide("wallet-reviews", { deadline, valid: false }, "check", {
    now: Date.now(), current, matched, busy,
  }).valid;
}
