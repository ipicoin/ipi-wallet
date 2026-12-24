import { expect, it } from "vitest";
import type { AssetCatalog } from "../electron/evm-types";
import { readPortfolio, resolvePortfolioEntry, savePortfolio } from "./portfolio-accounts";

const xrp = { networkKey: "xrp" };
const polygon = { networkKey: "evm-137" };
const contract = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const usdc = { networkKey: "evm-1", contract };
const catalog: AssetCatalog = {
  evm: [
    { chainId: 1, name: "Ethereum", symbol: "ETH", transfers: true },
    { chainId: 137, name: "Polygon PoS", symbol: "POL", transfers: true },
  ],
  watch: [
    { id: "xrp", name: "XRP Ledger", symbol: "XRP", decimals: 6, exampleHint: "r…" },
    { id: "solana", name: "Solana", symbol: "SOL", decimals: 9, exampleHint: "Base58" },
  ],
  tokens: [{ chainId: 1, contract, symbol: "USDC", decimals: 6 }],
};

function fixture() {
  const data = new Map<string, string>();
  const storage: Storage = {
    get length() { return data.size; },
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); },
    removeItem: key => { data.delete(key); },
    clear: () => data.clear(),
  };
  return storage;
}

it("keeps each card's choices separate, ordered and unique across reloads", () => {
  const storage = fixture();
  savePortfolio("card-a", [xrp, usdc, polygon, { networkKey: "XRP" },
    { networkKey: "evm-1", contract: contract.toLowerCase() }, { ...polygon, contract }], storage);
  expect(storage.key(0)).not.toContain("card-a");
  expect(readPortfolio("card-b", storage)).toEqual([]);
  savePortfolio("card-b", [polygon], storage);
  const lower = contract.toLowerCase();
  expect(readPortfolio("card-a", storage)).toEqual([
    xrp, { ...usdc, contract: lower }, polygon, { ...polygon, contract: lower },
  ]);
  savePortfolio("card-a", [], storage);
  expect(readPortfolio("card-a", storage)).toEqual([]);
  expect(storage.length).toBe(1);
  expect(readPortfolio("card-b", storage)).toEqual([polygon]);
});

it("rejects malformed or oversized local data and ignores unrelated or injected fields", () => {
  const storage = fixture();
  savePortfolio("a", [xrp], storage);
  const key = storage.key(0)!;
  for (const raw of ["null", "[]", "false", "{", "{}", JSON.stringify([xrp, "x".repeat(400000)]),
    JSON.stringify(Array(5000).fill(xrp))]) {
    storage.setItem(key, raw);
    expect(readPortfolio("a", storage)).toEqual([]);
  }
  storage.setItem(key, JSON.stringify([
    {}, null, 2, ["xrp"], { ...polygon, address: "ignored" }, { ...usdc, symbol: "ETH" },
    { networkKey: "evm-01" }, { networkKey: "evm-0" }, { networkKey: "evm-9007199254740992" },
    { networkKey: "solana" }, { networkKey: "evm-1" }, { networkKey: "bitcoin" }, { networkKey: "ipi" },
    { ...xrp, contract }, { ...polygon, contract: "" }, { ...polygon, contract: null }, xrp,
  ]));
  expect(readPortfolio("a", storage)).toEqual([xrp]);
});

it("keeps safe custom labels for display only and never trusts them for presets or native coins", () => {
  const storage = fixture();
  const custom = { ...polygon, contract: contract.toLowerCase(), customSymbol: "example-2.0_v1" };
  savePortfolio("a", [custom, { ...usdc, customSymbol: "BTC" }, { ...xrp, customSymbol: "ETH" }], storage);
  const entries = readPortfolio("a", storage);
  expect(entries[0]).toEqual(custom);
  expect(entries[2]).toEqual(xrp);
  expect(resolvePortfolioEntry(catalog, entries[0])).toMatchObject({
    name: "0xa0b869…06eb48", symbol: "example-2.0_v1", custom: true,
  });
  expect(resolvePortfolioEntry(catalog, entries[1])).toEqual({
    entry: usdc, network: "Ethereum", symbol: "USDC", name: "USDC", custom: false,
  });
  for (const customSymbol of ["<script>", "test ", "x".repeat(33), "-ETH", ""]) {
    savePortfolio("a", [{ ...custom, customSymbol }], storage);
    const [saved] = readPortfolio("a", storage);
    expect(saved).toEqual({ ...polygon, contract: custom.contract });
    expect(resolvePortfolioEntry(catalog, saved)?.symbol).toBe("ERC-20");
  }
});

it("surfaces storage failures without overwriting existing preferences", () => {
  const storage = fixture();
  savePortfolio("a", [xrp], storage);
  expect(() => savePortfolio("", [polygon], storage)).toThrow();
  expect(() => savePortfolio("a", Array(5000).fill(polygon), storage)).toThrow();
  storage.setItem = () => { throw new Error("Quota exceeded"); };
  expect(() => savePortfolio("a", [polygon], storage)).toThrow("Quota exceeded");
  expect(readPortfolio("a", storage)).toEqual([xrp]);
  storage.getItem = () => { throw new Error("Unavailable"); };
  expect(() => readPortfolio("a", storage)).toThrow("Unavailable");
});

it("uses the current catalogue and excludes built-ins, watch-only and missing networks", () => {
  expect(resolvePortfolioEntry(catalog, xrp)).toEqual({
    entry: xrp, name: "XRP Ledger", network: "XRP Ledger", symbol: "XRP", custom: false,
  });
  expect(resolvePortfolioEntry(catalog, polygon)).toEqual({
    entry: polygon, name: "Polygon PoS", network: "Polygon PoS", symbol: "POL", custom: false,
  });
  for (const networkKey of ["ipi", "bitcoin", "evm-1", "evm-99", "solana", "dogecoin", "watch"]) {
    expect(resolvePortfolioEntry(catalog, { networkKey })).toBeNull();
  }
});

it("matches presets by network and full contract, restoring checksum case only for that preset", () => {
  expect(resolvePortfolioEntry(catalog, { ...usdc, contract: contract.toLowerCase() })).toEqual({
    entry: usdc, network: "Ethereum", symbol: "USDC", name: "USDC", custom: false,
  });
  expect(resolvePortfolioEntry(catalog, { ...polygon, contract })).toEqual({
    entry: { ...polygon, contract: contract.toLowerCase() },
    network: "Polygon PoS", symbol: "ERC-20", name: "0xa0b869…06eb48", custom: true,
  });
  for (const invalid of ["0x", "0x" + "0".repeat(36) + "ffff", contract.slice(2), contract + "1",
    contract.replace("A", "a"), contract.replace("A", "z")]) {
    expect(resolvePortfolioEntry(catalog, { ...usdc, contract: invalid })).toBeNull();
  }
});
