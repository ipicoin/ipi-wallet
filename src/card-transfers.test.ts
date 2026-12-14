import { describe, expect, it } from "vitest";
import { transferRow } from "./card-transfers";
import { formatIpi } from "./format";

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

describe("personal transfer receipts", () => {
  const entry: CardTransfer = {
    sender: "ipi1sender", recipient: "ipi1recipient", createdAt: 1234567890000,
    amount: "1", fee: "300000000000000", txHash: "42".repeat(32),
    code: null, height: null, state: "pending",
  };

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
    expect(row).toContain("&lt;img src=x&gt;");
  });
});
