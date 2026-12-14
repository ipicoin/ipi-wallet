import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { ENDPOINTS } from "./config.js";
import { EVM_NETWORKS, evmNetwork } from "./evm-networks.js";

it("resolves only distinct numeric chain IDs and keeps the catalogue immutable", () => {
  expect(Object.isFrozen(EVM_NETWORKS)).toBe(true);
  expect(new Set(EVM_NETWORKS.map(network => network.chainId)).size).toBe(EVM_NETWORKS.length);
  for (const network of EVM_NETWORKS) {
    expect(Object.isFrozen(network)).toBe(true);
    expect(Number.isSafeInteger(network.chainId) && network.chainId > 0).toBe(true);
    expect(evmNetwork(network.chainId)).toBe(network);
  }
  expect(evmNetwork(1).rpc).toBe(ENDPOINTS.ethereumMainnet);
  expect(evmNetwork(1).symbol).toBe("ETH");
  expect(evmNetwork(8453).symbol).toBe("ETH");
});

it("rejects unknown networks, coercible selectors, RPC addresses and IPI Testnet", () => {
  for (const invalid of [undefined, null, false, true, 0, -1, 1.1, NaN, Infinity, 1n, "1", "0x1", "ETH", [1],
    { chainId: 1 }, { valueOf: () => 1 }, "https://example.invalid", 11155111, 42424]) {
    expect(() => evmNetwork(invalid)).toThrow(/Unsupported EVM network/);
  }
});

it("matches each public default to a documented, pinned registry record", async () => {
  vi.stubEnv("IPI_ETHEREUM_MAINNET_RPC", undefined);
  vi.resetModules();
  try {
    const { EVM_NETWORKS: defaults } = await import("./evm-networks.js");
    const docs = readFileSync(new URL("../docs/EVM-NETWORKS.md", import.meta.url), "utf8");
    const rows = docs.split("\n").filter(line => line.startsWith("| ["));
    expect(rows).toHaveLength(defaults.length);
    expect(new Set(defaults.map(network => network.rpc)).size).toBe(defaults.length);
    for (const { chainId, name, symbol, rpc } of defaults) {
      const url = new URL(rpc);
      expect(url.protocol).toBe("https:");
      expect(url.username + url.password + url.search + url.hash).toBe("");
      expect(rpc).not.toMatch(/[?#${}]/);
      const source = `https://github.com/ethereum-lists/chains/blob/c9175920fc7aaed123de5b92b7975df01a82732f/_data/chains/eip155-${chainId}.json`;
      expect(rows).toContain(`| [${name}](${source}) | ${chainId} | ${symbol} | \`${rpc}\` |`);
    }
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});

it("keeps the existing Ethereum override scoped to chain 1", async () => {
  const override = "https://rpc.example.invalid/mainnet";
  vi.stubEnv("IPI_ETHEREUM_MAINNET_RPC", override);
  vi.resetModules();
  try {
    const { evmNetwork: configured } = await import("./evm-networks.js");
    expect(configured(1).rpc).toBe(override);
    for (const network of EVM_NETWORKS) {
      if (network.chainId !== 1) expect(configured(network.chainId)).toEqual(network);
    }
  } finally {
    vi.unstubAllEnvs();
    vi.resetModules();
  }
});
