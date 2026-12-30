import { createHash } from "node:crypto";
import { chmod, link, mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appendHistory, readHistory } from "./history.js";

const fail = vi.hoisted(() => ({ publish: false }));
vi.mock("node:fs/promises", async importOriginal => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    link: async (...args: Parameters<typeof fs.link>) => {
      if (fail.publish) throw new Error("Synthetic publication failure");
      await fs.link(...args);
    },
  };
});

const mint = '{"id":"synthetic mint"}';
const first = '{"to":"Łódź"}', second = '{"to":"Kraków"}';
const hash = (data: string) => createHash("sha256").update(data).digest("hex");
let profile: string, root: string, dir: string, file: string;
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), "ipi-history-"));
  root = join(profile, "virtual-history");
  dir = join(root, hash(mint));
  file = join(dir, "01.json");
});
afterEach(async () => {
  fail.publish = false;
  await rm(profile, { recursive: true, force: true });
});

it("stores only public rows in private files grouped by profile and exact mint bytes", async () => {
  expect(await readHistory(profile, mint)).toEqual([]);
  expect(await readdir(profile)).toEqual([]);
  await appendHistory(profile, mint, [], first);
  const copy = await readHistory(profile, mint);
  expect(copy).toEqual([first]);
  await appendHistory(profile, mint, copy, second);
  expect(copy).toEqual([first]);
  expect(await readHistory(profile, mint)).toEqual([first, second]);
  expect(await readHistory(profile, mint + "\n")).toEqual([]);
  expect(await readHistory(await mkdtemp(join(profile, "other-")), mint)).toEqual([]);
  expect(await readdir(root)).toEqual([hash(mint)]);
  expect((await readdir(dir)).sort()).toEqual(["01.json", "02.json"]);
  for (const folder of [root, dir]) expect((await stat(folder)).mode & 0o777).toBe(0o700);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
    checksum: hash(hash(mint) + "\n" + first), transfer: JSON.parse(first),
  });
});

it("allows only one concurrent writer and rejects stale histories of any length", async () => {
  const attempts = Array.from({ length: 8 }, (_, id) => JSON.stringify({ id }));
  const results = await Promise.allSettled(attempts.map(next => appendHistory(profile, mint, [], next)));
  expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
  const winner = attempts[results.findIndex(result => result.status === "fulfilled")];
  await expect(appendHistory(profile, mint, [], first)).rejects.toThrow("changed");
  await expect(appendHistory(profile, mint, [second], first)).rejects.toThrow("changed");
  expect(await readHistory(profile, mint)).toEqual([winner]);
  await appendHistory(profile, mint, [winner], second);
  expect(await readHistory(profile, mint)).toEqual([winner, second]);
});

it("cleans up failed publication and ignores incomplete or linked crash remnants", async () => {
  await appendHistory(profile, mint, [], first);
  fail.publish = true;
  await expect(appendHistory(profile, mint, [first], second)).rejects.toThrow("Synthetic publication failure");
  fail.publish = false;
  expect(await readdir(dir)).toEqual(["01.json"]);
  await writeFile(join(dir, ".stage-" + "0".repeat(32)), "truncated");
  await link(file, join(dir, ".stage-" + "f".repeat(32)));
  expect(await readHistory(profile, mint)).toEqual([first]);
  await appendHistory(profile, mint, [first], second);
  expect(await readHistory(profile, mint)).toEqual([first, second]);
});

it("bounds compact JSON objects by UTF-8 bytes and the history by sequence", async () => {
  const boundary = JSON.stringify({ v: "Ł".repeat(1020) });
  expect(Buffer.byteLength(boundary)).toBe(2048);
  for (const raw of ["", "false", "null", "[]", "{", first + " ", '{"a":1,"a":2}', boundary.replace("Ł", "Ła")]) {
    await expect(appendHistory(profile, mint, [], raw)).rejects.toThrow("Invalid local transfer history");
  }
  const reviewed: string[] = [];
  for (let i = 0; i < 64; i++) {
    const next = i === 0 ? boundary : JSON.stringify({ i });
    await appendHistory(profile, mint, reviewed, next);
    reviewed.push(next);
  }
  await expect(appendHistory(profile, mint, reviewed, first)).rejects.toThrow();
  expect(await readHistory(profile, mint)).toEqual(reviewed);
  await writeFile(join(dir, "65.json"), "{}", { mode: 0o600 });
  await expect(readHistory(profile, mint)).rejects.toThrow();
}, 15_000);

it("rejects corruption, gaps, reordering and replacement with other histories", async () => {
  await appendHistory(profile, mint, [], first);
  await appendHistory(profile, mint, [first], second);
  const other = mint + "\n";
  await appendHistory(profile, other, [], first);
  const raw = await readFile(file, "utf8");
  const replacements = [
    raw.replace("Łódź", "Gdańsk"), raw + " ", "{}", "", Buffer.alloc(2200), Uint8Array.of(0xff),
    await readFile(join(dir, "02.json")), await readFile(join(root, hash(other), "01.json")),
  ];
  for (const data of replacements) {
    await writeFile(file, data);
    await expect(readHistory(profile, mint)).rejects.toThrow();
    await expect(appendHistory(profile, mint, [first, second], first)).rejects.toThrow();
  }
  await rm(file);
  await expect(readHistory(profile, mint)).rejects.toThrow();
  await expect(appendHistory(profile, mint, [], first)).rejects.toThrow();
});

it("rejects unexpected names, symlinks at every level and weakened permissions", async () => {
  await appendHistory(profile, mint, [], first);
  const unexpected = join(dir, "notes");
  await writeFile(unexpected, first);
  await expect(readHistory(profile, mint)).rejects.toThrow();
  await rm(unexpected);
  const staged = join(dir, ".stage-" + "a".repeat(32));
  await symlink(file, staged);
  await expect(readHistory(profile, mint)).rejects.toThrow();
  await rm(staged);
  for (const path of [file, dir, root]) {
    await chmod(path, 0o755);
    await expect(readHistory(profile, mint)).rejects.toThrow();
    await chmod(path, path === file ? 0o600 : 0o700);
  }
  for (const path of [file, dir, root]) {
    await rename(path, path + ".real");
    await symlink(path + ".real", path);
    await expect(readHistory(profile, mint)).rejects.toThrow();
    await expect(appendHistory(profile, mint, [first], second)).rejects.toThrow();
    await rm(path);
    await rename(path + ".real", path);
  }
  const alias = join(profile, "alias");
  await symlink(profile, alias);
  await expect(readHistory(alias, mint)).rejects.toThrow();
  await expect(appendHistory(alias, mint, [first], second)).rejects.toThrow();
  expect(await readHistory(profile, mint)).toEqual([first]);
});
