import { decide } from "@ipi/rom";
import { recordPayment } from "./payment-state.js";
import { history, progress } from "./recovery-plan.js";
import { verifyCheckoutReceipt, verifyCheckoutSettlement } from "./checkout.js";
import type { CheckoutEvidence, CheckoutRequest } from "./checkout-types.js";
import { lookup, postOnce, signedHash } from "./transactions.js";
import type { CheckoutOutcome } from "./wallet-types.js";

export type CheckoutEntry = { request: CheckoutEvidence; result: CheckoutOutcome; createdAt: number };

// A lost POST reply must leave a hash to check. Settlement additionally needs
// the indexed receipt and the matching checkout record from the module.
export class Settlements {
  #entries = new Map<string, CheckoutEntry>();

  constructor(saved: CheckoutEntry[] = [], private readonly persist?: (entries: CheckoutEntry[], beforePost: boolean) => void) {
    for (const entry of saved) this.#entries.set(entry.result.checkoutId, structuredClone(entry));
  }

  reset(): void {
    this.#entries.clear();
  }

  #current(entry: CheckoutEntry): void {
    if (this.#entries.get(entry.result.checkoutId) !== entry) throw new Error("The wallet session changed");
  }

  #select(view: "pending" | "list") {
    const entries = Array.from(this.#entries.values());
    const { positions } = history(true, entries.map(row => row.result.state), view);
    return positions.map(i => entries[i]);
  }

  pending(): CheckoutEntry[] {
    return this.#select("pending").map(entry => structuredClone(entry));
  }

  existing(id: string): CheckoutOutcome | null {
    const entry = this.#entries.get(id);
    return entry ? { ...entry.result } : null;
  }

  list(): CheckoutOutcome[] {
    return this.#select("list").map(item => ({ ...item.result }));
  }

  assertAvailable(request: CheckoutRequest): void {
    const { issue } = decide("checkout-terms", { issue: null }, "submit", {
      duplicate: this.#entries.has(request.checkout_id), count: this.#entries.size,
    });
    if (issue) throw new Error(issue);
  }

  async submit(request: CheckoutRequest, bytes: Uint8Array, txHash: string): Promise<CheckoutOutcome> {
    this.assertAvailable(request);
    txHash = signedHash(bytes, txHash);
    const result: CheckoutOutcome = { checkoutId: request.checkout_id, txHash, state: "pending", height: null, code: null };
    recordPayment(result, "submit");
    const { terminal_signature: _, ...evidence } = request;
    const entry = { request: evidence, result, createdAt: Date.now() };
    this.persist?.([...this.pending(), structuredClone(entry)], true);
    this.#entries.set(request.checkout_id, entry);
    const code = await postOnce(bytes, txHash);
    this.#current(entry);
    if (progress("checkout", result.state, "posted", { code }).steps.includes("reject")) {
      recordPayment(result, "reject", code);
      this.persist?.(this.pending(), false);
    }
    return { ...result };
  }

  async check(id: unknown): Promise<CheckoutOutcome> {
    const entry = typeof id === "string" && this.#entries.get(id);
    if (!entry) throw new Error("Unknown checkout in this session");
    const { request, result } = entry;
    if (!progress("checkout", result.state, "recheck").steps.includes("lookup")) return { ...result };
    const receipt = await lookup(result.txHash);
    this.#current(entry);
    const observation = () => ({ code: receipt.code, sameHeight: receipt.height === result.height });
    const { steps } = progress("checkout", result.state, "receipt", observation());
    if (steps.includes("include")) {
      recordPayment(result, "include", { code: receipt.code, height: receipt.height });
      this.persist?.(this.pending(), false);
    }
    if (steps.includes("verify")) {
      verifyCheckoutReceipt(request, receipt.events);
      await verifyCheckoutSettlement(request, receipt.height);
      this.#current(entry);
      const proof = progress("checkout", result.state, "proof", observation());
      if (proof.steps.includes("settle")) {
        recordPayment(result, "settle", receipt.height);
        this.persist?.(this.pending(), false);
      }
    }
    return { ...result };
  }
}
