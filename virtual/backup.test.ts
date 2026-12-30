import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { exportBackup, previewBackup, restoreBackup } from "./backup.js";
import { generateCard, inspectCard } from "./card.js";
import { appendHistory, readHistory } from "./history.js";
import { prepareNft } from "./nft.js";
import { rehearse } from "./rehearsal.js";
import { loadBundle, saveBundle } from "./storage.js";
import { signTransfer } from "./transfer.js";

// Keep real encrypted cards, token, signed transfers and history files.
vi.mock("./rehearsal.js", () => ({ rehearse: vi.fn() }));
const vm = vi.mocked(rehearse);
const failure = vi.hoisted(() => ({ second: false }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    link: async (...args: Parameters<typeof fs.link>) => {
      if (failure.second && String(args[1]).endsWith("/02.json")) throw new Error("Interrupted");
      await fs.link(...args);
    },
  };
});

const password = () => randomBytes(22).toString("base64url");
const pass = password();
const image = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"));
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function card(name: string) {
  const pin = password();
  const text = await generateCard(name, pin);
  return { pin, text, address: inspectCard(text).address };
}
type Card = Awaited<ReturnType<typeof card>>;
let a: Card, b: Card, c: Card;
let nft: Awaited<ReturnType<typeof prepareNft>>;
let ab: string, bc: string, ac: string;
let root: string, source: string, target: string, folder: string, copy: string, out: string, sync: string, backup: string;
const local = () => readHistory(target, nft.mint);

beforeAll(async () => {
  a = await card("A");
  b = await card("B");
  c = await card("C");
  nft = await prepareNft(a.address, "backup:01", "Łódź", image, pass);
  const first = await signTransfer(nft.mint, [], nft.key, pass, a.text, a.pin, b.address);
  ab = JSON.stringify(first);
  bc = JSON.stringify(await signTransfer(nft.mint, [first], nft.key, pass, b.text, b.pin, c.address));
  ac = JSON.stringify(await signTransfer(nft.mint, [], nft.key, pass, a.text, a.pin, c.address));
}, 30_000);

beforeEach(async () => {
  vm.mockReset().mockResolvedValue("passed");
  root = await mkdtemp(join(tmpdir(), "ipi-backup-"));
  source = await mkdtemp(join(root, "first-"));
  target = await mkdtemp(join(root, "second-"));
  out = await mkdtemp(join(root, "out-"));
  folder = await saveBundle(source, { ...nft, image });
  copy = await saveBundle(target, { ...nft, image });
  sync = join(root, "history.ipisync");
  backup = join(root, "complete.ipibackup");
});
afterEach(async () => {
  failure.second = false;
  await rm(root, { recursive: true, force: true });
});

describe("portable virtual NFT history", { timeout: 30_000 }, () => {
  it("restores a newly issued NFT without inventing a transfer or accepting a modified full backup", async () => {
    await exportBackup(source, a.address, folder, pass, backup);
    const review = await previewBackup(target, a.address, backup, pass);
    expect(review).toMatchObject({ initialOwner: a.address, owner: a.address, count: 0, localCount: 0, status: "current" });
    const restored = await restoreBackup(target, a.address, backup, pass, review, out);
    expect(await loadBundle(restored)).toEqual(await loadBundle(folder));
    expect(await local()).toEqual([]);
    const changed = JSON.parse(await readFile(backup, "utf8"));
    changed.bundle.metadata = nft.metadata.replace("Łódź", "Kraków");
    const seal = [nft.mint, nft.key, changed.bundle.metadata, image].map(hash).join("");
    changed.checksum = hash(JSON.stringify([changed.format, seal, []]));
    await writeFile(backup, JSON.stringify(changed) + "\n");
    await expect(previewBackup(target, a.address, backup, pass)).rejects.toThrow();
    expect(await readdir(out)).toHaveLength(1);
  });

  it("lets a previous sender sync public history with a second profile and repeat a current sync", async () => {
    await appendHistory(source, nft.mint, [], ab);
    await exportBackup(source, a.address, folder, pass, sync);
    const text = await readFile(sync, "utf8");
    const file = JSON.parse(text);
    expect(Object.keys(file)).toEqual(["format", "mintSha256", "transfers", "checksum"]);
    expect(file.transfers).toEqual([JSON.parse(ab)]);
    expect(file.mintSha256).toBe(hash(nft.mint));
    expect((await stat(sync)).mode & 0o777).toBe(0o600);
    await expect(exportBackup(source, a.address, folder, pass, sync)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(sync, "utf8")).toEqual(text);
    await expect(previewBackup(target, c.address, sync, pass, copy)).rejects.toThrow();
    const review = await previewBackup(target, b.address, sync, pass, copy);
    expect(review).toMatchObject({
      tokenId: "backup:01", name: "Łódź", initialOwner: a.address, owner: b.address,
      count: 1, localCount: 0, status: "new",
    });
    expect(await local()).toEqual([]);
    expect(await restoreBackup(target, b.address, sync, pass, review, copy)).toBe(copy);
    await expect(restoreBackup(target, b.address, sync, pass, review, copy)).rejects.toThrow("changed");
    const current = await previewBackup(target, b.address, sync, pass, copy);
    expect(current.status).toBe("current");
    expect(await restoreBackup(target, b.address, sync, pass, current, copy)).toBe(copy);
    expect(await local()).toEqual([ab]);
    expect(await loadBundle(copy)).toEqual(await loadBundle(folder));
    expect(vm).toHaveBeenCalledWith(nft.mint, [JSON.parse(ab)]);
  });

  it("requires the current account and restores exact encrypted bytes without cards or passwords", async () => {
    await appendHistory(source, nft.mint, [], ab);
    await expect(exportBackup(source, a.address, folder, pass, backup)).rejects.toThrow();
    await exportBackup(source, b.address, folder, pass, backup);
    const text = await readFile(backup, "utf8");
    for (const secret of [pass, a.pin, b.pin, root, JSON.parse(a.text).ciphertext, JSON.parse(b.text).ciphertext]) {
      expect(typeof secret).toBe("string");
      expect(text).not.toContain(secret);
    }
    expect(JSON.parse(text).bundle.key).toBe(nft.key);
    expect((await stat(backup)).mode & 0o777).toBe(0o600);
    await expect(previewBackup(target, a.address, backup, pass)).rejects.toThrow();
    await expect(previewBackup(target, b.address, backup, password())).rejects.toThrow();
    const review = await previewBackup(target, b.address, backup, pass);
    await expect(restoreBackup(target, b.address, backup, password(), review, out)).rejects.toThrow();
    const alias = join(root, "alias");
    await symlink(out, alias);
    await expect(restoreBackup(target, b.address, backup, pass, review, alias)).rejects.toThrow();
    expect(await local()).toEqual([]);
    const restored = await restoreBackup(target, b.address, backup, pass, review, out);
    expect(await local()).toEqual([ab]);
    expect(await loadBundle(restored)).toEqual(await loadBundle(folder));
    expect((await stat(restored)).mode & 0o777).toBe(0o700);
    expect((await readdir(restored)).sort()).toEqual(["private", "public"]);
    expect(await readdir(join(restored, "private"))).toEqual(["token.ipi"]);
    const current = await previewBackup(target, b.address, backup, pass);
    expect(current.status).toBe("current");
    const another = await restoreBackup(target, b.address, backup, pass, current, out);
    expect(another).not.toBe(restored);
    expect(await loadBundle(another)).toEqual(await loadBundle(restored));
  });

  it("resumes a failed full restore from its exact durable prefix", async () => {
    await appendHistory(source, nft.mint, [], ab);
    await appendHistory(source, nft.mint, [ab], bc);
    await exportBackup(source, c.address, folder, pass, backup);
    const review = await previewBackup(target, c.address, backup, pass);
    failure.second = true;
    await expect(restoreBackup(target, c.address, backup, pass, review, out)).rejects.toThrow("Interrupted");
    failure.second = false;
    expect(await local()).toEqual([ab]);
    expect(await readdir(out)).toEqual([]);
    const resume = await previewBackup(target, c.address, backup, pass);
    expect(resume).toMatchObject({ status: "advance", localCount: 1, count: 2, owner: c.address });
    const restored = await restoreBackup(target, c.address, backup, pass, resume, out);
    expect(await local()).toEqual([ab, bc]);
    expect(await loadBundle(restored)).toEqual(await loadBundle(folder));
  });

  it.each(["older", "conflict"])("never replaces a local chain when the preview reports %s", async status => {
    await appendHistory(source, nft.mint, [], ab);
    await exportBackup(source, a.address, folder, pass, sync);
    const branch = status === "older" ? [ab, bc] : [ac];
    for (const [i, row] of branch.entries()) await appendHistory(target, nft.mint, branch.slice(0, i), row);
    // C owns the local branch and does not appear in the older/divergent file.
    const review = await previewBackup(target, c.address, sync, pass, copy);
    expect(review.status).toBe(status);
    await expect(restoreBackup(target, c.address, sync, pass, review, copy)).rejects.toThrow("replace");
    expect(await local()).toEqual(branch);
  });

  it("rechecks the VM, history, file, selected profile and package before an import", async () => {
    await appendHistory(source, nft.mint, [], ab);
    vm.mockResolvedValueOnce("disabled");
    await expect(exportBackup(source, a.address, folder, pass, sync)).rejects.toThrow();
    await exportBackup(source, a.address, folder, pass, sync);
    const review = await previewBackup(target, a.address, sync, pass, copy);
    vm.mockResolvedValueOnce("failed");
    await expect(restoreBackup(target, a.address, sync, pass, review, copy)).rejects.toThrow();
    await expect(restoreBackup(out, a.address, sync, pass, review, copy)).rejects.toThrow("changed");
    await expect(restoreBackup(target, a.address, sync, pass, review, folder)).rejects.toThrow("changed");
    await writeFile(join(copy, "private", "token.ipi"), nft.key + " ");
    await expect(restoreBackup(target, a.address, sync, pass, review, copy)).rejects.toThrow();
    await writeFile(join(copy, "private", "token.ipi"), nft.key);
    await appendHistory(source, nft.mint, [ab], bc);
    const later = join(root, "later.ipisync");
    await exportBackup(source, a.address, folder, pass, later);
    await writeFile(sync, await readFile(later));
    await expect(restoreBackup(target, a.address, sync, pass, review, copy)).rejects.toThrow("changed");
    vm.mockImplementationOnce(async () => {
      await appendHistory(target, nft.mint, [], ac);
      return "passed";
    });
    await expect(previewBackup(target, a.address, sync, pass, copy)).rejects.toThrow("changed");
    expect(await local()).toEqual([ac]);
  });

  it("rejects malformed, oversized, symlinked and rechecksummed but wrongly signed records", async () => {
    await appendHistory(source, nft.mint, [], ab);
    await exportBackup(source, a.address, folder, pass, sync);
    const alias = join(root, "alias.ipisync");
    await symlink(sync, alias);
    await expect(previewBackup(target, a.address, alias, pass, copy)).rejects.toThrow();
    const raw = await readFile(sync, "utf8");
    const changed = JSON.parse(raw);
    changed.transfers[0].signature = "0".repeat(128);
    const seal = [nft.mint, nft.key, nft.metadata, image].map(hash).join("");
    changed.checksum = hash(JSON.stringify([changed.format, seal, changed.transfers]));
    vm.mockClear();
    for (const data of [
      raw + "\n", Buffer.alloc(200 * 1024), Uint8Array.of(0xff), "{}", JSON.stringify({ ...JSON.parse(raw), key: nft.key }) + "\n",
      JSON.stringify(changed) + "\n",
    ]) {
      await writeFile(sync, data);
      await expect(previewBackup(target, a.address, sync, pass, copy)).rejects.toThrow();
    }
    expect(vm).not.toHaveBeenCalled();
    expect(await local()).toEqual([]);
  });
});
