import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generateCard, inspectCard } from "./card.js";
import { appendHistory, readHistory } from "./history.js";
import { prepareNft } from "./nft.js";
import { rehearse } from "./rehearsal.js";
import { authenticate, LabSession } from "./session.js";
import { loadBundle, loadCard, saveBundle, saveCard } from "./storage.js";
import { historyState, signTransfer } from "./transfer.js";

// Keep real cards, NFT keys, proofs, file checks and history. Only the VM
// result is injected, including changes while a rehearsal is in flight.
vi.mock("./rehearsal.js", () => ({ rehearse: vi.fn() }));
const vm = vi.mocked(rehearse);
const password = () => randomBytes(22).toString("base64url");
const nftPassword = password();
const image = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
const failed = { kind: "error" };

async function card(name: string) {
  const pin = password();
  const text = await generateCard(name, pin);
  return { name, pin, text, address: inspectCard(text).address };
}
type Card = Awaited<ReturnType<typeof card>>;
let a: Card, b: Card, c: Card;
let nft: Awaited<ReturnType<typeof prepareNft>>;
let profile: string, directory: string;
const path = (who: Card) => join(profile, who.name + ".ipicard");
const rows = () => readHistory(profile, nft.mint);

beforeAll(async () => {
  a = await card("A");
  b = await card("B");
  c = await card("C");
  nft = await prepareNft(a.address, "session:01", "Bilet", image, nftPassword);
}, 20_000);

beforeEach(async () => {
  vm.mockReset().mockResolvedValue("passed");
  profile = await mkdtemp(join(tmpdir(), "ipi-lab-session-"));
  for (const who of [a, b, c]) await saveCard(path(who), who.text);
  directory = await saveBundle(profile, { ...nft, image });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(profile, { recursive: true, force: true });
});

async function session(who: Card) {
  const file = await loadCard(path(who));
  const account = await authenticate(file, who.pin);
  expect(account).toEqual({ name: who.name, address: who.address });
  return new LabSession(profile, account, path(who), file);
}

async function ready() {
  const lab = await session(a);
  await expect(lab.open(directory, nftPassword)).resolves.toMatchObject({
    kind: "token", token: { owner: a.address, owners: [a.address], rehearsal: "passed" },
  });
  expect(lab.canTransfer()).toBe(true);
  return lab;
}

async function review(lab: LabSession, who: Card) {
  const reply = await lab.chooseRecipient(path(who), who.pin);
  if (reply.kind !== "review") throw new Error("Missing recipient review.");
  expect(reply.review).toEqual({
    id: expect.stringMatching(/^[0-9a-f]{48}$/), recipient: { name: who.name, address: who.address },
  });
  return reply.review.id;
}

describe("file-backed transfer sessions", { timeout: 20_000 }, () => {
  it("only enables transfers after authenticating the NFT and passing the VM check", async () => {
    const lab = await session(a);
    await expect(lab.chooseRecipient(path(b), b.pin)).resolves.toMatchObject(failed);
    await expect(lab.open(directory, password())).rejects.toThrow();
    expect(vm).not.toHaveBeenCalled();
    for (const rehearsal of ["disabled", "failed"] as const) {
      vm.mockResolvedValueOnce(rehearsal);
      await expect(lab.open(directory, nftPassword)).resolves.toMatchObject({ kind: "token", token: { rehearsal } });
      expect(lab.canTransfer()).toBe(false);
      await expect(lab.chooseRecipient(path(b), b.pin)).resolves.toMatchObject(failed);
    }
    expect(await rows()).toEqual([]);
  });

  it("invalidates cancelled, replaced, mismatched and expired reviews before signing", async () => {
    const lab = await ready();
    const cancelled = await review(lab, b);
    lab.cancel();
    await expect(lab.transfer(cancelled, a.pin, nftPassword)).resolves.toMatchObject(failed);
    const previous = await review(lab, b);
    const next = await review(lab, c);
    expect(next).not.toBe(previous);
    await expect(lab.transfer(previous, a.pin, nftPassword)).resolves.toMatchObject(failed);
    await expect(lab.transfer(next, a.pin, nftPassword)).resolves.toMatchObject(failed);
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    const expired = await review(lab, b);
    clock.mockReturnValue(now + 180_000);
    await expect(lab.transfer(expired, a.pin, nftPassword)).resolves.toMatchObject(failed);
    expect(vm).toHaveBeenCalledExactlyOnceWith(nft.mint, []);
    expect(await rows()).toEqual([]);
  });

  it("rejects self-transfer and incorrect passwords without leaving a reusable review", async () => {
    const lab = await ready();
    await expect(lab.chooseRecipient(path(a), a.pin)).resolves.toMatchObject(failed);
    const prior = await review(lab, b);
    await expect(lab.chooseRecipient(path(c), password())).rejects.toThrow();
    await expect(lab.transfer(prior, a.pin, nftPassword)).resolves.toMatchObject(failed);
    for (const [pin, passphrase] of [[password(), nftPassword], [a.pin, password()]]) {
      const id = await review(lab, b);
      await expect(lab.transfer(id, pin, passphrase)).rejects.toThrow();
      await expect(lab.transfer(id, a.pin, nftPassword)).resolves.toMatchObject(failed);
    }
    expect(vm).toHaveBeenCalledExactlyOnceWith(nft.mint, []);
    expect(await rows()).toEqual([]);
  });

  it("rechecks the sender, recipient and selected files after review", async () => {
    const lab = await ready();
    for (const who of [a, b]) {
      const id = await review(lab, b);
      await writeFile(path(who), c.text);
      await expect(lab.transfer(id, a.pin, nftPassword)).rejects.toThrow("Card changed");
      await writeFile(path(who), who.text);
      await expect(lab.transfer(id, a.pin, nftPassword)).resolves.toMatchObject(failed);
    }
    const id = await review(lab, b);
    await writeFile(join(directory, "public/metadata.json"), nft.metadata + " ");
    await expect(lab.transfer(id, a.pin, nftPassword)).resolves.toMatchObject(failed);
    expect(vm).toHaveBeenCalledExactlyOnceWith(nft.mint, []);
    expect(await rows()).toEqual([]);
  });

  it("discards signed attempts on VM rejection, timeout or a file change during rehearsal", async () => {
    const lab = await ready();
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    vm.mockResolvedValueOnce("failed")
      .mockImplementationOnce(async () => { clock.mockReturnValue(now + 180_000); return "passed"; })
      .mockImplementationOnce(async () => {
        await writeFile(join(directory, "private/token.ipi"), nft.key + " ");
        return "passed";
      });
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = await review(lab, b);
      await expect(lab.transfer(id, a.pin, nftPassword)).resolves.toMatchObject(failed);
      expect(vm).toHaveBeenCalledTimes(attempt + 2);
      const [mint, signed] = vm.mock.calls.at(-1)!;
      expect(historyState(mint, signed)).toEqual({ owner: b.address, sequence: "1" });
      await expect(lab.transfer(id, a.pin, nftPassword)).resolves.toMatchObject(failed);
      expect(await rows()).toEqual([]);
    }
  });

  it("keeps the first concurrent transfer and recovers the new owner from the same profile", async () => {
    const loser = await ready(), winner = await ready();
    const loserId = await review(loser, c), winnerId = await review(winner, b);
    // Both sessions passed the initial history check. Commit B's transaction
    // while C's signed transaction is still being checked by the VM.
    vm.mockImplementationOnce(async () => {
      await expect(winner.transfer(winnerId, a.pin, nftPassword)).resolves.toEqual({
        kind: "transferred", owner: b.address, sequence: "1",
      });
      return "passed";
    });
    await expect(loser.transfer(loserId, a.pin, nftPassword)).resolves.toMatchObject(failed);
    expect(winner.canTransfer()).toBe(false);
    await expect(winner.transfer(winnerId, a.pin, nftPassword)).resolves.toMatchObject(failed);
    expect(await rows()).toHaveLength(1);
    await expect(loser.open(directory, nftPassword)).resolves.toMatchObject(failed);
    const reopened = await session(b);
    await expect(reopened.open(directory, nftPassword)).resolves.toMatchObject({
      kind: "token", token: { owner: b.address, owners: [a.address, b.address] },
    });
    const returnId = await review(reopened, a);
    await expect(reopened.transfer(returnId, b.pin, nftPassword)).resolves.toEqual({
      kind: "transferred", owner: a.address, sequence: "2",
    });
    const restored = await session(a);
    await expect(restored.open(directory, nftPassword)).resolves.toMatchObject({
      kind: "token", token: { owner: a.address, owners: [a.address, b.address, a.address] },
    });
    const history = await rows();
    expect(history).toHaveLength(2);
    expect(historyState(nft.mint, history.map(row => JSON.parse(row)))).toEqual({ owner: a.address, sequence: "2" });
    expect(await loadBundle(directory)).toEqual({ mint: nft.mint, key: nft.key, metadata: nft.metadata, image });
  });

  it("rechecks competing history before signing and refuses a checksummed but invalid card proof", async () => {
    const lab = await ready();
    const id = await review(lab, b);
    const signed = await signTransfer(nft.mint, [], nft.key, nftPassword, a.text, a.pin, c.address);
    const bad = { ...signed, signature: "00".repeat(64) };
    await appendHistory(profile, nft.mint, [], JSON.stringify(bad));
    await expect(lab.transfer(id, a.pin, nftPassword)).resolves.toMatchObject(failed);
    await expect(lab.open(directory, nftPassword)).rejects.toThrow("card signature");
    expect(lab.canTransfer()).toBe(false);
    expect(vm).toHaveBeenCalledExactlyOnceWith(nft.mint, []);
    expect(await rows()).toEqual([JSON.stringify(bad)]);
  });
});
