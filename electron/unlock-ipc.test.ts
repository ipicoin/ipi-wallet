import { randomUUID } from "node:crypto";
import { ContactKeys } from "./contact-record.js";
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
  const home = mkdtempSync(join(tmpdir(), "wallet-unlock-"));
  const app = Object.assign(new EventEmitter(), {
    getPath: () => home, isPackaged: false, requestSingleInstanceLock: () => true,
    enableSandbox: vi.fn(), whenReady: () => Promise.resolve(),
  });
  const window = Object.assign(new EventEmitter(), {
    removeMenu: vi.fn(), loadURL: vi.fn(), isDestroyed: () => false, isFocused: vi.fn(() => true),
    webContents: Object.assign(new EventEmitter(), { mainFrame: frame, setWindowOpenHandler: vi.fn(), send: vi.fn(), isDestroyed: () => false }),
  });
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: window.webContents }, ...args);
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
    credentialSalt: salt, publicKey: key(1), security: { supported: true, state: "locked", triesRemaining: 10, recoverySupported: true },
  };
  const waiting = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const actions: string[] = [];
  const book = { state: "factory", contactless: false, salt: "04".repeat(16), tries: 10, revision: 0 };
  const rows: { slot: number; blob: string }[] = [];
  const argumentsSeen: string[][] = [];
  vi.doMock("node:child_process", () => ({
    spawn(_command: string, [, action]: string[]) {
      const stdin = new PassThrough();
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
      stdin.once("data", async (chunk: Buffer) => {
        if (action.startsWith("contacts-")) argumentsSeen.push(JSON.parse(chunk.toString("utf8")));
        if (action !== "status-profile") actions.push(action);
        const reader = card.reader;
        if (action === "initialize-profile") card.initialized = true;
        if (action === "contacts-init") book.state = "active";
        const reply = action === "contacts-info" || action === "contacts-init" ? book
          : action === "contacts-list" ? { revision: book.revision, rows }
          : action === "verify-profile" ? { verified: true, reader }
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
  return { invoke, card, window, actions, book, rows, argumentsSeen, waiting: waiting.promise, resume: release.resolve };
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

it("refuses a different IPI key on the first read after initialization", async () => {
  const { invoke, card, waiting, resume, actions } = await wallet("initialize-profile");
  const write = invoke("account:initialize-card", password, next, salt);
  await waiting;
  card.publicKey = key(2);
  resume();
  await expect(write).rejects.toThrow(/initialization/);
  await expect(invoke("wallet:status")).resolves.toMatchObject({ account: { unlocked: false } });
  expect(actions).toEqual(["initialize-profile"]);
});

for (const chain of ["ethereum", "bitcoin"]) {
  it.each(["same", "key", "reader", "salt", "profile"])("checks the " + chain + " initialization readback (%s)", async change => {
    const { invoke, card, waiting, resume, actions } = await wallet("initialize-profile");
    card.profile = chain + "-mainnet-v2";
    const write = invoke("chains:initialize", chain, password, next, salt);
    await waiting;
    if (change === "key") card.publicKey = key(2);
    if (change === "reader") card.reader = "other";
    if (change === "salt") card.credentialSalt = "04".repeat(16);
    if (change === "profile") card.profile = "secure-v3";
    resume();
    if (change === "same") {
      const expected = Buffer.from(secp256k1.getPublicKey(Buffer.alloc(32, 1))).toString("hex");
      await expect(write).resolves.toMatchObject({ chain, initialized: true, publicKey: expected });
    } else {
      await expect(write).rejects.toThrow(/initialization/);
    }
    expect(actions).toEqual(["initialize-profile"]);
  });
}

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

it("enrolls only from the focused wallet and verifies IPI without starting a signing session", async () => {
  const { invoke, card, window, book, actions, argumentsSeen } = await wallet("none");
  const { account } = await invoke("wallet:status") as { account: { address: string } };
  const enroll = () => invoke("card-contacts:initialize", account.address, book.salt, next, password, salt);
  window.isFocused.mockReturnValueOnce(false);
  await expect(enroll()).rejects.toThrow("Return to the wallet");
  const original = card.publicKey;
  card.publicKey = key(2);
  await expect(enroll()).rejects.toThrow("Card changed");
  expect(actions).toEqual(["contacts-info"]);
  card.publicKey = original;
  await expect(enroll()).resolves.toMatchObject({ rows: [] });
  expect(actions.slice(1)).toEqual(["contacts-info", "verify-profile", "contacts-init", "contacts-list"]);
  expect(argumentsSeen.every(args => args[0] === original && !args.includes(next) && !args.includes(password))).toBe(true);
  await expect(invoke("wallet:status")).resolves.toMatchObject({ account: { unlocked: false } });
  window.emit("blur");
  expect(window.webContents.send).toHaveBeenCalledWith("card-contacts:locked");
});

it("accepts a full encrypted list above 64 KiB and invalidates the session on minimize", async () => {
  const { invoke, card, window, rows, book, actions } = await wallet("none");
  const { account } = await invoke("wallet:status") as { account: { address: string } };
  const keys = new ContactKeys(card.publicKey, book.salt, next);
  book.state = "active";
  book.revision = 200;
  for (let slot = 0; slot < 200; slot++) {
    rows.push({ slot, blob: keys.seal(slot, {
      id: randomUUID(), name: "Recipient " + slot, asset: "ethereum",
      address: "0x" + (slot + 1).toString(16).padStart(2, "0").repeat(20),
    }) });
  }
  keys.destroy();
  expect(Buffer.byteLength(JSON.stringify(rows))).toBeGreaterThan(64 * 1024);
  const result = await invoke("card-contacts:unlock", account.address, book.salt, next) as { session: string; rows: { id: string }[] };
  expect(result.rows).toHaveLength(200);
  window.emit("minimize");
  await expect(invoke("card-contacts:remove", account.address, result.session, result.rows[0].id)).rejects.toThrow("locked");
  expect(actions).toEqual(["contacts-list"]);
});
