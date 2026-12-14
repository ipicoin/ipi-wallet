import { describe, expect, it } from "vitest";
import { bech32 } from "@scure/base";
import { parseIpiRequest, ipiRequest, QrParts } from "./payment-qr";
import { formatNative } from "./format";

const address = bech32.encode("ipi", bech32.toWords(new Uint8Array(20).fill(42)));
const one = "0.000000000000000001";
const message = ipiRequest(address, one);

describe("payment requests", () => {
  it("round trips a single aipi without floating point or changing the chain", () => {
    expect(parseIpiRequest(message)).toEqual({ address, amount: one });
    expect(parseIpiRequest(address)).toEqual({ address });
    expect(formatNative("bitcoin", "1")).toBe("0.00000001 BTC");
    expect(formatNative("ethereum", "1")).toBe("0.000000000000000001 ETH");
  });
  it.each(["0", "-1", "3e3", "0.", "0.0000000000000000001", "340282366920938463464"])("rejects amount %s", value => {
    expect(() => ipiRequest(address, value)).toThrow();
  });
  it("rejects unintended networks, fields and addresses", () => {
    for (const raw of ["https://example.com", message + "&amount=2", message.replace("ipi-testnet-1", "test"), address + "q"]) {
      expect(() => parseIpiRequest(raw)).toThrow();
    }
  });
  it("joins out-of-order parts once and rejects mixed or inconsistent input", async () => {
    const bytes = new TextEncoder().encode("YWJjZA");
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), b => b.toString(16).padStart(2, "0")).join("");
    const prefix = "IPIQR3:" + hash + ":";
    const parts = new QrParts();
    expect(await parts.add(prefix + "2/2:jZA")).toEqual({ count: 1, total: 2 });
    expect(await parts.add(prefix + "2/2:jZA")).toEqual({ count: 1, total: 2 });
    await expect(parts.add(address)).rejects.toThrow();
    await expect(parts.add(prefix + "2/2:invalid")).rejects.toThrow();
    await expect(parts.add(prefix + "3/2:chunk")).rejects.toThrow();
    await expect(parts.add(prefix + "1/3:chunk")).rejects.toThrow();
    expect((await parts.add(prefix + "1/2:YWJ")).text).toBe("IPIQR3:YWJjZA");
    await parts.add(prefix + "1/2:YWJ");
    await expect(parts.add(prefix + "2/2:jZB")).rejects.toThrow(/checksum/);
  });
});
