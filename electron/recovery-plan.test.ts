import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { fetchJson } from "./network.js";
import { access, history, progress, restore, retention } from "./recovery-plan.js";
import { broadcastAndConfirm, CardTransfers } from "./transactions.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
afterEach(() => { vi.unstubAllEnvs(); });

it("keeps an unreadable store blocked until deletion or a verified restore", () => {
  const failed = access("on", "failure");
  expect(failed).toEqual({ mode: "blocked", ready: false, write: false });
  expect(access(failed.mode, "enable")).toEqual(failed);
  expect(access("blocked", "check")).toEqual(failed);
  expect(access("blocked", "deleted")).toEqual({ mode: "off", ready: true, write: false });
  expect(access("blocked", "restored")).toEqual({ mode: "on", ready: true, write: true });
});

it("retains positions in original order and expires at the inclusive boundary", () => {
  const now = Date.UTC(2026, 11, 14);
  const old = now - 30 * 86_400_000;
  const { live, next, expires } = retention("index", [old, now, old + 1, old - 1], now);
  expect(live).toEqual([1, 2]);
  expect(next).toBe(now + 1);
  expect(expires).toEqual([now, now + 30 * 86_400_000, now + 1, now - 1]);
  expect(retention("sweep", expires, now)).toMatchObject({ live, next });
  expect(retention("sweep", [], now).next).toBe(now + 3_600_000);
  for (const invalid of [-1, 0, 0.1, NaN, Number.MAX_SAFE_INTEGER]) {
    expect(() => retention("index", [invalid], now)).toThrow();
  }
});

it("allows only unfinished rows of the matching kind back into a session", () => {
  expect(() => restore(["pending", "unverified"], [], [])).toThrow();
  expect(() => restore(["confirmed"], [], [])).toThrow();
  expect(() => restore([], ["settled"], [true])).toThrow();
  expect(() => restore([], ["unverified"], [false])).toThrow();
  expect(() => restore([], ["pending"], [true])).toThrow();
  expect(() => restore([], ["pending"], [])).toThrow();
  expect(() => restore(["pending"], ["pending", "unverified"], [false, true])).not.toThrow();
  expect(() => restore([], Array(100).fill("unverified"), Array(100).fill(true))).not.toThrow();
  expect(() => restore([], Array(101).fill("pending"), Array(101).fill(false))).toThrow();
  const states = ["pending", "settled", "unverified", "failed"] as const;
  expect(history(true, [...states], "pending").positions).toEqual([0, 2]);
  expect(history(true, [...states], "list").positions).toEqual([3, 2, 1, 0]);
});

it("never discards unresolved transfers when inserting another payment", () => {
  const pending = Array(25).fill("pending");
  expect(history(false, pending, "insert").evict).toBeNull();
  expect(history(false, pending, "list", 1).positions).toEqual([20, 21, 22, 23, 24]);
  pending[22] = "confirmed";
  pending[2] = "rejected";
  expect(history(false, pending, "insert").evict).toBe(22);
  expect(() => history(false, ["confirmed"], "insert")).toThrow();
});

it("blocks settlement on a missing, failed or mismatched proof and ignores late replies", () => {
  for (const evidence of [{}, { code: 4, sameHeight: true }, { code: 0, sameHeight: false }]) {
    expect(progress("checkout", "unverified", "proof", evidence).steps).toEqual([]);
  }
  expect(progress("checkout", "unverified", "proof", { code: 0, sameHeight: true }).steps).toEqual(["settle"]);
  expect(progress("checkout", "settled", "posted", { code: 4 }).steps).toEqual([]);
  expect(progress("transfer", "confirmed", "receipt", { code: 4, matches: true }).steps).toEqual([]);
  expect(() => progress("transfer", "pending", "posted", { code: 2 ** 32 })).toThrow();
});

it("cannot send a transfer or a Vault transaction without a host", async () => {
  vi.stubEnv("IPI_ROM_BIN", "/dev/null/missing-ipi-rom");
  const bytes = Buffer.from("synthetic transaction");
  const hash = createHash("sha256").update(bytes).digest("hex");
  const review = { sender: "alice", recipient: "bob", amount: "12", fee: "1" };
  const persist = vi.fn();
  await expect(new CardTransfers([], persist).broadcast(bytes, hash, review)).rejects.toThrow();
  await expect(broadcastAndConfirm(bytes, hash)).rejects.toThrow();
  expect(persist).not.toHaveBeenCalled();
  expect(fetchJson).not.toHaveBeenCalled();
});
