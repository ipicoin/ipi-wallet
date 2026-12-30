import { decide } from "@ipi/rom";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, link, lstat, mkdir, open, opendir, unlink } from "node:fs/promises";
import { join } from "node:path";
import { inDirectory, pinned, readText } from "./storage.js";

const maxRecords = 64;
const maxBytes = 2048;
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const filename = (index: number) => String(index + 1).padStart(2, "0") + ".json";
const invalid = () => new Error("Invalid local transfer history.");
const conflict = () => new Error("Transfer history changed. Reopen the NFT before continuing.");

type Comparison = { status: "new" | "advance" | "current" | "older" | "conflict"; append: boolean; restore: boolean };

export function compareHistory(local: string[], incoming: string[]) {
  return decide<Comparison>("lab-histories", { status: "current", append: false, restore: false }, "compare", {
    local: local.map(sha256), incoming: incoming.map(sha256),
  });
}

function object(text: string) {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch { throw invalid(); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw invalid();
  return value as Record<string, unknown>;
}

// The caller authenticates each signed transfer. Checksums bind its exact bytes
// to this mint and its predecessors, detecting accidental damage and reordering.
function row(previous: string, text: string) {
  if (typeof text !== "string" || text.length > maxBytes || Buffer.byteLength(text) > maxBytes) throw invalid();
  const transfer = object(text);
  if (JSON.stringify(transfer) !== text) throw invalid();
  const checksum = sha256(previous + "\n" + text);
  return { checksum, bytes: JSON.stringify({ checksum, transfer }) };
}

async function subdirectory<T>(parent: FileHandle, name: string, create: boolean, use: (dir: FileHandle) => Promise<T>) {
  const path = join(pinned(parent), name);
  if (create) {
    try { await mkdir(path, { mode: 0o700 }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
    // A competing creator may have made this directory but not synced it yet.
    await parent.sync();
  }
  const dir = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW).catch(error => {
    if (!create && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!dir) return undefined;
  try {
    const info = await dir.stat();
    if (info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o700) throw invalid();
    return await use(dir);
  } finally { await dir.close(); }
}

async function withHistory<T>(profile: string, mintJson: string, create: boolean,
    use: (dir: FileHandle, mintHash: string) => Promise<T>) {
  if (!mintJson || typeof mintJson !== "string" || /\p{Cs}/u.test(mintJson)) throw invalid();
  const mintHash = sha256(mintJson);
  return inDirectory(profile, (_, dir) => subdirectory(dir, "virtual-history", create, root =>
    subdirectory(root, mintHash, create, folder => use(folder, mintHash))));
}

async function snapshot(dir: FileHandle, mintHash: string) {
  const names: string[] = [];
  for await (const entry of await opendir(pinned(dir))) {
    if (!entry.isFile()) throw invalid();
    // A process may have died before or after linking its staged record.
    if (/^\.stage-[a-f0-9]{32}$/.test(entry.name)) continue;
    if (!/^\d{2}\.json$/.test(entry.name) || names.length >= maxRecords) throw invalid();
    names.push(entry.name);
  }
  const records: string[] = [];
  let previous = mintHash;
  for (const name of names.sort()) {
    if (name !== filename(records.length)) throw invalid();
    const path = join(pinned(dir), name);
    const info = await lstat(path);
    if (!info.isFile() || info.uid !== process.getuid?.() || (info.mode & 0o777) !== 0o600) throw invalid();
    const bytes = await readText(path, maxBytes + 128);
    const text = JSON.stringify(object(bytes).transfer);
    const decoded = row(previous, text);
    if (decoded.bytes !== bytes) throw invalid();
    records.push(text);
    previous = decoded.checksum;
  }
  return { records, previous };
}

export async function readHistory(profile: string, mintJson: string): Promise<string[]> {
  const data = await withHistory(profile, mintJson, false, snapshot);
  return data?.records ?? [];
}

export async function appendHistory(profile: string, mintJson: string, expected: string[], next: string): Promise<void> {
  if (!Array.isArray(expected) || expected.length >= maxRecords) throw invalid();
  const reviewed = Array.from(expected);
  await withHistory(profile, mintJson, true, async (dir, hash) => {
    const { records, previous } = await snapshot(dir, hash);
    if (!compareHistory(records, reviewed).append) throw conflict();
    const { bytes } = row(previous, next);
    const base = pinned(dir);
    const staged = join(base, ".stage-" + randomBytes(16).toString("hex"));
    const file = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try {
        await file.chmod(0o600);
        await file.writeFile(bytes);
        await file.sync();
      } finally { await file.close(); }
      // link() publishes the complete record only if this sequence is free.
      // Never replace an entry or roll it back if the directory sync fails.
      try { await link(staged, join(base, filename(reviewed.length))); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw conflict();
        throw error;
      }
      await dir.sync();
    } finally { await unlink(staged); }
  });
}
