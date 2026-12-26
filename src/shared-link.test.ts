import { bech32 } from "@scure/base";
import { describe, expect, it } from "vitest";
import { ipiRequest, parseIpiRequest } from "./payment-qr";
import { parseSharedLink, sharedLink } from "./shared-link";

const address = (size: number, prefix = "ipi") => bech32.encode(prefix, bech32.toWords(new Uint8Array(size).fill(42)));
const vault = address(32);
const link = `ipi-vault:${vault}?chain=ipi-r1-finance-37905100-1&version=2`;

describe("shared wallet links", () => {
  it("binds the wallet address to R1 Finance and Vault V2 and supports manual address entry", () => {
    expect(sharedLink(vault)).toBe(link);
    expect(parseSharedLink(link)).toBe(vault);
    expect(parseSharedLink(vault)).toBe(vault);
  });

  it("keeps payment requests and wallet links separate", () => {
    expect(() => parseIpiRequest(link)).toThrow();
    expect(() => parseSharedLink(ipiRequest(vault))).toThrow();
    expect(() => parseSharedLink(ipiRequest(vault, "1"))).toThrow();
  });

  it("rejects account addresses, invalid checksums and noncanonical addresses", () => {
    for (const invalid of [
      "", address(20), address(31), address(33), address(32, "cosmos"), vault.toUpperCase(),
      vault.slice(0, -1) + (vault.endsWith("q") ? "p" : "q"),
    ]) {
      expect(() => sharedLink(invalid)).toThrow();
      expect(() => parseSharedLink(invalid)).toThrow();
      expect(() => parseSharedLink(link.replace(vault, invalid))).toThrow();
    }
  });

  it("rejects other networks, versions and ambiguous scanner input", () => {
    for (const invalid of [
      link.replace("ipi-r1-finance-37905100-1", "ipi-testnet-1"),
      link.replace("version=2", "version=1"), link.replace("&version=2", ""),
      link.replace("ipi-vault:", "ipi-vault://"), link.replace(vault, vault + "?chain=other"),
      link + "&version=2", link + "&amount=1", link + "&rest=https://example.com",
      link + "#fragment", link + "\n" + vault, " " + link, link + "\u0000",
    ]) {
      expect(() => parseSharedLink(invalid)).toThrow();
    }
  });
});
