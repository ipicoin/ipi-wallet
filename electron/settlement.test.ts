import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { verifyCheckoutReceipt, verifyCheckoutSettlement } from "./checkout.js";
import type { CheckoutRequest } from "./checkout-types.js";
import { ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import { Settlements, type CheckoutEntry } from "./settlement.js";

// Exercise the real POST/lookup logic. Request verification and the module
// query are covered independently with the Go vector in checkout.test.ts.
vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
vi.mock("./checkout.js", () => ({ verifyCheckoutReceipt: vi.fn(), verifyCheckoutSettlement: vi.fn() }));
const fetch = vi.mocked(fetchJson);
const receipt = vi.mocked(verifyCheckoutReceipt);
const settlement = vi.mocked(verifyCheckoutSettlement);
const url = ENDPOINTS.rest + "/cosmos/tx/v1beta1/txs";
const checkoutId = "sale-42";
const request = { checkout_id: checkoutId } as CheckoutRequest;
const bytes = Buffer.from("synthetic signed transaction");
const txHash = createHash("sha256").update(bytes).digest("hex").toUpperCase();
const events = [{ type: "ipi_checkout_settled" }];
const response = (code = 0, height = "0") => ({ tx_response: { txhash: txHash, code, height, events } });
const pending = { checkoutId, txHash, state: "pending", height: null, code: null };
const settled = { checkoutId, txHash, state: "settled", height: "65", code: 0 };
let ledger: Settlements;

beforeEach(() => {
  vi.resetAllMocks();
  fetch.mockResolvedValue(response());
  settlement.mockResolvedValue(undefined);
  ledger = new Settlements();
});

describe("checkout settlement history", () => {
  it("discards mismatched bytes before creating a session receipt", async () => {
    await expect(ledger.submit(request, bytes, "00".repeat(32))).rejects.toThrow(/hash/);
    expect(ledger.list()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the original hash after a lost POST and verifies both proofs without a second broadcast", async () => {
    fetch.mockRejectedValueOnce(new Error("timeout")).mockRejectedValueOnce(new Error("HTTP 404"))
      .mockResolvedValueOnce(response(0, "65"));
    expect(await ledger.submit(request, bytes, txHash)).toEqual(pending);
    await expect(ledger.check(checkoutId)).rejects.toThrow("HTTP 404");
    expect(ledger.existing(checkoutId)).toEqual(pending);
    expect(await ledger.check(checkoutId)).toEqual(settled);
    expect(receipt).toHaveBeenCalledWith(request, events);
    expect(settlement).toHaveBeenCalledWith(request, "65");
    expect(await ledger.check(checkoutId)).toEqual(settled);
    await expect(ledger.submit(request, bytes, txHash)).rejects.toThrow(/already submitted/);
    expect(fetch.mock.calls).toEqual([
      [url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ tx_bytes: bytes.toString("base64"), mode: "BROADCAST_MODE_SYNC" }) }],
      [url + "/" + txHash], [url + "/" + txHash],
    ]);
    expect(settlement).toHaveBeenCalledTimes(1);
  });

  it("retains an unverified outcome until both proofs match the same height", async () => {
    await ledger.submit(request, bytes, txHash);
    fetch.mockResolvedValue(response(0, "65"));
    receipt.mockImplementationOnce(() => { throw new Error("event mismatch"); });
    await expect(ledger.check(checkoutId)).rejects.toThrow(/event mismatch/);
    expect(settlement).not.toHaveBeenCalled();
    const unverified = { ...settled, state: "unverified" };
    expect(ledger.list()).toEqual([unverified]);
    settlement.mockRejectedValueOnce(new Error("wrong merchant"));
    await expect(ledger.check(checkoutId)).rejects.toThrow(/wrong merchant/);
    expect(ledger.existing(checkoutId)).toEqual(unverified);
    for (const changed of [response(0, "66"), response(7, "65")]) {
      fetch.mockResolvedValueOnce(changed);
      expect(await ledger.check(checkoutId)).toEqual(unverified);
    }
    expect(settlement).toHaveBeenCalledTimes(1);
    expect(await ledger.check(checkoutId)).toEqual(settled);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("reserves the ID before submission, returns copies and ignores a late rejection after inclusion", async () => {
    let finish!: (value: unknown) => void;
    fetch.mockReturnValueOnce(new Promise(resolve => { finish = resolve; })).mockResolvedValueOnce(response(0, "65"));
    const submitted = ledger.submit(request, bytes, txHash);
    expect(() => ledger.assertAvailable(request)).toThrow(/already submitted/);
    await expect(ledger.submit(request, bytes, txHash)).rejects.toThrow(/already submitted/);
    ledger.list()[0].txHash = "changed";
    ledger.existing(checkoutId)!.state = "failed";
    expect(ledger.list()).toEqual([pending]);
    expect(await ledger.check(checkoutId)).toEqual(settled);
    finish(response(17));
    expect(await submitted).toEqual(settled);
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("distinguishes rejection before inclusion and failure on chain, both final", async () => {
    fetch.mockResolvedValueOnce(response(11));
    const rejected = { ...pending, state: "rejected", code: 11 };
    expect(await ledger.submit(request, bytes, txHash)).toEqual(rejected);
    expect(await ledger.check(checkoutId)).toEqual(rejected);
    expect(fetch).toHaveBeenCalledTimes(1);
    ledger = new Settlements();
    await ledger.submit(request, bytes, txHash);
    fetch.mockResolvedValueOnce(response(9, "65"));
    const failed = { ...settled, state: "failed", code: 9 };
    expect(await ledger.check(checkoutId)).toEqual(failed);
    expect(await ledger.check(checkoutId)).toEqual(failed);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(receipt).not.toHaveBeenCalled();
    expect(settlement).not.toHaveBeenCalled();
  });

  it("restores unverified evidence after restart and ignores a different block", async () => {
    let saved: CheckoutEntry[] = [];
    const persist = (entries: CheckoutEntry[]) => { saved = entries; };
    ledger = new Settlements([], persist);
    await ledger.submit({ ...request, terminal_signature: "do not store" }, bytes, txHash);
    expect(saved[0].request).toEqual(request);
    fetch.mockResolvedValueOnce(response(0, "65"));
    settlement.mockRejectedValueOnce(new Error("not indexed"));
    await expect(ledger.check(checkoutId)).rejects.toThrow("not indexed");
    ledger.reset();
    ledger = new Settlements(saved, persist);
    expect(ledger.list()[0]).toMatchObject({ state: "unverified", height: "65" });
    fetch.mockResolvedValueOnce(response(0, "66")).mockResolvedValueOnce(response(0, "65"));
    expect(await ledger.check(checkoutId)).toMatchObject({ state: "unverified" });
    expect(await ledger.check(checkoutId)).toEqual(settled);
    expect(saved).toEqual([]);
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("stops a late proof from updating the journal after the card changes", async () => {
    const persist = vi.fn();
    ledger = new Settlements([], persist);
    await ledger.submit(request, bytes, txHash);
    fetch.mockResolvedValueOnce(response(0, "65"));
    const check = ledger.check(checkoutId);
    ledger.reset();
    await expect(check).rejects.toThrow(/session changed/);
    expect(persist).toHaveBeenCalledTimes(1);
    expect(settlement).not.toHaveBeenCalled();
  });

  it("does not query unknown or malformed IDs, even if they look like a hash", async () => {
    for (const id of [null, {}, 42, txHash, "__proto__", checkoutId]) {
      await expect(ledger.check(id)).rejects.toThrow(/Unknown checkout/);
    }
    expect(ledger.existing(checkoutId)).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});
