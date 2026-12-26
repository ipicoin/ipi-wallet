import { describe, expect, it } from "vitest";
import { bech32 } from "@scure/base";
import { parseIpiRequest, ipiRequest, qrLines, QrParts } from "./payment-qr";
import { formatNative } from "./format";

const address = bech32.encode("ipi", bech32.toWords(new Uint8Array(20).fill(42)));
const one = "0.000000000000000001";
const message = ipiRequest(address, one);

describe("payment requests", () => {
  it("round trips a single aipi without floating point or changing the chain", () => {
    expect(parseIpiRequest(message)).toEqual({ address, amount: one });
    expect(message).toBe(`ipi:${address}?chain=ipi-r1-finance-37905100-1&amount=${one}`);
    expect(ipiRequest(address)).toBe(`ipi:${address}?chain=ipi-r1-finance-37905100-1`);
    expect(parseIpiRequest(ipiRequest(address))).toEqual({ address });
    const vault = bech32.encode("ipi", bech32.toWords(new Uint8Array(32).fill(42)));
    expect(parseIpiRequest(ipiRequest(vault))).toEqual({ address: vault });
    expect(formatNative("bitcoin", "1")).toBe("0.00000001 BTC");
    expect(formatNative("ethereum", "1")).toBe("0.000000000000000001 ETH");
  });
  it.each(["", "0", "-1", "3e3", "0.", "0.0000000000000000001", "340282366920938463464"])("rejects amount %s", value => {
    expect(() => ipiRequest(address, value)).toThrow();
  });
  it("rejects unintended networks, fields and addresses", () => {
    for (const raw of [
      "https://example.com", address, `ipi:${address}`, message + "&amount=2",
      message.replace("ipi-r1-finance-37905100-1", "ipi-testnet-1"),
      message.replace("ipi-r1-finance-37905100-1", "other"), message + "&chain=ipi-testnet-1",
      message.replace(address, address + "q"), ipiRequest(address) + "&amount=",
    ]) {
      expect(() => parseIpiRequest(raw)).toThrow();
    }
  });
  it("stages complete scanner batches atomically and reports missing frames", async () => {
    const encoded = "YWJjZA";
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded));
    const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
    const [a, b, c] = ["YW", "Jj", "ZA"].map((chunk, index) => `IPIQR3:${hash}:${index + 1}/3:${chunk}`);
    const parts = new QrParts();
    const pretty = '{\n  "merchant_id": "test"\n}';
    expect(qrLines(pretty)).toEqual([pretty]);
    expect(await parts.addBatch(qrLines(c + "\r\n" + c))).toEqual({ count: 1, total: 3 });
    expect(parts.missing()).toEqual([1, 2]);
    for (const extra of [address, a + "X", a.replace(hash, "0".repeat(64))]) {
      await expect(parts.addBatch([a, b, extra])).rejects.toThrow();
      expect(parts.missing()).toEqual([1, 2]);
    }
    await expect(parts.addBatch([a, b + "X"])).rejects.toThrow(/checksum/);
    expect(parts.missing()).toEqual([1, 2]);
    const result = await parts.addBatch(qrLines(" " + b + "\n\n" + a + "\r\n" + a));
    expect(result).toEqual({ text: "IPIQR3:" + encoded, count: 3, total: 3 });
    expect(parts.missing()).toEqual([]);
  });

  it("bounds multipart input before requesting review", async () => {
    const parts = new QrParts();
    const prefix = "IPIQR3:" + "0".repeat(64) + ":";
    const large = Array.from({ length: 86 }, (_, i) => prefix + (i + 1) + "/86:" + "a".repeat(2048));
    await expect(parts.addBatch(large)).rejects.toThrow(/size/);
    await expect(parts.addBatch(Array(129).fill(large[0]))).rejects.toThrow(/128/);
    await expect(parts.add(prefix + "0/2:A")).rejects.toThrow(/multipart/);
    await expect(parts.addBatch([])).rejects.toThrow();
    expect(parts.missing()).toEqual([]);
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
