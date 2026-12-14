import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { expect, it, onTestFinished, vi } from "vitest";

const password = "01".repeat(32);
const next = "02".repeat(32);
const salt = "03".repeat(16);
const key = (n: number) => Buffer.from(secp256k1.getPublicKey(Buffer.alloc(32, n), false)).toString("hex");

// Hold the bridge's reply until the test has locked the session or replaced
// the simulated card. Never call PC/SC, derive a real credential or sign.
async function wallet(operation = "verify-profile") {
  vi.resetModules();
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const home = mkdtempSync(join(tmpdir(), "wallet-unlock-"));
  const app = Object.assign(new EventEmitter(), {
    getPath: () => home, isPackaged: false, requestSingleInstanceLock: () => true,
    enableSandbox: vi.fn(), whenReady: () => Promise.resolve(),
  });
  const window = Object.assign(new EventEmitter(), {
    removeMenu: vi.fn(), loadURL: vi.fn(), isDestroyed: () => false,
    webContents: Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), send: vi.fn(), isDestroyed: () => false }),
  });
  vi.doMock("electron", () => ({
    app, BrowserWindow: class { constructor() { return window; } }, powerMonitor: new EventEmitter(),
    safeStorage: {}, ipcMain: { handle: handlers.set.bind(handlers) },
    session: { defaultSession: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() } },
  }));
  onTestFinished(() => {
    app.emit("before-quit");
    rmSync(home, { recursive: true, force: true });
  });
  const card = {
    initialized: operation !== "initialize-profile", profile: "secure-v3", reader: "test",
    credentialSalt: salt, publicKey: key(1), security: { supported: true, state: "locked" },
  };
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const actions: string[] = [];
  vi.doMock("node:child_process", () => ({
    spawn(_command: string, [, action]: string[]) {
      const stdin = new PassThrough();
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
      stdin.once("data", async () => {
        if (action !== "status-profile") actions.push(action);
        const reader = card.reader;
        if (action === "initialize-profile") card.initialized = true;
        const reply = action === "verify-profile" ? { verified: true, reader }
          : action === "change-password-profile" ? { changed: true, reader }
          : { ...card, publicKey: card.initialized ? card.publicKey : null };
        if (action === operation) {
          waiting.resolve();
          await release.promise;
        }
        stdout.emit("data", Buffer.from(JSON.stringify(reply)));
        child.emit("close", 0);
      });
      return child;
    },
  }));
  await import("./main.js");
  return { invoke, card, window, actions, waiting: waiting.promise, resume: release.resolve };
}

it.each(["lock", "blur", "minimize", "key", "salt", "reader"])("does not restore authorization after a mid-verification %s change", async change => {
  const { invoke, card, window, waiting, resume } = await wallet();
  const unlock = invoke("security:unlock", password, salt);
  await waiting;
  const lock = change === "lock" ? invoke("security:lock") : undefined;
  if (change === "blur" || change === "minimize") window.emit(change);
  if (change === "key") card.publicKey = key(2);
  if (change === "salt") card.credentialSalt = "04".repeat(16);
  if (change === "reader") card.reader = "other";
  resume();
  await expect(unlock).rejects.toThrow(/changed|cancelled/);
  await lock;
  await expect(invoke("wallet:status")).resolves.toMatchObject({ account: { unlocked: false } });
});

it.each([
  ["account:initialize-card", "initialize-profile"],
  ["security:change-password", "change-password-profile"],
])("reports a completed %s without unlocking after blur", async (handler, operation) => {
  const { invoke, window, waiting, resume, actions } = await wallet(operation);
  const write = invoke(handler, password, next, salt);
  await waiting;
  window.emit("blur");
  resume();
  await expect(write).resolves.toMatchObject({ exists: true, unlocked: false });
  await expect(invoke("wallet:status")).resolves.toMatchObject({ account: { unlocked: false } });
  expect(actions).toEqual([operation]);
});

it.each([
  ["account:initialize-card", "initialize-profile"],
  ["security:change-password", "change-password-profile"],
  ["security:unlock", "verify-profile"],
])("allows %s to unlock the unchanged card", async (handler, operation) => {
  const { invoke, waiting, resume, actions } = await wallet(operation);
  const args = operation === "verify-profile" ? [password, salt] : [password, next, salt];
  const request = invoke(handler, ...args);
  await waiting;
  resume();
  await expect(request).resolves.toMatchObject({ exists: true, unlocked: true });
  await expect(invoke("wallet:status")).resolves.toMatchObject({ account: { unlocked: true } });
  expect(actions).toEqual([operation]);
});

it("cancels a superseded unlock even if a newer request fails before verification", async () => {
  const { invoke, waiting, resume, actions } = await wallet();
  const original = invoke("security:unlock", password, salt);
  await waiting;
  const replacement = invoke("security:unlock", password, "04".repeat(16));
  resume();
  await Promise.all([
    expect(original).rejects.toThrow(/cancelled/),
    expect(replacement).rejects.toThrow(/changed/),
  ]);
  await expect(invoke("wallet:status")).resolves.toMatchObject({ account: { unlocked: false } });
  expect(actions).toEqual(["verify-profile"]);
});
