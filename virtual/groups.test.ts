import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sharedRelease } from "../electron/shared-release.js";
import { generateCard, inspectCard } from "./card.js";
import { type Group, type GroupAction, Groups } from "./groups.js";
import { invitations } from "./invitations.js";
import { saveCard } from "./storage.js";

async function card(name: string) {
  const password = randomBytes(22).toString("base64url");
  const text = await generateCard(name, password);
  return { ...inspectCard(text), text, password };
}
type Card = Awaited<ReturnType<typeof card>>;
let a: Card, b: Card, c: Card;
let profile: string, other: string;
const path = (who: Card) => join(profile, who.name + ".ipicard");
const file = (name: string) => join(profile, name + ".ipivault");
const hash = (text: string) => createHash("sha256").update(text).digest();
const pretty = (value: unknown) => JSON.stringify(value, null, 2) + "\n";

// Stub only the native VM boundary. Check the actual wire bytes and verify
// each signature against the generated cards before returning a roster.
async function replay(input: string) {
  const { nonce, actions } = JSON.parse(input);
  expect(input).toBe(pretty({ nonce, actions }));
  expect(nonce).toMatch(/^[a-f0-9]{64}$/);
  const members = new Set<string>(), pending = new Map<string, string>();
  const history: Group["history"] = [];
  for (const [i, entry] of actions.entries()) {
    const { publicKey, signature, action, address } = entry;
    expect(Object.keys(entry)).toEqual(["publicKey", "signature", "action", "address"]);
    const sender = [a, b, c].find(who => who.publicKey === publicKey);
    if (!sender) throw new Error("Unrecognized sender");
    const prefix = JSON.stringify({ nonce, actions: actions.slice(0, i) });
    const digest = hash(["ipi-virtual-lab/vault/v1", prefix, JSON.stringify({ action, address })].join("\0"));
    expect(secp256k1.verify(Buffer.from(signature, "hex"), digest, Buffer.from(publicKey, "hex"),
      { prehash: false, lowS: true, format: "compact" })).toBe(true);
    const controller = sender.address;
    switch (action) {
      case "instantiate": members.add(controller); break;
      case "invite_card": pending.set(address, controller); break;
      case "cancel_invitation": pending.delete(address); break;
      case "accept_invitation": pending.delete(controller); members.add(controller); break;
      case "remove_card":
        members.delete(address);
        for (const [target, inviter] of pending) if (inviter === address) pending.delete(target);
        break;
    }
    const id = String(i + 1);
    history.push({ id, height: id, controller, action, address: action === "accept_invitation" ? controller : address || null });
  }
  const chainId = "ipi-virtual-lab-1";
  const vault = bech32.encode("ipi", bech32.toWords(hash([chainId, "vault", history[0].controller, nonce].join("/"))));
  return {
    chainId, vault, wasmSha256: sharedRelease.vault, wasmvm: "2.3.7",
    members: [...members].sort(), invitations: [...pending.keys()].sort(), history,
  };
}
const vm = vi.fn<(input: string) => Promise<unknown>>(replay);
const session = (who: Card, directory = profile) => new Groups(directory, path(who), who.text, vm);
async function importGroup(groups: Groups, path: string) {
  const review = await groups.preview(path);
  return groups.confirmImport(review.id!);
}
async function change(groups: Groups, sender: Card, action: GroupAction, target?: Card) {
  const review = groups.review(action, target?.address);
  expect(review).toMatchObject({ action, address: target?.address ?? "", id: expect.stringMatching(/^[a-f0-9]{48}$/) });
  const result = await groups.confirm(review.id, sender.password);
  expect(result.vault).toEqual(review.vault);
  return result;
}

beforeAll(async () => {
  a = await card("A");
  b = await card("B");
  c = await card("C");
}, 20_000);
beforeEach(async () => {
  vm.mockReset();
  profile = await mkdtemp(join(tmpdir(), "ipi-lab-vault-"));
  other = join(profile, "another-device");
  await mkdir(other);
  for (const who of [a, b, c]) await saveCard(path(who), who.text);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(profile, { recursive: true, force: true });
});

describe("signed local groups", { timeout: 20_000 }, () => {
  it("recovers without exports, requires acceptance and invalidates invitations issued by a removed member", async () => {
    const first = session(a);
    const created = await change(first, a, "instantiate");
    expect(created.members).toEqual([a.address]);
    expect(await session(a).list()).toEqual([created]);
    expect(await session(b).list()).toEqual([]);
    expect(() => first.review("remove_card", a.address)).toThrow();
    expect(() => first.review("invite_card", a.address)).toThrow();
    expect(() => first.review("invite_card", created.vault)).toThrow();
    expect(() => first.review("invite_card", b.address.toUpperCase())).toThrow();
    expect(() => first.review("transfer" as GroupAction, b.address)).toThrow();
    const invited = await change(first, a, "invite_card", b);
    expect(invited.members).toEqual([a.address]);
    expect(invited.invitations).toEqual([b.address]);
    expect(() => first.review("accept_invitation")).toThrow();
    expect(() => first.review("invite_card", b.address)).toThrow();
    const second = session(b);
    expect(await second.list()).toEqual([invited]);
    await second.openLocal(created.vault);
    expect(() => second.review("invite_card", c.address)).toThrow();
    expect(() => second.review("accept_invitation", b.address)).toThrow();
    const joined = await change(second, b, "accept_invitation");
    expect(joined.members).toEqual([a.address, b.address].sort());
    const offered = await change(second, b, "invite_card", c);
    expect(invitations(offered, b.address).own).toBe(1);
    expect(invitations(offered, a.address).own).toBe(0);
    expect(await session(c).list()).toHaveLength(1);
    await first.openLocal(created.vault);
    const removed = await change(first, a, "remove_card", b);
    expect(removed).toMatchObject({ members: [a.address], invitations: [] });
    expect(await second.list()).toEqual([]);
    expect(await session(c).list()).toEqual([]);
    const renewed = await change(first, a, "invite_card", c);
    const recipient = session(c);
    await recipient.openLocal(created.vault);
    expect(recipient.review("accept_invitation").inviter).toBe(a.address);
    expect(invitations(renewed, a.address).issuers.get(c.address)).toBe(a.address);
    const final = await change(first, a, "cancel_invitation", c);
    expect(final.history.map(row => row.action)).toEqual([
      "instantiate", "invite_card", "accept_invitation", "invite_card", "remove_card", "invite_card", "cancel_invitation",
    ]);
    expect((await change(first, a, "instantiate")).vault).not.toEqual(created.vault);
    expect(await session(a).list()).toHaveLength(2);
  });

  it("imports a signed prefix, accepts on a separate device and refuses conflicting branches", async () => {
    const first = session(a);
    const created = await change(first, a, "instantiate");
    await first.save(file("genesis"));
    await change(first, a, "invite_card", b);
    await first.save(file("invited"));
    const second = session(b, other);
    expect((await importGroup(second, file("invited"))).invitations).toEqual([b.address]);
    const joined = await change(second, b, "accept_invitation");
    await second.save(file("joined"));
    expect(await importGroup(first, file("joined"))).toEqual(joined);
    expect(await importGroup(first, file("genesis"))).toEqual(joined);
    const latest = await change(first, a, "invite_card", c);
    await change(second, b, "remove_card", a);
    await second.save(file("fork"));
    const fork = await first.preview(file("fork"));
    expect(fork).toMatchObject({ status: "conflict", common: 3, local: latest });
    expect(fork.id).toBeUndefined();
    await expect(first.confirmImport("")).rejects.toThrow();
    await expect(importGroup(first, file("fork"))).rejects.toThrow();
    expect(await session(a).openLocal(created.vault)).toEqual(latest);
    await expect(first.save(file("wrong"))).rejects.toThrow();
  });

  it("shows a verified diff without persisting it and consumes only the reviewed plan", async () => {
    const source = session(a), target = session(b, other);
    const created = await change(source, a, "instantiate");
    await source.save(file("old"));
    const invited = await change(source, a, "invite_card", b);
    const sha256 = await source.save(file("offer"));
    const first = await target.preview(file("offer"));
    expect(first).toMatchObject({ status: "new", common: 0, sha256, incoming: invited });
    await expect(stat(join(other, "virtual-history"))).rejects.toMatchObject({ code: "ENOENT" });
    target.cancel();
    await expect(target.confirmImport(first.id!)).rejects.toThrow();
    await importGroup(target, file("old"));
    const next = await target.preview(file("offer"));
    expect(next).toMatchObject({ status: "advance", common: 1, incoming: invited, local: created });
    next.incoming.members.push(c.address);
    expect(await target.confirmImport(next.id!)).toEqual(invited);
    await expect(target.confirmImport(next.id!)).rejects.toThrow();
    expect((await target.preview(file("offer"))).status).toBe("current");
    const older = await target.preview(file("old"));
    expect(older).toMatchObject({ status: "older", common: 1, local: invited, incoming: created });
    expect(await target.confirmImport(older.id!)).toEqual(invited);
  });

  it("rejects replaced files, card swaps, expired imports and concurrent local changes", async () => {
    const source = session(a), target = session(b, other);
    await change(source, a, "instantiate");
    await source.save(file("old"));
    await change(source, a, "invite_card", b);
    await source.save(file("offer"));
    const old = await target.preview(file("old"));
    await writeFile(file("old"), await readFile(file("offer")));
    await expect(target.confirmImport(old.id!)).rejects.toThrow();
    const cardSwap = await target.preview(file("offer"));
    await writeFile(path(b), a.text);
    await expect(target.confirmImport(cardSwap.id!)).rejects.toThrow();
    await writeFile(path(b), b.text);
    const expired = await target.preview(file("offer"));
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 180_000);
    await expect(target.confirmImport(expired.id!)).rejects.toThrow();
    now.mockRestore();
    await expect(stat(join(other, "virtual-history"))).rejects.toMatchObject({ code: "ENOENT" });
    const concurrent = await target.preview(file("offer"));
    await importGroup(session(b, other), file("offer"));
    await expect(target.confirmImport(concurrent.id!)).rejects.toThrow();
  });

  it("consumes cancelled, replaced, expired and failed previews and verifies the selected card again", async () => {
    const first = session(a);
    const cancelled = first.review("instantiate");
    first.cancel();
    await expect(first.confirm(cancelled.id, a.password)).rejects.toThrow();
    const earlier = first.review("instantiate"), later = first.review("instantiate");
    await expect(first.confirm(earlier.id, a.password)).rejects.toThrow();
    await expect(first.confirm(later.id, a.password)).rejects.toThrow();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const old = first.review("instantiate");
    clock.mockReturnValue(now + 180_000);
    await expect(first.confirm(old.id, a.password)).rejects.toThrow();
    const wrong = first.review("instantiate");
    await expect(first.confirm(wrong.id, b.password)).rejects.toThrow();
    await expect(first.confirm(wrong.id, a.password)).rejects.toThrow();
    const changed = first.review("instantiate");
    await writeFile(path(a), b.text);
    await expect(first.confirm(changed.id, a.password)).rejects.toThrow();
    expect(vm).not.toHaveBeenCalled();
    await writeFile(path(a), a.text);
    vm.mockImplementationOnce(async input => {
      clock.mockReturnValue(now + 360_000);
      return replay(input);
    });
    await expect(change(first, a, "instantiate")).rejects.toThrow();
    vm.mockImplementationOnce(async input => {
      await writeFile(path(a), b.text);
      return replay(input);
    });
    await expect(change(first, a, "instantiate")).rejects.toThrow();
    expect(await session(a).list()).toEqual([]);
  });

  it("persists only an exact VM agreement and binds the signature to the reviewed target", async () => {
    const first = session(a);
    const created = await change(first, a, "instantiate");
    vm.mockRejectedValueOnce(new Error("VM rejected action"));
    await expect(change(first, a, "invite_card", b)).rejects.toThrow();
    vm.mockImplementationOnce(async input => ({ ...await replay(input), invitations: [c.address] }));
    await expect(change(first, a, "invite_card", b)).rejects.toThrow();
    expect(await session(a).list()).toEqual([created]);
    const review = first.review("invite_card", b.address);
    review.address = c.address;
    const result = await first.confirm(review.id, a.password);
    expect(result.invitations).toEqual([b.address]);
    await expect(first.confirm(review.id, a.password)).rejects.toThrow();
  });

  it("does not commit or export a stale selection when another session wins during signing", async () => {
    const first = session(a), competing = session(a);
    const created = await change(first, a, "instantiate");
    await competing.openLocal(created.vault);
    vm.mockImplementationOnce(async input => {
      await change(competing, a, "invite_card", c);
      return replay(input);
    });
    await expect(change(first, a, "invite_card", b)).rejects.toThrow();
    await expect(change(first, a, "invite_card", b)).rejects.toThrow();
    await expect(first.save(file("stale"))).rejects.toThrow();
    expect((await first.openLocal(created.vault)).invitations).toEqual([c.address]);
  });

  it("replays a 64-action import, refuses an extra action and enforces the invitation limit", async () => {
    // Generate a long public fixture with a disposable external controller.
    // These signatures are created independently of the Wallet signing API.
    const secret = secp256k1.utils.randomSecretKey();
    const publicKey = Buffer.from(secp256k1.getPublicKey(secret)).toString("hex");
    const raw = secp256k1.getPublicKey(secret, false).subarray(1);
    const controller = bech32.encode("ipi", bech32.toWords(keccak_256(raw).subarray(-20)));
    const nonce = randomBytes(32).toString("hex");
    const chainId = "ipi-virtual-lab-1";
    const vault = bech32.encode("ipi", bech32.toWords(hash([chainId, "vault", controller, nonce].join("/"))));
    const history: Group["history"] = [];
    const actions: { publicKey: string; signature: string; action: GroupAction; address: string }[] = [];
    function sign(action: GroupAction, address: string) {
      const digest = hash(["ipi-virtual-lab/vault/v1", JSON.stringify({ nonce, actions }),
        JSON.stringify({ action, address })].join("\0"));
      const proof = secp256k1.sign(digest, secret, { prehash: false, lowS: true, format: "compact" });
      actions.push({ publicKey, signature: Buffer.from(proof).toString("hex"), action, address });
      const id = String(actions.length);
      history.push({ id, height: id, controller, action, address: address || null });
    }
    const second = session(b, other);
    try {
      sign("instantiate", "");
      for (let i = 0; i < 33; i++) {
        sign("invite_card", bech32.encode("ipi", bech32.toWords(hash(String(i)).subarray(0, 20))));
      }
      await writeFile(file("full"), pretty({ nonce, actions }));
      await expect(importGroup(second, file("full"))).rejects.toThrow();
      expect(vm).not.toHaveBeenCalled();
      actions.length = history.length = 1;
      for (let i = 0; i < 31; i++) {
        sign("invite_card", b.address);
        sign("cancel_invitation", b.address);
      }
      // At 63 actions the owner still has room for one change, but a
      // new invitation could never be accepted in the same journal.
      expect(actions).toHaveLength(63);
      vi.spyOn(secp256k1.utils, "randomSecretKey").mockReturnValueOnce(secret.slice());
      const owner = await card("Owner");
      expect(owner.address).toBe(controller);
      await saveCard(path(owner), owner.text);
      const creator = session(owner);
      await writeFile(file("last-slot"), pretty({ nonce, actions }));
      vm.mockResolvedValueOnce({ vault, history, members: [controller], invitations: [],
        chainId, wasmvm: "2.3.7", wasmSha256: sharedRelease.vault });
      const almostFull = await importGroup(creator, file("last-slot"));
      expect(invitations(almostFull, controller).remaining).toBe(1);
      expect(() => creator.review("invite_card", b.address)).toThrow();
      // Historical snapshots using that last slot still import.
      sign("invite_card", b.address);
    } finally { secret.fill(0); }
    const expected = { vault, history, members: [controller], invitations: [b.address] };
    vm.mockResolvedValue({ ...expected, chainId, wasmvm: "2.3.7", wasmSha256: sharedRelease.vault });
    const input = pretty({ nonce, actions });
    await writeFile(file("full"), input);
    expect(await importGroup(second, file("full"))).toEqual(expected);
    expect(() => second.review("accept_invitation")).toThrow();
    expect(await session(b, other).openLocal(vault)).toEqual(expected);
    await second.save(file("copy"));
    expect(await readFile(file("copy"), "utf8")).toEqual(input);
  });

  it("exports only signed public fields, rejects damage before import and avoids symlinks or overwrites", async () => {
    const first = session(a);
    const created = await change(first, a, "instantiate");
    const original = file("original");
    await first.save(original);
    const text = await readFile(original, "utf8");
    expect((await stat(original)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(text)).toEqual({ nonce: expect.stringMatching(/^[a-f0-9]{64}$/), actions: [{
      publicKey: a.publicKey, signature: expect.stringMatching(/^[a-f0-9]{128}$/), action: "instantiate", address: "",
    }] });
    const symlinked = file("symlink");
    await symlink(original, symlinked);
    const alias = join(profile, "alias");
    await symlink(profile, alias);
    const second = session(a, other);
    for (const path of [original, symlinked, join(alias, "new.ipivault"), file("wrong") + ".json"]) {
      await expect(first.save(path)).rejects.toThrow();
    }
    expect(await readFile(original, "utf8")).toEqual(text);
    for (const path of [symlinked, join(alias, "original.ipivault")]) await expect(importGroup(second, path)).rejects.toThrow();
    const doc = JSON.parse(text);
    const entry = doc.actions[0];
    for (const data of [
      text.trim(), " ".repeat(32769), pretty({ ...doc, extra: true }),
      pretty({ ...doc, nonce: "a".repeat(64) }), pretty({ ...doc, actions: Array(65).fill(entry) }),
      pretty({ ...doc, actions: [{ ...entry, publicKey: b.publicKey }] }),
      pretty({ ...doc, actions: [{ ...entry, signature: "0".repeat(128) }] }),
    ]) {
      await writeFile(file("bad"), data);
      await expect(importGroup(second, file("bad"))).rejects.toThrow();
    }
    vm.mockImplementationOnce(async input => ({ ...await replay(input), wasmSha256: "a".repeat(64) }));
    await expect(importGroup(second, original)).rejects.toThrow();
    expect(await second.list()).toEqual([]);
    expect(await importGroup(second, original)).toEqual(created);
  });
});
