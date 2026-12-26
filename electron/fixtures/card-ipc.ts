import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testKeyring } from "./keyring.js";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { computeAddress, hexlify } from "ethers";
import { onTestFinished, vi } from "vitest";

export function cardFixture(ethereum = secp256k1.keygen(), bitcoin = secp256k1.keygen()) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const profile = mkdtempSync(join(tmpdir(), "wallet-ipc-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const safeStorage = testKeyring();
  const writeText = vi.fn();
  vi.doMock("electron", () => ({
    safeStorage, clipboard: { writeText },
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
        let response: unknown = action === "verify-profile" ? { reader: card.reader, verified: true } : card;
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

  return { invoke, profile, ethereum, recipient, credential, salt, signatures, writeText };
}
