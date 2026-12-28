import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "svelte/server";
import type { TransferLookup } from "../electron/transfer-types";
import TransferResult from "./TransferResult.svelte";
import TransferRow from "./TransferRow.svelte";
import { hasOlder, outgoing } from "./card-transfers";
import { formatIpi } from "./format";

const lookupResult = (result: TransferLookup) => render(TransferResult, { props: { result } }).body;
const transferRow = (transfer: CardTransfer, open: boolean) =>
  render(TransferRow, { props: { transfer, open, refreshBalance: () => {} } }).body;

describe("IPI amounts", () => {
  it.each([
    ["0", "0 IPI"],
    ["1", "0.000000000000000001 IPI"],
    ["300000000000000", "0.0003 IPI"],
    ["300000000000001", "0.000300000000000001 IPI"],
    ["1000000000000000000", "1 IPI"],
    ["1000000999999999999", "1.000000999999999999 IPI"],
    [(2n ** 128n - 1n).toString(), "340282366920938463463.374607431768211455 IPI"],
  ])("formats %s base units without rounding", (amount, display) => {
    expect(formatIpi(amount)).toBe(display);
  });
});

describe("IPI transaction lookup", () => {
  const found = { txHash: "42".repeat(32), height: "245", code: 0 };

  it.each([
    ["none", "cannot confirm your payment"],
    ["hash", "details could not be compared"],
    ["verified", "Sender, recipient, amount and fee match"],
    ["mismatch", "conflict with the signed transfer"],
  ] as const)("separates indexed execution from the local review (%s)", (match, message) => {
    const result = lookupResult({ ...found, match });
    expect(result).toContain("Executed in block 245 · Code 0");
    expect(result).toContain("Card review");
    expect(result).toContain(message);
    expect(result.includes('class="mismatch"')).toBe(match === "mismatch");
    expect(result).not.toContain("Check settlement");
    expect(result).not.toContain("<button");
  });

  it("leaves the status unknown for an unindexed local hash", () => {
    const result = lookupResult({ ...found, match: "hash", height: null, code: null });
    expect(result).toContain("Status unknown");
    expect(result).toContain("hash matches");
    expect(result).not.toContain("Executed");
  });

  it("preserves failure codes even when the reviewed details match", () => {
    const result = lookupResult({ ...found, match: "verified", code: 7 });
    expect(result).toContain("Failed in block 245 · Code 7");
    expect(result).toContain("match the signed transfer");
  });
});

describe("personal transfer receipts", () => {
  const entry: CardTransfer = {
    sender: "ipi1sender", recipient: "ipi1recipient", createdAt: 1234567890000,
    amount: "1", fee: "300000000000000", txHash: "42".repeat(32),
    code: null, height: null, state: "pending",
  };

  afterEach(() => { vi.unstubAllGlobals(); });

  it("only exposes local receipts and older pages belonging to the active card", async () => {
    const other = { ...entry, sender: "another-card" };
    const listCardTransfers = vi.fn().mockResolvedValueOnce([entry, other]).mockResolvedValueOnce([other]);
    vi.stubGlobal("window", { ipiDesktop: { listCardTransfers } });
    expect(await outgoing(entry.sender, 0)).toEqual([entry]);
    expect(await hasOlder(entry.sender, 0)).toBe(false);
    expect(listCardTransfers.mock.calls).toEqual([[entry.sender, 0], [entry.sender, 1]]);
  });

  it("preserves the latest local receipt if history fails without leaking it to another card", async () => {
    const listCardTransfers = vi.fn().mockRejectedValue(new Error("Local history unavailable"));
    vi.stubGlobal("window", { ipiDesktop: { listCardTransfers } });
    expect(await outgoing(entry.sender, 0, entry)).toEqual([entry]);
    expect(await outgoing("another-card", 0, entry)).toEqual([]);
    await expect(outgoing(entry.sender, 0)).rejects.toThrow("Local history unavailable");
    expect(await hasOlder(entry.sender, 0)).toBe(true);
  });

  it("offers a read-only check for an ambiguous result and shows the exact amount", () => {
    const row = transferRow(entry, true);
    expect(row).toContain("Unconfirmed");
    expect(row).toContain("Check status");
    expect(row).toContain("0.000000000000000001 IPI");
    expect(row).toContain("0.0003 IPI");
    expect(row).toContain(entry.txHash);
    expect(row).toContain("Copy hash");
  });

  it.each([
    ["confirmed", "195", 0, "Confirmed", "Block 195"],
    ["failed", "196", 7, "Failed on-chain", "Block 196 · Code 7"],
    ["rejected", null, 9, "Rejected", "Code 9"],
  ] as const)("distinguishes %s receipts without offering a retry", (state, height, code, label, detail) => {
    const row = transferRow({ ...entry, state, height, code }, false);
    expect(row).toContain(label);
    expect(row).toContain(detail);
    expect(row).not.toContain("Check status");
    expect(row).not.toContain("Block null");
  });

  it("escapes addresses before interpolating receipt markup", () => {
    const row = transferRow({ ...entry, recipient: "<img src=x>" }, false);
    expect(row).not.toContain("<img");
    expect(row).toContain("<code>&lt;img src=x></code>");
  });
});
