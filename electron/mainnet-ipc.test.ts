import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testKeyring } from "./fixtures/keyring.js";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { computeAddress, hexlify, keccak256, Transaction } from "ethers";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { MainnetReview } from "./mainnet-types.js";
import { ENDPOINTS } from "./config.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it.each([false, true])("gates Mainnet execute IPC and signs one reviewed ETH transfer (enabled=%s)", async (enabled) => {
  vi.stubEnv("IPI_WALLET_MAINNET_SEND", enabled ? "1" : undefined);
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const profile = mkdtempSync(join(tmpdir(), "wallet-ipc-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const safeStorage = testKeyring();
  vi.doMock("electron", () => ({
    safeStorage,
    app: { getPath: () => profile, isPackaged: false, requestSingleInstanceLock: () => true, enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: handlers.set.bind(handlers) },
  }));

  const personal = secp256k1.keygen();
  const ethereum = secp256k1.keygen();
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
        const card = {
          initialized: true, connected: true, reader: "simulated", profile: isEth ? "ethereum-mainnet-v2" : "secure-v3",
          publicKey: hexlify(isEth ? ethereum.publicKey : personal.publicKey).slice(2),
          credentialSalt: isEth ? salt : "22".repeat(16), security: { supported: true, recoverySupported: true, state: "locked" },
        };
        let response: unknown = card;
        if (action === "sign-profile") {
          signatures.push(args);
          const der = secp256k1.sign(Buffer.from(args[2], "hex"), ethereum.secretKey, { prehash: false, format: "der" });
          response = { publicKey: card.publicKey, signatureDer: hexlify(der).slice(2) };
        }
        stdout.emit("data", Buffer.from(JSON.stringify(response)));
        child.emit("close", 0);
      });
      return child;
    },
  }));

  const submitted: string[] = [];
  const rpc = vi.fn(async (url: string, init?: RequestInit) => {
    if (url !== ENDPOINTS.ethereumMainnet || init?.method !== "POST") throw new Error("Unexpected request");
    const { id, method, params } = JSON.parse(String(init.body));
    const replies: Record<string, unknown> = {
      eth_chainId: "0x1", eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x", eth_getTransactionCount: "0x3",
      eth_maxPriorityFeePerGas: "0x3b9aca00", eth_feeHistory: { baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"] },
    };
    if (method === "eth_sendRawTransaction") {
      submitted.push(params[0]);
      return { jsonrpc: "2.0", id, result: keccak256(params[0]) };
    }
    return { jsonrpc: "2.0", id, result: replies[method] };
  });
  vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: vi.fn() }));
  await import("./main.js");

  expect(await invoke("mainnet:enabled")).toBe(enabled);
  const review = await invoke("mainnet:review", "ethereum", recipient, "0.125") as MainnetReview;
  const execute = () => invoke("mainnet:execute", "ethereum", review.reviewId, credential, salt);
  if (!enabled) {
    const before = rpc.mock.calls.length;
    await expect(execute()).rejects.toThrow("disabled");
    expect(rpc).toHaveBeenCalledTimes(before);
    expect(signatures).toHaveLength(0);
    expect(submitted).toHaveLength(0);
    return;
  }
  const result = await execute();
  await expect(execute()).rejects.toThrow("already used");
  expect(submitted).toHaveLength(1);
  const signed = Transaction.from(submitted[0]);
  expect(signed).toMatchObject({
    type: 2, chainId: 1n, nonce: 3, from: computeAddress(hexlify(ethereum.publicKey)), to: recipient,
    value: 125000000000000000n, data: "0x", gasLimit: 21000n,
  });
  expect(signatures).toEqual([["ethereum", credential, signed.unsignedHash.slice(2), salt]]);
  expect(result).toEqual({ ...review, state: "submitted", txHash: signed.hash });
  expect(await invoke("mainnet:history", "ethereum")).toEqual([result]);
  expect(await invoke("mainnet:history", "bitcoin")).toEqual([]);
});
