import { expect, it } from "vitest";
import type { AssetCatalog } from "../electron/evm-types";
import { portfolio } from "../electron/portfolio";
import { openPortfolio, type PortfolioEntry } from "./portfolio-accounts";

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

const bridge = async (...args: Parameters<Window["ipiDesktop"]["portfolio"]>) => portfolio(...args, catalog);
const resolve = (entry: PortfolioEntry) => portfolio("a", JSON.stringify([entry]), { operation: "read" }, catalog).accounts[0] ?? null;

it("keeps each card's choices separate, ordered and unique across reloads", async () => {
  const storage = fixture();
  let checked: string | null = null;
  const first = openPortfolio("card-a", () => true, storage, async (...args) => portfolio(...args, catalog, checked));
  const second = openPortfolio("card-b", () => true, storage, bridge);
  for (const entry of [xrp, usdc, polygon, { networkKey: "XRP" }, { ...usdc, contract: contract.toLowerCase() }]) {
    await first({ operation: "add", entry });
  }
  expect(storage.key(0)).not.toContain("card-a");
  expect((await second({ operation: "read" })).entries).toEqual([]);
  await second({ operation: "add", entry: polygon });
  const token = { ...polygon, contract };
  await expect(first({ operation: "add", entry: token })).rejects.toThrow("Check");
  checked = "evm-1:" + contract.toLowerCase();
  await expect(first({ operation: "add", entry: token })).rejects.toThrow("Check");
  const lower = contract.toLowerCase();
  checked = "evm-137:" + lower;
  await first({ operation: "add", entry: token });
  const { entries } = await openPortfolio("CARD-A", () => true, storage, bridge)({ operation: "read" });
  expect(entries).toEqual([xrp, { ...usdc, contract: lower }, polygon, { ...token, contract: lower }]);
  for (const entry of entries) await first({ operation: "remove", entry });
  expect(storage.length).toBe(1);
  expect((await second({ operation: "read" })).entries).toEqual([polygon]);
});

it("rejects malformed or oversized local data and ignores unrelated or injected fields", async () => {
  const storage = fixture();
  const first = openPortfolio("a", () => true, storage, bridge);
  await first({ operation: "add", entry: xrp });
  const key = storage.key(0)!;
  for (const raw of ["null", "[]", "false", "{", "{}", JSON.stringify([xrp, "x".repeat(400000)]),
    JSON.stringify(Array(5000).fill(xrp))]) {
    storage.setItem(key, raw);
    expect((await first({ operation: "read" })).entries).toEqual([]);
  }
  storage.setItem(key, JSON.stringify([
    {}, null, 2, ["xrp"], { ...polygon, address: "ignored" }, { ...usdc, symbol: "ETH" },
    { networkKey: "evm-01" }, { networkKey: "evm-0" }, { networkKey: "evm-9007199254740992" },
    { networkKey: "solana" }, { networkKey: "evm-1" }, { networkKey: "bitcoin" }, { networkKey: "ipi" },
    { ...xrp, contract }, { ...polygon, contract: "" }, { ...polygon, contract: null }, xrp,
  ]));
  expect((await first({ operation: "read" })).entries).toEqual([xrp]);
});

it("keeps safe custom labels for display only and never trusts them for presets or native coins", () => {
  const custom = { ...polygon, contract: contract.toLowerCase(), customSymbol: "example-2.0_v1" };
  const raw = JSON.stringify([custom, { ...usdc, customSymbol: "BTC" }, { ...xrp, customSymbol: "ETH" }]);
  const { entries } = portfolio("a", raw, { operation: "read" }, catalog);
  expect(entries[0]).toEqual(custom);
  expect(entries[2]).toEqual(xrp);
  expect(resolve(entries[0])).toMatchObject({
    name: "0xa0b869…06eb48", symbol: "example-2.0_v1", custom: true,
  });
  expect(resolve(entries[1])).toEqual({
    entry: usdc, network: "Ethereum", symbol: "USDC", name: "USDC", custom: false,
  });
  for (const customSymbol of ["<script>", "test ", "x".repeat(33), "-ETH", ""]) {
    const [saved] = portfolio("a", JSON.stringify([{ ...custom, customSymbol }]), { operation: "read" }, catalog).entries;
    expect(saved).toEqual({ ...polygon, contract: custom.contract });
    expect(resolve(saved)?.symbol).toBe("ERC-20");
  }
});

it("rejects late IPC replies, conflicting edits, host and storage failures", async () => {
  const storage = fixture();
  let active = true;
  const first = openPortfolio("a", () => active, storage, bridge);
  await first({ operation: "add", entry: xrp });
  expect(() => openPortfolio("", () => true, storage, bridge)).toThrow();
  const pending = first({ operation: "add", entry: polygon });
  active = false;
  await expect(pending).rejects.toThrow("changed");
  active = true;
  const conflict = first({ operation: "remove", entry: xrp });
  storage.setItem(storage.key(0)!, JSON.stringify([polygon]));
  await expect(conflict).rejects.toThrow("changed");
  const failed = openPortfolio("a", () => true, storage, async () => { throw new Error("Offline"); });
  await expect(failed({ operation: "remove", entry: polygon })).rejects.toThrow("Offline");
  storage.setItem = () => { throw new Error("Quota exceeded"); };
  await expect(first({ operation: "add", entry: xrp })).rejects.toThrow("Quota exceeded");
  expect((await first({ operation: "read" })).entries).toEqual([polygon]);
  storage.getItem = () => { throw new Error("Unavailable"); };
  await expect(first({ operation: "read" })).rejects.toThrow("Unavailable");
});

it("requires a fresh preview and preserves the existing custom symbol on merge", async () => {
  const storage = fixture();
  const token = { ...polygon, contract: contract.toLowerCase(), customSymbol: "DEMO" };
  const first = openPortfolio("a", () => true, storage, async (...args) => portfolio(...args, catalog, "evm-137:" + token.contract));
  const { file } = portfolio("a", JSON.stringify([xrp, token]), { operation: "export" }, catalog);
  const preview = { operation: "preview", text: file! } as const;
  const merge = { operation: "merge", text: file! } as const;
  const original = await first(preview);
  expect(storage.length).toBe(0);
  await first({ operation: "add", entry: token });
  await expect(first(merge, original.snapshot)).rejects.toThrow("changed");
  const next = await first(preview);
  expect(next.accounts.map(row => !!row.existing)).toEqual([false, true]);
  expect((await first(merge, next.snapshot)).entries).toEqual([token, xrp]);
});

it("uses the current catalogue and excludes built-ins, watch-only and missing networks", () => {
  expect(resolve(xrp)).toEqual({
    entry: xrp, name: "XRP Ledger", network: "XRP Ledger", symbol: "XRP", custom: false,
  });
  expect(resolve(polygon)).toEqual({
    entry: polygon, name: "Polygon PoS", network: "Polygon PoS", symbol: "POL", custom: false,
  });
  for (const networkKey of ["ipi", "bitcoin", "evm-1", "evm-99", "solana", "dogecoin", "watch"]) {
    expect(resolve({ networkKey })).toBeNull();
  }
});

it("matches presets by network and full contract, restoring checksum case only for that preset", () => {
  expect(resolve({ ...usdc, contract: contract.toLowerCase() })).toEqual({
    entry: usdc, network: "Ethereum", symbol: "USDC", name: "USDC", custom: false,
  });
  expect(resolve({ ...polygon, contract })).toEqual({
    entry: { ...polygon, contract: contract.toLowerCase() },
    network: "Polygon PoS", symbol: "ERC-20", name: "0xa0b869…06eb48", custom: true,
  });
  for (const invalid of ["0x", "0x" + "0".repeat(36) + "ffff", contract.slice(2), contract + "1",
    contract.replace("A", "a"), contract.replace("A", "z")]) {
    expect(resolve({ ...usdc, contract: invalid })).toBeNull();
  }
});
