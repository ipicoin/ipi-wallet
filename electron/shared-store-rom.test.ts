import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bech32 } from "@scure/base";
import { expect, it, onTestFinished } from "vitest";
import { SharedStore } from "./shared-store.js";

const address = (length: number, byte: number) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(length, byte)));
const vault = address(32, 1), card = address(20, 2), invitee = address(20, 3);
const digital = { chainId: "local", collection: address(32, 4), rest: "https://local.invalid", codeId: "3", wasmSha256: "a".repeat(64) };
const profile = { digital, vault, physical: null, codeId: "4", wasmSha256: "b".repeat(64) };
const id = createHash("sha256").update(["local", digital.collection, "-", "4", profile.wasmSha256, card].join("/")).digest("hex");
const pending = { vault, timeout: "18446744073709551615", hash: "A".repeat(64), invitee };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "rom-links-"));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const store = new SharedStore(root, profile);
  return { root, store, legacy: join(store.folder, id + ".json") };
}

it("imports a pending legacy submission once and requires its exact hash for resolution", () => {
  const { root, store, legacy } = fixture();
  writeFileSync(legacy, JSON.stringify({ vault, pending }));
  expect(store.read(card)).toEqual({ vault, pending });
  const next = new SharedStore(root, profile);
  expect(() => next.write(card, { vault }, "B".repeat(64))).toThrow();
  expect(() => next.write(card, { vault, pending: { ...pending, hash: "B".repeat(64) } })).toThrow();
  expect(() => next.write(card, { vault: null }, pending.hash)).toThrow();
  expect(store.read(card)).toEqual({ vault, pending });
  next.write(card, { vault }, pending.hash);
  expect(new SharedStore(root, profile).read(card)).toEqual({ vault });
  expect(new SharedStore(root, { ...profile, codeId: "5" }).read(card)).toEqual({ vault: null });
});

it("blocks malformed migration and tolerates a crash just after receipt export", () => {
  const { store, legacy } = fixture();
  writeFileSync(legacy, JSON.stringify({ vault, pending: { ...pending, timeout: "0" } }));
  expect(() => store.read(card)).toThrow("Cannot read");
  writeFileSync(legacy, JSON.stringify({ vault, pending }));
  const tx = store.read(card).pending!;
  writeFileSync(join(store.folder, tx.hash + ".json"), JSON.stringify(tx));
  store.acknowledge(card, tx);
  expect(store.read(card)).toEqual({ vault });
});
