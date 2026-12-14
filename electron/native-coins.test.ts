import { expect, it } from "vitest";
import { NATIVE_COINS, nativeTarget, parseTag } from "./native-coins.js";
import { COSMOS_NETWORKS } from "./cosmos-networks.js";
import { WATCH_NETWORKS } from "./watch-networks.js";

it("maps native ledgers to existing profiles and watch precisions", () => {
  expect(NATIVE_COINS.map(c => [c.id, c.profile])).toEqual([
    ["xrp", "ethereum"], ["tron", "ethereum"], ["litecoin", "ethereum"], ["dogecoin", "bitcoin"], ["dash", "ethereum"],
    ...COSMOS_NETWORKS.map(net => [net.id, "ethereum"]),
  ]);
  for (const { id, symbol, decimals } of NATIVE_COINS) {
    expect(WATCH_NETWORKS.find(n => n.id === id)).toMatchObject({ symbol, decimals });
    expect(nativeTarget({ native: id })).toEqual({ native: id });
  }
});

it("accepts tag zero without conflating it with a missing destination tag", () => {
  expect(parseTag("")).toBeUndefined();
  for (const tag of [0, 100, 4294967295]) {
    expect(parseTag(String(tag))).toBe(tag);
    expect(nativeTarget({ native: "xrp", tag })).toEqual({ native: "xrp", tag });
  }
  for (const input of ["1.0", "00", "0x12", " 0", "1e2", "-1", "4294967296"]) {
    expect(() => parseTag(input)).toThrow();
  }
});

it("rejects unknown networks, selector mixtures, unsigned fields and non-XRP tags", () => {
  for (const raw of [null, 1, [], "tron", { native: "solana" }, { native: "ethereum" }, { native: "tron", tag: 0 },
    { native: "xrp", contract: null }, { native: "litecoin", chainId: 1 }, { native: "xrp", fee: 0 },
    { native: "dogecoin", rpc: "https://example.com" }, Object.create({ native: "xrp" }),
    ...[undefined, null, false, "12", 1.5, 2 ** 32, -1, NaN].map(tag => ({ native: "xrp", tag }))]) {
    expect(() => nativeTarget(raw)).toThrow();
  }
});
