import { AbiCoder, encodeBytes32String, getAddress, Interface, MaxUint256 } from "ethers";
import { describe, expect, it, vi } from "vitest";
import { readToken, TOKEN_PRESETS, tokenContract } from "./erc20.js";
import { evmNetwork } from "./evm-networks.js";

const owner = "0x" + "ab".repeat(20);
const custom = "0x" + "12".repeat(20);
const usdc = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48";
const abi = new Interface(["function symbol()", "function decimals()", "function balanceOf(address)"]);
const coder = AbiCoder.defaultAbiCoder();
const word = (n: bigint | number) => coder.encode(["uint256"], [n]);
const label = (s: string) => coder.encode(["string"], [s]);
const rpc = (...responses: unknown[]) => vi.fn(async () => responses.shift());

function call(to: string, method: string, args: string[] = []) {
  return ["eth_call", [{ to, data: abi.encodeFunctionData(method, args) }, "latest"]];
}

describe("ERC-20 contract identity", () => {
  it("normalizes bare hex addresses and rejects ambiguous or reserved input before RPC", async () => {
    expect(tokenContract(usdc.toLowerCase())).toBe(usdc);
    expect(tokenContract(usdc)).toBe(usdc);
    const request = rpc();
    for (const raw of [
      null, 123, [usdc], { to: custom }, "token.eth", "https://example.org", " " + usdc,
      usdc + "\n", usdc.slice(2), usdc + "1", usdc.slice(0, -1), usdc.replace("A", "a"),
      "0x" + "0".repeat(40), "0x" + "0".repeat(39) + "1", "0x" + "0".repeat(36) + "ffff",
    ]) {
      await expect(readToken(1, owner, raw, request)).rejects.toThrow("token contract");
    }
    await expect(readToken(43114, owner, "0x02" + "00".repeat(19), request)).rejects.toThrow("Reserved");
    await expect(readToken(1, "user.eth", custom, request)).rejects.toThrow("token holder");
    for (const chainId of [0, -1, 0.1, NaN, Infinity, 2 ** 53]) {
      await expect(readToken(chainId, owner, custom, request)).rejects.toThrow("chain ID");
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("pins native USDC deployments separately on each network", () => {
    for (const [chainId, contract] of [
      [1, usdc],
      [137, "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359"],
      [43114, "0xB97EF9Ef8734C71904D8002F8b6Bc66Dd9c48a6E"],
    ] as const) {
      expect(TOKEN_PRESETS).toContainEqual({ chainId, contract, symbol: "USDC", decimals: 6 });
    }
  });

  it("keeps every preset unique, immutable, checksummed and bound to a supported network", async () => {
    expect(Object.isFrozen(TOKEN_PRESETS)).toBe(true);
    const identities = new Set<string>();
    const labels = new Set<string>();
    for (const token of TOKEN_PRESETS) {
      const { chainId, contract, symbol, decimals } = token;
      expect(Object.isFrozen(token)).toBe(true);
      expect(evmNetwork(chainId).chainId).toBe(chainId);
      expect(getAddress(contract.toLowerCase())).toBe(contract);
      expect(symbol).toMatch(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/);
      identities.add(chainId + ":" + contract);
      labels.add(chainId + ":" + symbol.toLowerCase());
      const request = rpc(word(decimals), word(0));
      expect(await readToken(chainId, owner, contract.toLowerCase(), request))
        .toEqual({ contract, symbol, decimals, balance: "0", known: true });
      expect(request.mock.calls).toEqual([call(contract, "decimals"), call(contract, "balanceOf", [owner])]);
    }
    expect(identities.size).toBe(TOKEN_PRESETS.length);
    expect(labels.size).toBe(identities.size);
  });

  it("does not recognize a copied symbol or a preset contract on another chain", async () => {
    for (const [chainId, contract] of [[1, custom], [137, usdc]] as const) {
      const request = rpc(word(6), label("USDC"), word(MaxUint256));
      expect(await readToken(chainId, owner, contract, request))
        .toEqual({ contract, symbol: "USDC", decimals: 6, balance: MaxUint256.toString(), known: false });
      expect(request.mock.calls).toEqual([
        call(contract, "decimals"), call(contract, "symbol"), call(contract, "balanceOf", [owner]),
      ]);
    }
  });
});

describe("ERC-20 ABI", () => {
  it("reads legacy bytes32 and short string symbols with the full uint8 decimals range", async () => {
    for (const symbol of ["1INCH", "Test_1.x-y", "Z".repeat(32)]) {
      const bytes32 = label(symbol).slice(130);
      for (const value of ["0x" + bytes32, label(symbol)]) {
        for (const decimals of [0, 255]) {
          const request = rpc(word(decimals), value, word(1));
          expect(await readToken(1, owner, custom, request))
            .toEqual({ contract: custom, symbol, decimals, balance: "1", known: false });
        }
      }
    }
  });

  it("rejects malformed, oversized and misleading symbols before disclosing the owner", async () => {
    const encoded = label("ABC");
    for (const raw of [
      null, [encoded], "", "0x", "0x" + "gg".repeat(32), word(0), encodeBytes32String("a\0b"),
      label(""), label(" "), label("AB\0C"), label("a\u202Eb"), label("€"), label("<img>"),
      label("a".repeat(33)), label("-3"), encoded + "00", encoded.slice(0, -1) + "1",
      word(64) + encoded.slice(66), word(32) + word(MaxUint256).slice(2) + encoded.slice(130),
    ]) {
      const request = rpc(word(6), raw);
      await expect(readToken(1, owner, custom, request)).rejects.toThrow("symbol");
      expect(request.mock.calls).toEqual([call(custom, "decimals"), call(custom, "symbol")]);
    }
  });

  it("fails closed on a preset precision change or decimals outside uint8", async () => {
    const request = rpc(word(18));
    await expect(readToken(1, owner, usdc, request)).rejects.toThrow("decimals");
    expect(request.mock.calls).toEqual([call(usdc, "decimals")]);
    await expect(readToken(1, owner, custom, rpc(word(256), label("USD")))).rejects.toThrow("decimals");
  });

  it("requires exactly one ABI word for both decimals and balances", async () => {
    for (const raw of [null, 0, [word(0)], {}, "0x", "0x0", word(0).slice(2), word(1) + "00", "0x" + "z".repeat(64)]) {
      await expect(readToken(1, owner, usdc, rpc(raw))).rejects.toThrow("integer");
      await expect(readToken(1, owner, usdc, rpc(word(6), raw))).rejects.toThrow("integer");
    }
  });

  it("propagates unavailable balances", async () => {
    const request = rpc(word(6), Promise.reject(new Error("RPC failed")));
    await expect(readToken(1, owner, usdc, request)).rejects.toThrow("RPC failed");
  });
});
