import { decide } from "@ipi/rom";
import type { CardTransfer, RecoveryMode, TransferLookup } from "./transfer-types.js";
import type { CheckoutOutcome } from "./wallet-types.js";

// Project only state tags, local positions, timestamps and proof comparisons.
// Opaque IDs, amounts, addresses, checkout records and ciphertext stay local.
type State = CardTransfer["state"] | CheckoutOutcome["state"];
type Access = { mode: RecoveryMode; ready: boolean; write: boolean };
type Retention = { live: number[]; expires: number[]; next: number };
type Selection = { positions: number[]; evict: number | null };
type Progress = { steps: string[]; agreement: TransferLookup["match"]; timeout: number; interval: number };

export function access(mode: RecoveryMode, event: "check" | "enable" | "restored" | "absent" | "deleted" | "failure") {
  return decide<Access>("payment-recovery", { mode, ready: false, write: false }, "access", event);
}

export function retention(action: "sweep" | "index", stamps: number[], now = Date.now()) {
  if (!stamps.every(Number.isSafeInteger)) throw new Error("Invalid recovery timestamp");
  return decide<Retention>("payment-retention", { live: [], expires: [], next: 0 }, action, { now, stamps });
}

function validateStates(states: State[]) {
  if (!states.every(s => ["pending", "confirmed", "failed", "rejected", "unverified", "settled"].includes(s))) {
    throw new Error("Invalid recovery state");
  }
}

export function restore(transfers: State[], checkouts: State[], included: boolean[]) {
  validateStates(transfers);
  validateStates(checkouts);
  decide<Selection>("payment-history", { positions: [], evict: null }, "restore", { transfers, checkouts, included });
}

export function history(checkout: boolean, states: State[], view: "pending" | "list" | "insert", page = 0) {
  validateStates(states);
  return decide<Selection>("payment-history", { positions: [], evict: null }, "list", { checkout, states, view, page });
}

export function progress(
  channel: "checkout" | "transfer" | "vault", state: State, event: "submit" | "posted" | "recheck" | "receipt" | "proof",
  observation: { code?: number | null; sameHeight?: boolean; matches?: boolean | null; duplicate?: boolean } = {},
) {
  const { code = null, sameHeight = false, matches = null, duplicate = false } = observation;
  return decide<Progress>("payment-progress", { steps: [], agreement: "none", timeout: 0, interval: 0 }, "advance", {
    channel, state, event, code, same_height: sameHeight, matches, duplicate,
  });
}
