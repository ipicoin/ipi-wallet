import { constants } from "node:fs";
import { mkdtemp, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadBundle, loadCard, publishFile, saveBundle, saveCard } from "./storage.js";

// Inject a late failure after the private token and mint have been written.
const fail = vi.hoisted(() => ({ metadata: false, corrupt: "" }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    link: async (from: string, to: string) => {
      await fs.link(from, to);
      if (fail.corrupt === "published") await fs.writeFile(to, "bad!");
    },
    open: async (...args: Parameters<typeof fs.open>) => {
      if (fail.metadata && String(args[0]).endsWith("/metadata.json")) throw new Error("Synthetic storage failure");
      if (fail.corrupt && typeof args[1] === "number" && !(args[1] & constants.O_WRONLY) && String(args[0]).endsWith(fail.corrupt)) await fs.writeFile(args[0], "bad!");
      return fs.open(...args);
    },
  };
});

const sample = { key: "synthetic key", mint: "{}", metadata: '{"name":"Łódź"}', image: Uint8Array.of(0, 255, 254) };
let dir: string;
beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), "ipi-virtual-storage-")); });
afterEach(async () => {
  fail.metadata = false;
  fail.corrupt = "";
  await rm(dir, { recursive: true, force: true });
});

it("saves a private card exclusively, even for concurrent exports", async () => {
  const file = join(dir, "moja karta.ipicard");
  const attempts = await Promise.allSettled(["card A", "card B"].map(data => saveCard(file, data)));
  expect(attempts.filter(r => r.status === "fulfilled")).toHaveLength(1);
  const original = await loadCard(file);
  expect(["card A", "card B"]).toContain(original);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  await expect(saveCard(file, "replacement")).rejects.toMatchObject({ code: "EEXIST" });
  expect(await loadCard(file)).toBe(original);
  await expect(saveCard(join(dir, "bad.txt"), "card")).rejects.toThrow(".ipicard");
  await expect(saveCard("relative.ipicard", "card")).rejects.toThrow("absolute");
});

it("counts encoded bytes and refuses malformed UTF-8 or nonregular files", async () => {
  const file = join(dir, "size.ipicard");
  await expect(saveCard(file, "Ł".repeat(1025))).rejects.toThrow();
  await expect(saveCard(file, "\ud800")).rejects.toThrow();
  const boundary = "Ł".repeat(1024);
  await saveCard(file, boundary);
  expect(await loadCard(file)).toBe(boundary);
  for (const data of [Buffer.alloc(0), Buffer.alloc(2049), Uint8Array.of(0xc3, 0x28)]) {
    await writeFile(file, data);
    await expect(loadCard(file)).rejects.toThrow();
  }
  const asDirectory = file + ".ipicard";
  await rename(await mkdtemp(join(dir, "dir-")), asDirectory);
  await expect(loadCard(asDirectory)).rejects.toThrow();
});

it("creates independent bundles and keeps the private key outside the public directory", async () => {
  const root = await saveBundle(dir, sample);
  expect(dirname(root)).toBe(dir);
  expect(await saveBundle(dir, sample)).not.toBe(root);
  expect(await loadBundle(root)).toEqual(sample);
  expect((await readdir(root)).sort()).toEqual(["private", "public"]);
  expect(await readdir(join(root, "private"))).toEqual(["token.ipi"]);
  expect((await readdir(join(root, "public"))).sort()).toEqual(["artwork.png", "metadata.json", "mint.json"]);
  for (const path of [root, join(root, "private"), join(root, "public")]) {
    expect((await stat(path)).mode & 0o777).toBe(0o700);
  }
  for (const path of ["private/token.ipi", "public/artwork.png", "public/metadata.json", "public/mint.json"]) {
    expect((await stat(join(root, path))).mode & 0o777).toBe(0o600);
  }
});

it("refuses symlinks in cards, selected directories, subdirectories and bundle files", async () => {
  const card = join(dir, "card.ipicard");
  const alias = join(dir, "other.ipicard");
  await saveCard(card, "card");
  await symlink(card, alias);
  await expect(loadCard(alias)).rejects.toThrow();
  await expect(saveCard(alias, "new")).rejects.toThrow();
  expect(await loadCard(card)).toBe("card");
  const viaLink = join(dir, "alias");
  await symlink(dir, viaLink);
  await expect(saveBundle(viaLink, sample)).rejects.toThrow();
  await expect(loadCard(join(viaLink, "card.ipicard"))).rejects.toThrow();
  for (const part of ["", "private", "public", "private/token.ipi", "public/artwork.png"]) {
    const root = await saveBundle(dir, sample);
    const path = join(root, part);
    await rename(path, path + "-original");
    await symlink(path + "-original", path);
    await expect(loadBundle(root)).rejects.toThrow();
  }
});

it("bounds all four bundle members on export and import", async () => {
  for (const [field, path, max] of [
    ["key", "private/token.ipi", 4096], ["mint", "public/mint.json", 65536],
    ["metadata", "public/metadata.json", 131072], ["image", "public/artwork.png", 1048576],
  ] as const) {
    const oversized = field === "image" ? new Uint8Array(max + 1) : "x".repeat(max + 1);
    await expect(saveBundle(dir, { ...sample, [field]: oversized })).rejects.toThrow();
    const root = await saveBundle(dir, sample);
    await writeFile(join(root, path), oversized);
    await expect(loadBundle(root)).rejects.toThrow();
  }
});

it("removes a partial bundle without touching an earlier one", async () => {
  const earlier = await saveBundle(dir, sample);
  const before = await readdir(dir);
  fail.metadata = true;
  await expect(saveBundle(dir, sample)).rejects.toThrow("Synthetic storage failure");
  fail.metadata = false;
  expect(await readdir(dir)).toEqual(before);
  expect(await loadBundle(earlier)).toEqual(sample);
});

it("never publishes an interrupted export and removes its staging file", async () => {
  const file = join(dir, "pending.ipibackup");
  await expect(publishFile(file, Buffer.from("data"), async () => {
    const names = await readdir(dir);
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^\.stage-/);
    throw new Error("History changed");
  })).rejects.toThrow("History changed");
  expect(await readdir(dir)).toEqual([]);
});

it("checks bundle members and the published card even on same-size corruption", async () => {
  fail.corrupt = "/token.ipi";
  await expect(saveBundle(dir, { ...sample, key: "good" })).rejects.toThrow("readback");
  expect(await readdir(dir)).toEqual([]);
  fail.corrupt = "published";
  await expect(saveCard(join(dir, "card.ipicard"), "good")).rejects.toThrow("readback");
  // Never delete a published name on a late failure. It may have been replaced.
  expect(await readdir(dir)).toEqual(["card.ipicard"]);
});
