import { expect, it } from "vitest";
import { assetCatalog, supportsReview } from "../electron/portfolio";
import { networkResults } from "./assets";

it.each(["ethereum", "bitcoin"] as const)("requires a usable recovery-enabled %s profile", chain => {
  const account: ChainAccountStatus = {
    chain, address: "test", reader: "mock", publicKey: "02" + "11".repeat(32), credentialSalt: "10".repeat(16),
    profile: chain + "-mainnet-v2", authCounter: 1, installed: true, unlocked: false, initialized: true,
    security: { supported: true, state: "locked", triesRemaining: 10, retryLimit: 10,
      recoverySupported: true, recoveryTriesRemaining: 10, recoveryRetryLimit: 10 },
  };
  expect(supportsReview(account, account.reader)).toBe(true);
  expect(supportsReview(account, "other")).toBe(false);
  for (const change of [{ publicKey: null }, { credentialSalt: null }, { installed: false }, { initialized: false }, { address: null },
    { profile: chain + "-mainnet-v1" }, { security: { ...account.security, state: "blocked" } },
    { security: { ...account.security, recoverySupported: false } }, { security: { ...account.security, supported: false } }]) {
    expect(supportsReview({ ...account, ...change }, account.reader)).toBe(false);
  }
});

const example = assetCatalog({
  evm: [
    { chainId: 10, name: "View", symbol: "ETH", transfers: false },
    { chainId: 1, name: "Ethereum", symbol: "ETH", transfers: true },
    { chainId: 100, name: "Example", symbol: "XYZ", transfers: true },
  ],
  watch: [
    { id: "solana", name: "Solana", symbol: "SOL", decimals: 9, exampleHint: "Base58" },
    { id: "xrp", name: "XRP Ledger", symbol: "XRP", decimals: 6, exampleHint: "r…" },
  ],
  tokens: [
    { chainId: 1, symbol: "WBTC", contract: "0x" + "ab".repeat(20), decimals: 8 },
    { chainId: 10, symbol: "USDC", contract: "0x" + "cd".repeat(20), decimals: 6 },
    { chainId: 100, symbol: "USDC", contract: "0x" + "ef".repeat(20), decimals: 6 },
  ],
});

it("limits previews to approved networks and their exact preset contracts", () => {
  expect(example.base).toEqual(["bitcoin", "evm-1"]);
  expect(example.transfers).toEqual(expect.arrayContaining(["bitcoin", "xrp", "evm-1", "evm-100",
    "evm-1:" + example.tokens[0].contract, "evm-100:" + example.tokens[2].contract]));
  expect(example.transfers).toHaveLength(6);
  expect(example.reviews).toEqual({ ethereum: false, bitcoin: false });
});

it("lists card accounts first and keeps external and balance-only networks distinct", () => {
  const all = networkResults(example, "all", "");
  expect(all.map(r => [r.network.symbol, r.mode])).toEqual([
    ["ETH", "card"], ["BTC", "card"], ["XRP", "card"], ["XYZ", "card"], ["ETH", "balance"], ["SOL", "watch"],
  ]);
  expect(networkResults(example, "preview", "").map(r => r.network.symbol)).toEqual(["ETH", "BTC", "XRP", "XYZ"]);
  expect(networkResults(example, "watch", "XRP")).toEqual([expect.objectContaining({ mode: "watch" })]);
  expect(networkResults(example, "watch", "bitcoin")).toHaveLength(0);
  expect(networkResults(example, "evm", "XRP")).toHaveLength(0);
});

it("prioritizes exact ticker and chain ID matches and binds tokens to their network", () => {
  const [bitcoin, wrapped] = networkResults(example, "all", "  bTc ");
  expect(bitcoin.network.name).toBe("Bitcoin");
  expect(bitcoin.token).toBeUndefined();
  expect(wrapped.token).toEqual(example.tokens[0]);
  expect(networkResults(example, "evm", "10")[0].network.name).toBe("View");
  expect(networkResults(example, "all", "usdc").map(r => r.token)).toEqual([example.tokens[2], example.tokens[1]]);
  expect(networkResults(example, "preview", "usdc").map(r => r.token)).toEqual([example.tokens[2]]);
  expect(networkResults(example, "all", example.tokens[1].contract.toUpperCase())).toEqual([
    expect.objectContaining({ network: example.evm[0], mode: "balance", token: example.tokens[1] }),
  ]);
  expect(networkResults(example, "all", "unknown")).toHaveLength(0);
});
