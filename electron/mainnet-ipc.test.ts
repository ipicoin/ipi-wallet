import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testKeyring } from "./fixtures/keyring.js";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { base58 } from "@scure/base";
import { computeAddress, hexlify, keccak256, Transaction } from "ethers";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { MainnetReview } from "./mainnet-types.js";
import { evmNetwork } from "./evm-networks.js";
import type { AssetCatalog } from "./evm-types.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

function cardFixture(ethereum = secp256k1.keygen(), bitcoin = secp256k1.keygen()) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const profile = mkdtempSync(join(tmpdir(), "wallet-ipc-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const safeStorage = testKeyring();
  vi.doMock("electron", () => ({
    safeStorage,
    app: { quit: vi.fn(), getPath: () => profile, isPackaged: false, requestSingleInstanceLock: () => true, enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: handlers.set.bind(handlers) },
  }));

  const personal = secp256k1.keygen();
  const recipient = computeAddress(hexlify(secp256k1.keygen().publicKey));
  const credential = "33".repeat(32);
  const salt = "11".repeat(16);
  const signatures: string[][] = [];
  vi.doMock("node:child_process", () => ({
    spawn(_command: string, [, action]: string[]) {
      const stdin = new PassThrough();
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
      stdin.once("data", data => {
        const args: string[] = JSON.parse(data.toString());
        const isEth = args[0] === "ethereum";
        const isBtc = args[0] === "bitcoin";
        const keys = isEth ? ethereum : isBtc ? bitcoin : personal;
        const card = {
          initialized: true, connected: true, reader: "simulated", profile: isEth || isBtc ? args[0] + "-mainnet-v2" : "secure-v3",
          publicKey: hexlify(keys.publicKey).slice(2),
          credentialSalt: isEth ? salt : "22".repeat(16), security: { supported: true, recoverySupported: true, state: "locked" },
        };
        let response: unknown = card;
        if (action === "sign-profile") {
          signatures.push(args);
          const der = secp256k1.sign(Buffer.from(args[2], "hex"), keys.secretKey, { prehash: false, format: "der" });
          response = { publicKey: card.publicKey, signatureDer: hexlify(der).slice(2) };
        }
        stdout.emit("data", Buffer.from(JSON.stringify(response)));
        child.emit("close", 0);
      });
      return child;
    },
  }));

  return { invoke, ethereum, recipient, credential, salt, signatures };
}

it.each([
  [1, false, false], [1, true, false], [137, false, true], [137, true, false], [137, true, true],
] as const)("gates chain %s with mainnet=%s and multichain=%s", async (chainId, mainnet, multi) => {
  vi.stubEnv("IPI_WALLET_MAINNET_SEND", mainnet ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_MULTICHAIN_SEND", multi ? "1" : undefined);
  const target = chainId === 1 ? undefined : { chainId, contract: null };
  const enabled = mainnet && (chainId === 1 || multi);
  const { invoke, ethereum, recipient, credential, salt, signatures } = cardFixture();
  const submitted: string[] = [];
  const rpc = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "https://api.mainnet.solana.com") {
      const { id, method } = JSON.parse(String(init?.body));
      expect(method).toBe("getGenesisHash");
      return { jsonrpc: "2.0", id, result: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" };
    }
    if (url !== evmNetwork(chainId).rpc || init?.method !== "POST") throw new Error("Unexpected request");
    const { id, method, params } = JSON.parse(String(init.body));
    const replies: Record<string, unknown> = {
      eth_chainId: "0x" + chainId.toString(16), eth_estimateGas: "0x5208", eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x", eth_getTransactionCount: "0x3",
      eth_maxPriorityFeePerGas: "0x3b9aca00", eth_feeHistory: { baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"] },
    };
    if (method === "eth_sendRawTransaction") {
      submitted.push(params[0]);
      return { jsonrpc: "2.0", id, result: keccak256(params[0]) };
    }
    return { jsonrpc: "2.0", id, result: replies[method] };
  });
  const fetchText = vi.fn(async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    expect(method).toBe("getBalance");
    expect(params[0]).toBe("1".repeat(32));
    return JSON.stringify({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: 12345 } });
  });
  vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText }));
  await import("./main.js");

  const catalog = await invoke("assets:catalog") as AssetCatalog;
  expect(catalog.evm.find(row => row.chainId === 137)).toEqual({ name: "Polygon PoS", chainId: 137, symbol: "POL", transfers: true });
  expect(catalog.watch.some(row => row.id === "solana")).toBe(true);
  expect(JSON.stringify(catalog)).not.toContain("https:");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  const address = computeAddress(hexlify(ethereum.publicKey));
  const asset = { chainId, contract: null };
  await expect(invoke("assets:evm-balance", owner, recipient, asset)).rejects.toThrow("matching");
  await expect(invoke("assets:evm-balance", "other-card", address, asset)).rejects.toThrow("changed");
  await expect(invoke("assets:evm-balance", owner, address, { ...asset, url: "https://example.com" })).rejects.toThrow();
  await expect(invoke("assets:watch-balance", owner, "solana", "invalid address")).rejects.toThrow("Invalid Solana");
  await expect(invoke("assets:watch-balance", "other-card", "solana", "1".repeat(32))).rejects.toThrow("changed");
  await expect(invoke("mainnet:review", "bitcoin", recipient, "1", asset)).rejects.toThrow("Bitcoin");
  await expect(invoke("mainnet:review", "ethereum", recipient, "1", { chainId: 8453, contract: null })).rejects.toThrow("only");
  await expect(invoke("mainnet:review", "ethereum", recipient, "1", { chainId, contract: recipient })).rejects.toThrow("Custom");
  expect(rpc).not.toHaveBeenCalled();
  expect(await invoke("assets:watch-balance", owner, "solana", "1".repeat(32))).toEqual({
    id: "solana", address: "1".repeat(32), balance: "12345",
  });
  expect(await invoke("assets:evm-balance", owner, address, asset)).toMatchObject({
    ...asset, address, balance: "1000000000000000000", symbol: evmNetwork(chainId).symbol,
  });
  expect(await invoke("mainnet:enabled")).toBe(mainnet);
  expect(await invoke("mainnet:enabled", target)).toBe(enabled);
  const { contract } = catalog.tokens.find(t => t.chainId === 1)!;
  expect(await invoke("mainnet:enabled", { chainId: 1, contract })).toBe(mainnet && multi);
  const review = await invoke("mainnet:review", "ethereum", recipient, "0.125", target) as MainnetReview;
  expect(review.asset).toMatchObject(asset);
  const execute = () => invoke("mainnet:execute", "ethereum", review.reviewId, credential, salt, target);
  if (!enabled) {
    const before = rpc.mock.calls.length;
    await expect(execute()).rejects.toThrow("disabled");
    expect(rpc).toHaveBeenCalledTimes(before);
    if (mainnet) {
      // Omitting the Polygon target must not fall through to the older ETH permission.
      await expect(invoke("mainnet:execute", "ethereum", review.reviewId, credential, salt)).rejects.toThrow("changed");
    }
    expect(signatures).toHaveLength(0);
    expect(submitted).toHaveLength(0);
    return;
  }
  const result = await execute();
  await expect(execute()).rejects.toThrow("already used");
  expect(submitted).toHaveLength(1);
  const signed = Transaction.from(submitted[0]);
  expect(signed).toMatchObject({
    type: 2, chainId: BigInt(chainId), nonce: 3, from: computeAddress(hexlify(ethereum.publicKey)), to: recipient,
    value: 125000000000000000n, data: "0x", gasLimit: 21000n,
  });
  expect(signatures).toEqual([["ethereum", credential, signed.unsignedHash.slice(2), salt]]);
  expect(result).toEqual({ ...review, state: "submitted", txHash: signed.hash });
  expect(await invoke("mainnet:history", "ethereum", target)).toEqual([result]);
  expect(await invoke("mainnet:history", "ethereum", { chainId: chainId === 1 ? 137 : 1, contract: null })).toEqual([]);
  expect(await invoke("mainnet:history", "bitcoin")).toEqual([]);
  const pending = invoke("assets:evm-balance", owner, address, asset);
  await invoke("wallet:logout");
  await expect(pending).rejects.toThrow("session changed");
});

function nativeFlags(mainnet: boolean, native: boolean, multi: boolean, token?: string) {
  vi.stubEnv("IPI_WALLET_MAINNET_SEND", mainnet ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_NATIVE_SEND", native ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_MULTICHAIN_SEND", multi ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_BLOCKCYPHER_TOKEN", token);
}

const providerToken = "a".repeat(32);
const profiles = { xrp: "ethereum", tron: "ethereum", litecoin: "ethereum", dogecoin: "bitcoin" };

it.each([
  [false, false, false, undefined],
  [false, true, true, providerToken],
  [true, false, true, providerToken],
  [true, true, false, undefined],
  [true, true, true, "invalid"],
  [true, true, false, providerToken],
] as const)("gates native IPC separately with mainnet=%s native=%s multi=%s token=%s",
  async (mainnet, native, multi, token) => {
    nativeFlags(mainnet, native, multi, token);
    const { invoke, signatures, credential, salt } = cardFixture();
    const rpc = vi.fn();
    vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: rpc }));
    await import("./main.js");
    for (const [id, profile] of Object.entries(profiles)) {
      const expected = mainnet && native && (id === "xrp" || id === "tron" || token === providerToken);
      const target = { native: id };
      expect(await invoke("mainnet:enabled", target)).toBe(expected);
      if (!expected) {
        await expect(invoke("mainnet:execute", profile, "unused", credential, salt, target)).rejects.toThrow("disabled");
      }
      const wrong = profile === "ethereum" ? "bitcoin" : "ethereum";
      await expect(invoke("mainnet:review", wrong, "invalid", "1", target)).rejects.toThrow("profile");
    }
    await expect(invoke("mainnet:enabled", { native: "solana" })).rejects.toThrow("Unsupported");
    await expect(invoke("mainnet:enabled", { native: "tron", tag: 0 })).rejects.toThrow("tag");
    expect(rpc).not.toHaveBeenCalled();
    expect(signatures).toHaveLength(0);
  });

function sampleKey(n: number) {
  const secretKey = Uint8Array.from([...new Uint8Array(31), n]);
  return { secretKey, publicKey: secp256k1.getPublicKey(secretKey) };
}

const xrpSender = "rBgGZ9tc4him9KBzD8fKFiQz3fSZpaSwMH";

it("returns public addresses for the matching card profiles and binds Solana reads to the active session", async () => {
  const { invoke, signatures } = cardFixture(sampleKey(1), sampleKey(2));
  const ownerAddress = base58.encode(Buffer.alloc(32, 3));
  const mint = base58.encode(Buffer.alloc(32, 4));
  const spl = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const rpc = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.mainnet.solana.com");
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => ({ id, jsonrpc: "2.0", result });
    if (method === "getGenesisHash") return reply("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
    expect(method).toBe("getTokenAccountsByOwner");
    expect(params[0]).toBe(ownerAddress);
    const token = {
      pubkey: base58.encode(Buffer.alloc(32, 5)),
      account: { owner: spl, executable: false, data: { parsed: { type: "account", info: {
        mint, owner: ownerAddress, state: "initialized", tokenAmount: { amount: "123456789", decimals: 8 },
      } } } },
    };
    return reply({ context: { slot: 1 }, value: params[1].programId === spl ? [token] : [] });
  });
  vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: vi.fn() }));
  await import("./main.js");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  await expect(invoke("assets:native-addresses", "other-card")).rejects.toThrow("changed");
  await expect(invoke("assets:solana-tokens", "other-card", ownerAddress)).rejects.toThrow("changed");
  await expect(invoke("assets:solana-tokens", owner, "bad key")).rejects.toThrow("address");
  expect(await invoke("assets:native-addresses", owner)).toEqual({
    xrp: xrpSender, tron: "TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC",
    litecoin: "ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9", dogecoin: "D5kTEGxmas71USKAcAaJptKjq8NJc6EK8C",
  });
  expect(rpc).not.toHaveBeenCalled();
  expect(await invoke("assets:solana-tokens", owner, ownerAddress)).toEqual([
    { program: "SPL", mint, balance: "123456789", decimals: 8 },
  ]);
  expect(rpc).toHaveBeenCalledTimes(3);
  const pending = invoke("assets:solana-tokens", owner, ownerAddress);
  await invoke("wallet:logout");
  await expect(pending).rejects.toThrow("session changed");
  expect(signatures).toHaveLength(0);
});
