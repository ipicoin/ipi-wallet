import { describe, expect, it } from "vitest";
import { formatUnits } from "./format";

describe("asset display units", () => {
  it.each([
    ["000", 0, "ZERO", "0 ZERO"],
    ["000120", 0, "BAR", "120 BAR"],
    ["125", 2, "EURS", "1.25 EURS"],
    ["1000100", 6, "USDC", "1.0001 USDC"],
    ["1", 8, "WBTC", "0.00000001 WBTC"],
    ["12340000000000000001", 18, "POL", "12.340000000000000001 POL"],
    ["1", 255, "ERC", "0." + "0".repeat(254) + "1 ERC"],
    [(2n ** 256n - 1n).toString(), 18, "TOKEN", "115792089237316195423570985008687907853269984665640564039457.584007913129639935 TOKEN"],
  ] as const)("formats %s at precision %i exactly", (units, decimals, symbol, expected) => {
    expect(formatUnits(units, decimals, symbol)).toBe(expected);
  });

  it("rejects malformed or out-of-range data", () => {
    for (const units of ["", " ", "+1", "-2", "1.00", "1e9", "0x12"]) {
      expect(() => formatUnits(units, 6, "USDC")).toThrow("base units");
    }
    for (const decimals of [-1, 0.1, 256, Infinity, NaN]) {
      expect(() => formatUnits("1", decimals, "USDC")).toThrow("precision");
    }
  });
});
