import { expect, it } from "vitest";
import type { AssetCatalog } from "../electron/evm-types";
import { portfolio, type PortfolioEntry } from "../electron/portfolio";
import { MAX_PORTFOLIO_BACKUP_BYTES } from "./portfolio-backup";

const MAX_PORTFOLIO_ENTRIES = 2048;
function exportPortfolio(owner: string, entries: PortfolioEntry[]) {
  return portfolio(owner, JSON.stringify(entries), { operation: "export" }, catalog).file!;
}
function importPortfolio(owner: string, text: string, known: AssetCatalog) {
  return portfolio(owner, null, { operation: "preview", text }, known).accounts.map(account => account.entry);
}

const xrp = { networkKey: "xrp" };
const usdc = { networkKey: "evm-1", contract: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" };
const custom = { networkKey: "evm-137", contract: usdc.contract.toLowerCase() };
const catalog: AssetCatalog = {
  evm: [
    { chainId: 1, name: "Ethereum", symbol: "ETH", transfers: true },
    { chainId: 137, name: "Polygon PoS", symbol: "POL", transfers: true },
  ],
  watch: [
    { id: "xrp", name: "XRP Ledger", symbol: "XRP", decimals: 6, exampleHint: "r…" },
    { id: "solana", name: "Solana", symbol: "SOL", decimals: 9, exampleHint: "Base58" },
  ],
  tokens: [{ chainId: 1, contract: usdc.contract, symbol: "USDC", decimals: 6 }],
};
const file = {
  format: "ipi-wallet-portfolio", version: 1,
  ownerHash: "92d36df5d8bb6fc05a2a07eb1e42dd18f78fe529df229aba1cd45f7fc41855bd",
  entries: [xrp, { ...usdc, contract: usdc.contract.toLowerCase() }, custom],
};

it("exports only a domain-separated card fingerprint and ordered asset identifiers", () => {
  const text = exportPortfolio("card-a", [xrp, usdc, { ...custom, customSymbol: "PrivateLabel" }]);
  expect(JSON.parse(text)).toEqual(file);
  expect(importPortfolio("card-a", text, catalog)).toEqual([xrp, usdc, custom]);
  expect(() => importPortfolio("card-b", text, catalog)).toThrow(/different IPI Card/);
  expect(() => exportPortfolio("", [xrp])).toThrow();
  expect(() => exportPortfolio("card-a", [xrp, xrp])).toThrow(/Duplicate/);
});

it("rejects foreign formats, additional fields, malformed JSON and oversized input", () => {
  for (const raw of ["", "false", "null", "[]", "{", JSON.stringify({ ...file, version: 2 }),
    JSON.stringify({ ...file, format: "wallet" }), JSON.stringify({ ...file, entries: null }),
    JSON.stringify({ ...file, ownerHash: undefined }), JSON.stringify({ ...file, owner: "card-a" }),
    JSON.stringify({ ...file, entries: Array(MAX_PORTFOLIO_ENTRIES + 1).fill(xrp) })]) {
    expect(() => importPortfolio("card-a", raw, catalog)).toThrow();
  }
  const large = " ".repeat(MAX_PORTFOLIO_BACKUP_BYTES) + JSON.stringify(file);
  expect(() => importPortfolio("card-a", large, catalog)).toThrow(/too large/);
  expect(() => importPortfolio("card-a", "€".repeat(90000), catalog)).toThrow(/too large/);
});

it("rejects the entire file on any extra field, invalid entry, duplicate, or unsupported account", () => {
  for (const injected of [
    null, "dogecoin", [xrp], { ...custom, customSymbol: "BTC" }, { ...custom, transfers: true },
    { ...custom, contract: "0x1" }, { ...usdc, contract: usdc.contract.replace("A", "a") },
    { ...usdc, contract: usdc.contract.toLowerCase() }, { networkKey: "XRP" },
    { networkKey: "solana" }, { networkKey: "evm-1" }, { networkKey: "bitcoin" }, { networkKey: "evm-1000" },
    { networkKey: "cosmos" }, { networkKey: "xrp", contract: custom.contract },
  ]) {
    const text = JSON.stringify({ ...file, entries: [xrp, usdc, injected] });
    expect(() => importPortfolio("card-a", text, catalog)).toThrow();
  }
});

it("round-trips the maximum number of custom tokens without metadata or a network call", () => {
  const entries = Array.from({ length: MAX_PORTFOLIO_ENTRIES }, (_, index) => ({
    networkKey: "evm-137", contract: "0x" + (0x10000 + index).toString(16).padStart(40, "0"),
  }));
  const text = exportPortfolio("card-a", entries);
  expect(text.length).toBeLessThan(MAX_PORTFOLIO_BACKUP_BYTES);
  expect(importPortfolio("card-a", text, catalog)).toEqual(entries);
  expect(() => portfolio("card-a", JSON.stringify([xrp]), { operation: "merge", text }, catalog)).toThrow("Too many");
  expect(() => portfolio("card-a", JSON.stringify(entries), { operation: "add", entry: xrp }, catalog)).toThrow("Too many");
});
