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

  pending(): CheckoutEntry[] {
    return Array.from(this.#entries.values()).filter(({ result }) =>
      result.state === "pending" || result.state === "unverified").map(entry => structuredClone(entry));
  }

  existing(id: string): CheckoutOutcome | null {
    const entry = this.#entries.get(id);
    return entry ? { ...entry.result } : null;
  }

  list(): CheckoutOutcome[] {
    return Array.from(this.#entries.values(), item => ({ ...item.result })).reverse();
  }

  assertAvailable(request: CheckoutRequest): void {
    if (this.#entries.has(request.checkout_id)) throw new Error("Checkout already submitted. Check the original transaction below.");
    if (this.#entries.size >= 100) throw new Error("The session limit of 100 checkout receipts has been reached");
  }

  async submit(request: CheckoutRequest, bytes: Uint8Array, txHash: string): Promise<CheckoutOutcome> {
    this.assertAvailable(request);
    txHash = signedHash(bytes, txHash);
    const result: CheckoutOutcome = { checkoutId: request.checkout_id, txHash, state: "pending", height: null, code: null };
    const { terminal_signature: _, ...evidence } = request;
    const entry = { request: evidence, result, createdAt: Date.now() };
    this.persist?.([...this.pending(), structuredClone(entry)], true);
    this.#entries.set(request.checkout_id, entry);
    const code = await postOnce(bytes, txHash);
    this.#current(entry);
    if (code !== null && code !== 0 && result.state === "pending") {
      result.state = "rejected";
      result.code = code;
      this.persist?.(this.pending(), false);
    }
    return { ...result };
  }

  async check(id: unknown): Promise<CheckoutOutcome> {
    const entry = typeof id === "string" && this.#entries.get(id);
    if (!entry) throw new Error("Unknown checkout in this session");
    const { request, result } = entry;
    if (result.state !== "pending" && result.state !== "unverified") return { ...result };
    const receipt = await lookup(result.txHash);
    this.#current(entry);
    if (result.state === "pending") {
      result.height = receipt.height;
      result.code = receipt.code;
      result.state = receipt.code === 0 ? "unverified" : "failed";
      this.persist?.(this.pending(), false);
    }
    if (result.state === "unverified" && receipt.height === result.height && receipt.code === 0) {
      verifyCheckoutReceipt(request, receipt.events);
      await verifyCheckoutSettlement(request, receipt.height);
      this.#current(entry);
      result.state = "settled";
      this.persist?.(this.pending(), false);
    }
    return { ...result };
  }
}
