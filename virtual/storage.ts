import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { type FileHandle, link, mkdir, mkdtemp, open, rm, unlink } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";

type Bundle = { key: string; mint: string; metadata: string; image: Uint8Array };
const limits = { card: 2048, key: 4096, mint: 65536, metadata: 131072, image: 1048576 };
const readFlags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | constants.O_NOCTTY;
const directoryFlags = readFlags | constants.O_DIRECTORY;

// Linux has no Node openat binding. Pin each directory by its open descriptor,
// so renaming it or replacing the path cannot redirect subsequent file opens.
export const pinned = (dir: FileHandle) => "/proc/self/fd/" + dir.fd;

export async function inDirectory<T>(path: string, use: (base: string, dir: FileHandle) => Promise<T>): Promise<T> {
  if (!isAbsolute(path) || path.includes("\0")) throw new Error("Choose an absolute path.");
  const parts = path.split("/").filter(Boolean);
  if (parts.some(name => name === "." || name === "..")) throw new Error("Invalid directory path.");
  let dir = await open("/", directoryFlags);
  try {
    for (const name of parts) {
      const previous = dir;
      dir = await open(join(pinned(previous), name), directoryFlags);
      await previous.close();
    }
    return await use(pinned(dir), dir);
  } finally { await dir.close(); }
}

// Internal paths below a pinned parent contain exactly one child component.
async function child<T>(path: string, use: (base: string, dir: FileHandle) => Promise<T>, created = false): Promise<T> {
  const dir = await open(path, directoryFlags);
  try {
    if (created) await dir.chmod(0o700);
    return await use(pinned(dir), dir);
  } finally { await dir.close(); }
}

function encode(text: string, max: number) {
  if (typeof text !== "string" || !text.length || text.length > max || Buffer.byteLength(text) > max || /\p{Cs}/u.test(text)) {
    throw new Error("Invalid virtual file size or encoding.");
  }
  return Buffer.from(text);
}

async function writeNew(path: string, data: Uint8Array) {
  const file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(data);
    await file.sync();
    await verifyBytes(path, data);
  } catch (error) {
    await unlink(path);
    throw error;
  } finally { await file.close(); }
}

async function read(path: string, max: number) {
  const file = await open(path, readFlags);
  try {
    const before = await file.stat({ bigint: true });
    if (!before.isFile() || before.size < 1n || before.size > max) throw new Error("Invalid virtual file or size.");
    const size = Number(before.size);
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat({ bigint: true });
    if (offset !== size || before.size !== after.size || before.ctimeNs !== after.ctimeNs) {
      throw new Error("Virtual file changed while reading.");
    }
    return bytes.subarray(0, size);
  } finally { await file.close(); }
}

async function verifyBytes(path: string, data: Uint8Array) {
  if (!(await read(path, data.length)).equals(data)) throw new Error("Export failed readback.");
}

// Keep the final name absent until the complete file has passed readback.
// A concurrent winner owns the destination, even when our link fails.
export async function publishFile(path: string, data: Uint8Array, beforeLink?: () => Promise<void>) {
  await inDirectory(dirname(path), async (base, dir) => {
    const stage = join(base, ".stage-" + randomBytes(16).toString("hex"));
    const target = join(base, basename(path));
    await writeNew(stage, data);
    try {
      await beforeLink?.();
      await link(stage, target);
    } finally { await unlink(stage); }
    await dir.sync();
    await verifyBytes(target, data);
  });
}

export async function readText(path: string, max: number) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await read(path, max));
}

export async function saveCard(path: string, text: string): Promise<void> {
  if (!path.endsWith(".ipicard")) throw new Error("Choose a filename ending in .ipicard.");
  const bytes = encode(text, limits.card);
  await publishFile(path, bytes);
}

export async function loadCard(path: string): Promise<string> {
  if (!path.endsWith(".ipicard")) throw new Error("Choose an .ipicard file.");
  return inDirectory(dirname(path), base => readText(join(base, basename(path)), limits.card));
}

// Snapshot all bytes before I/O. Use only with a newly created private directory
// beneath a pinned parent. Restores stage the same layout before publication.
export function bundleWriter(data: Bundle) {
  if (!(data.image instanceof Uint8Array) || !data.image.length || data.image.length > limits.image) {
    throw new Error("Invalid artwork size.");
  }
  const image = Uint8Array.from(data.image);
  const key = encode(data.key, limits.key);
  const mint = encode(data.mint, limits.mint);
  const metadata = encode(data.metadata, limits.metadata);
  return (root: string) => child(root, async (dir, folder) => {
    const privateDir = join(dir, "private"), publicDir = join(dir, "public");
    await mkdir(privateDir, { mode: 0o700 });
    await child(privateDir, async (sub, handle) => {
      await writeNew(join(sub, "token.ipi"), key);
      await handle.sync();
    }, true);
    await mkdir(publicDir, { mode: 0o700 });
    await child(publicDir, async (sub, handle) => {
      await writeNew(join(sub, "mint.json"), mint);
      await writeNew(join(sub, "metadata.json"), metadata);
      await writeNew(join(sub, "artwork.png"), image);
      await handle.sync();
    }, true);
    await folder.sync();
  }, true);
}

export async function saveBundle(parent: string, data: Bundle): Promise<string> {
  const write = bundleWriter(data);
  return inDirectory(parent, async (base, dir) => {
    const root = await mkdtemp(join(base, "ipi-nft-"));
    try {
      await write(root);
      await dir.sync();
      return join(parent, basename(root));
    } catch (error) {
      await rm(root, { recursive: true, force: true });
      throw error;
    }
  });
}

export async function loadBundle(directory: string): Promise<Bundle> {
  return inDirectory(directory, async base => {
    const key = await child(join(base, "private"), sub => readText(join(sub, "token.ipi"), limits.key));
    return child(join(base, "public"), async sub => ({
      key,
      mint: await readText(join(sub, "mint.json"), limits.mint),
      metadata: await readText(join(sub, "metadata.json"), limits.metadata),
      image: Uint8Array.from(await read(join(sub, "artwork.png"), limits.image)),
    }));
  });
}
