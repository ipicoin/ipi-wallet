import { testKeyring } from "./fixtures/keyring.js";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bech32 } from "@scure/base";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { expirePayments, PaymentRecovery } from "./payment-recovery.js";
import type { CardTransfer } from "./transfer-types.js";

const address = (seed: number) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, seed)));
const owner = address(1);
const other = address(2);
const retentionMs = 30 * 86_400_000;
const now = Date.UTC(2026, 11, 14);
const row: CardTransfer = {
  txHash: "AD".repeat(32), sender: owner, recipient: other, createdAt: now,
  amount: "9876543210987654321", fee: "123", state: "pending", height: null, code: null,
};
const snapshot = { transfers: [row], checkouts: [] };
let home: string;
let folder: string;
const file = () => join(folder, readdirSync(folder)[0]);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wallet-recovery-"));
  folder = join(home, "payment-recovery");
  vi.useFakeTimers({ now });
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(home, { recursive: true, force: true });
});

it("keeps historical recovery records separate when the same card opens on Finance", () => {
  const keyring = testKeyring();
  const scope = (chain: string) => createHash("sha256")
    .update(JSON.stringify(["ipi-wallet-pending-v1", chain, owner])).digest("hex") + ".json";
  const wallet = new PaymentRecovery(home, owner, keyring);
  wallet.enable(snapshot);
  expect(readdirSync(folder)).toEqual([scope("ipi-r1-finance-37905100-1")]);
  const archive = join(folder, scope("ipi-testnet-1"));
  writeFileSync(archive, "archived data", { mode: 0o600 });
  expect(new PaymentRecovery(home, owner, keyring).open()).toEqual(snapshot);
  wallet.disable();
  expect(new PaymentRecovery(home, owner, keyring).open().transfers).toEqual([]);
  expect(readFileSync(archive, "utf8")).toBe("archived data");
});

it("starts off, persists only allowlisted fields and deletes the file on opt-out", () => {
  const keyring = testKeyring();
  const recovery = new PaymentRecovery(home, owner, keyring);
  expect(recovery.open().transfers).toEqual([]);
  recovery.save(snapshot);
  expect(existsSync(folder)).toBe(false);
  const review = { ...row, credential: "do not persist", bytes: [1, 2, 3], privateKey: "unknown" };
  recovery.enable({ transfers: [review], checkouts: [] });
  expect(recovery.mode).toBe("on");
  expect(statSync(folder).mode & 0o777).toBe(0o700);
  expect(statSync(file()).mode & 0o777).toBe(0o600);
  const bytes = readFileSync(file(), "utf8");
  for (const value of [owner, row.recipient, row.txHash, row.amount, "do not persist"]) expect(bytes).not.toContain(value);
  expect(new PaymentRecovery(home, owner, keyring).open()).toEqual(snapshot);
  const different = new PaymentRecovery(home, other, keyring);
  expect(different.open().transfers).toEqual([]);
  expect(different.mode).toBe("off");
  recovery.disable();
  expect(readdirSync(folder)).toEqual([]);
  expect(recovery.mode).toBe("off");
});

it("removes expired ciphertext even for inactive accounts, without extending expiry on save", () => {
  const keyring = testKeyring();
  const recovery = new PaymentRecovery(home, owner, keyring);
  recovery.enable(snapshot);
  vi.setSystemTime(now + retentionMs - 1);
  const newer = { ...row, txHash: "EF".repeat(32), createdAt: Date.now() };
  recovery.save({ transfers: [newer, row], checkouts: [] });
  expect(expirePayments(home)).toBe(now + retentionMs);
  expect(new PaymentRecovery(home, owner, keyring).open().transfers).toEqual([newer, row]);
  vi.setSystemTime(now + 30 * 86400000);
  expirePayments(home);
  expect(JSON.parse(readFileSync(file(), "utf8")).rows).toHaveLength(1);
  expect(new PaymentRecovery(home, owner, keyring).open().transfers).toEqual([newer]);
  vi.setSystemTime(now + 2 * retentionMs);
  expect(new PaymentRecovery(home, owner, keyring).open().transfers).toEqual([]);
  expect(JSON.parse(readFileSync(file(), "utf8")).rows).toEqual([]);
});

it("refuses unknown or fallback storage and never leaves a plaintext or partial snapshot", () => {
  const keyring = testKeyring();
  for (const storage of [
    { ...keyring, getSelectedStorageBackend: () => "basic_text" as const },
    { ...keyring, getSelectedStorageBackend: () => "unknown" as const },
    { ...keyring, isEncryptionAvailable: () => false },
    { ...keyring, encryptString: () => Buffer.from("v10fallback") },
  ]) {
    const recovery = new PaymentRecovery(home, owner, storage);
    expect(() => recovery.enable(snapshot)).toThrow(/keyring/);
    expect(recovery.mode).toBe("off");
    expect(existsSync(folder)).toBe(false);
  }
});

it("fails closed on corruption, switched accounts, key loss and manipulated expiry", () => {
  const keyring = testKeyring();
  const recovery = new PaymentRecovery(home, owner, keyring);
  recovery.enable(snapshot);
  const path = file();
  const original = readFileSync(path, "utf8");
  const different = new PaymentRecovery(home, other, keyring);
  different.enable({ transfers: [], checkouts: [] });
  const second = readdirSync(folder).map(name => join(folder, name)).find(name => name !== path)!;
  writeFileSync(second, original);
  expect(different.open().transfers).toEqual([]);
  expect(different.mode).toBe("blocked");
  const lost = new PaymentRecovery(home, owner, testKeyring());
  lost.open();
  expect(lost.mode).toBe("blocked");
  const changed = JSON.parse(original);
  changed.rows[0].expires++;
  const expired = JSON.parse(original);
  expired.rows[0].expires = now - 1;
  for (const bad of [JSON.stringify(changed), JSON.stringify(expired), original.slice(0, -5)]) {
    writeFileSync(path, bad);
    expirePayments(home);
    const reopened = new PaymentRecovery(home, owner, keyring);
    expect(reopened.open().transfers).toEqual([]);
    expect(reopened.mode).toBe("blocked");
    expect(() => reopened.save(snapshot)).toThrow();
    expect(readFileSync(path, "utf8")).toBe(bad);
  }
});

it("refuses another sender and leaves the previous checkpoint intact on failure", () => {
  const keyring = testKeyring();
  const recovery = new PaymentRecovery(home, owner, keyring);
  recovery.enable(snapshot);
  expect(() => recovery.save({ transfers: [{ ...row, sender: other }], checkouts: [] })).toThrow();
  expect(new PaymentRecovery(home, owner, keyring).open()).toEqual(snapshot);
  expect(readdirSync(folder)).toHaveLength(1);
});

it("blocks access during host failure without modifying a valid recovery checkpoint", () => {
  const keyring = testKeyring();
  const recovery = new PaymentRecovery(home, owner, keyring);
  recovery.enable(snapshot);
  const bytes = readFileSync(file());
  try {
    vi.stubEnv("IPI_ROM_BIN", "/dev/null/missing-ipi-rom");
    expect(recovery.open()).toEqual({ transfers: [], checkouts: [] });
    expect(recovery.mode).toBe("blocked");
    expect(() => recovery.assertReady()).toThrow();
    expect(() => recovery.save(snapshot)).toThrow();
    expect(() => expirePayments(home, now + retentionMs)).toThrow();
    expect(readFileSync(file())).toEqual(bytes);
  } finally { vi.unstubAllEnvs(); }
  expect(recovery.open()).toEqual(snapshot);
  expect(recovery.mode).toBe("on");
});

it("refuses final transfers and unsafe timestamps before replacing a checkpoint", () => {
  const keyring = testKeyring();
  const recovery = new PaymentRecovery(home, owner, keyring);
  recovery.enable(snapshot);
  for (const invalid of [{ state: "confirmed" as const }, { createdAt: Number.MAX_SAFE_INTEGER }]) {
    expect(() => recovery.save({ transfers: [{ ...row, ...invalid }], checkouts: [] })).toThrow();
    expect(recovery.mode).toBe("blocked");
    expect(recovery.open()).toEqual(snapshot);
  }
});
