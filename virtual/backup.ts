import { decide } from "@ipi/rom";
import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, mkdtemp, rename, rm, rmdir, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { appendHistory, compareHistory, readHistory } from "./history.js";
import { verifyNft } from "./nft.js";
import { rehearse } from "./rehearsal.js";
import { bundleWriter, inDirectory, loadBundle, readText, writeNew } from "./storage.js";
import { historyState, type Transfer } from "./transfer.js";

type Bundle = Awaited<ReturnType<typeof loadBundle>>;
export type BackupPreview = {
  name: string; tokenId: string; initialOwner: string; owner: string; count: number; localCount: number;
  status: "new" | "advance" | "current" | "older" | "conflict";
  fingerprint: string;
};

const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const seal = ({ mint, key, metadata, image }: Bundle) => [mint, key, metadata, image].map(hash).join("");
const invalid = () => new Error("Invalid virtual NFT backup or mismatched package.");
const stale = () => new Error("Backup or local history changed. Review it again.");
const limit = (full: boolean) => full ? 2 * 1024 * 1024 : 160 * 1024;
const same = (left: string[], right: string[]) => compareHistory(left, right).status === "current";

function isFull(file: string) {
  if (file.endsWith(".ipibackup")) return true;
  if (file.endsWith(".ipisync")) return false;
  throw invalid();
}

// The checksum binds even a history-only file to the exact original bytes.
// Authenticity comes from verifyNft and both signatures on each transfer.
function encode(full: boolean, data: Bundle, transfers: Transfer[]) {
  const { mint, key, metadata, image } = data;
  const format = full ? "ipi-virtual-backup-v1" : "ipi-virtual-sync-v1";
  const bundle = full ? { mint, key, metadata, image: Buffer.from(image).toString("base64") } : undefined;
  const checksum = hash(JSON.stringify([format, seal(data), transfers]));
  const text = JSON.stringify({ format, mintSha256: hash(mint), transfers, bundle, checksum }) + "\n";
  if (Buffer.byteLength(text) > limit(full)) throw invalid();
  return text;
}

function decode(text: string, local?: Bundle) {
  try {
    const { transfers, bundle } = JSON.parse(text);
    if (!Array.isArray(transfers) || transfers.length > 64) throw invalid();
    const rows = transfers.map(entry => JSON.stringify(entry));
    if (rows.some(row => Buffer.byteLength(row) > 2048)) throw invalid();
    if (!local && ["mint", "key", "metadata", "image"].some(key => typeof bundle[key] !== "string")) throw invalid();
    const data: Bundle = local ?? {
      mint: bundle.mint, key: bundle.key, metadata: bundle.metadata, image: Buffer.from(bundle.image, "base64"),
    };
    // Re-encode to reject extra fields, duplicate keys, noncanonical base64 and
    // any attempt to put private data into the history-only format.
    if (encode(!local, data, transfers) !== text) throw invalid();
    return { data, rows };
  } catch { throw invalid(); }
}

const readFile = (file: string) => inDirectory(dirname(file), base =>
  readText(join(base, basename(file)), limit(isFull(file))));

async function validate(
  profile: string, account: string, file: string, password: string, directory: string | undefined, exporting: boolean,
) {
  const full = isFull(file);
  if ((exporting || !full) && !directory) throw invalid();
  const original = exporting || !full ? await loadBundle(directory!) : undefined;
  const text = exporting ? undefined : await readFile(file);
  const incoming = text === undefined ? undefined : decode(text, original);
  const data = incoming?.data ?? original!;
  const { key, mint, metadata, image } = data;
  const local = await readHistory(profile, mint);
  const rows = incoming?.rows ?? local;
  const { status, restore } = compareHistory(local, rows);
  const { name, tokenId, owner: initialOwner } = await verifyNft(key, mint, metadata, image, password);
  const transfers: Transfer[] = rows.map(row => JSON.parse(row));
  const { owner } = historyState(mint, transfers);
  // An accepted extension already replayed the whole local prefix. For older
  // or divergent files, let the local owner see why sync is blocked even if
  // their address is absent from the incoming history.
  const branch: Transfer[] | undefined = status === "older" || status === "conflict"
    ? local.map(row => JSON.parse(row)) : undefined;
  const localOwner = branch && historyState(mint, branch).owner;
  const { issue } = decide("lab-ownership", { owner: 0, sequence: 0, transferable: false, issue: null }, "backup", {
    full, signed_in: !!account, owner: account === owner, original: account === initialOwner,
    local: account === localOwner, received: transfers.some(t => t.transfer_nft.recipient === account),
  });
  if (issue) throw new Error(issue);
  if (await rehearse(mint, transfers) !== "passed" || (branch && await rehearse(mint, branch) !== "passed")) throw invalid();
  const bytes = text ?? encode(full, data, transfers);
  const fingerprint = hash(JSON.stringify([profile, account, file, full ? null : directory, hash(bytes), local]));
  const review: BackupPreview = {
    name, tokenId, initialOwner, owner, count: rows.length, localCount: local.length, status, fingerprint,
  };
  // The KDF and VM can take seconds. Do not silently use a stale snapshot.
  if (original && seal(await loadBundle(directory!)) !== seal(original)) throw stale();
  if (text !== undefined && await readFile(file) !== text) throw stale();
  if (!same(local, await readHistory(profile, mint))) throw stale();
  return { review, bytes, data, local, rows, restore };
}

export async function exportBackup(
  profile: string, account: string, directory: string, password: string, file: string,
): Promise<BackupPreview> {
  const { review, bytes, data, local } = await validate(profile, account, file, password, directory, true);
  await inDirectory(dirname(file), async (base, dir) => {
    const suffix = isFull(file) ? ".ipibackup" : ".ipisync";
    const stage = join(base, ".stage-" + randomBytes(16).toString("hex") + suffix);
    await writeNew(stage, Buffer.from(bytes));
    try {
      if (!same(local, await readHistory(profile, data.mint))) throw stale();
      await link(stage, join(base, basename(file)));
      await dir.sync();
    } finally { await unlink(stage); }
  });
  return review;
}

export async function previewBackup(
  profile: string, account: string, file: string, password: string, directory?: string,
): Promise<BackupPreview> {
  return (await validate(profile, account, file, password, directory, false)).review;
}

async function install(parent: string, data: Bundle, commit: () => Promise<void>) {
  const write = bundleWriter(data);
  return inDirectory(parent, async (base, dir) => {
    const stage = await mkdtemp(join(base, ".ipi-nft-"));
    const name = basename(stage).slice(1);
    const destination = join(base, name);
    try {
      await write(stage);
      // POSIX rename can replace an empty directory. First exclusively reserve
      // our own empty destination so existing packages are never overwritten.
      await mkdir(destination, { mode: 0o700 });
      try {
        await commit();
        await rename(stage, destination);
      } catch (error) { await rmdir(destination); throw error; }
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      throw error;
    }
    await dir.sync();
    return join(parent, name);
  });
}

// The main process keeps the preview. Neither a renderer-provided destination
// nor a supplied preview can authorize skipping any of the validation above.
export async function restoreBackup(
  profile: string, account: string, file: string, password: string, review: BackupPreview, directory: string,
): Promise<string> {
  const expected = JSON.stringify(review);
  const checked = await validate(profile, account, file, password, directory, false);
  const { data, rows, local, review: fresh } = checked;
  if (!checked.restore) throw new Error("Cannot replace local transfer history.");
  if (expected !== JSON.stringify(fresh)) throw stale();
  async function commit() {
    if (await readFile(file) !== checked.bytes) throw stale();
    // Each durable prefix is independently valid. A retry after interruption
    // previews the new prefix and appends only the remaining signed transfers.
    for (const next of rows.slice(local.length)) {
      await appendHistory(profile, data.mint, local, next);
      local.push(next);
    }
    if (!same(rows, await readHistory(profile, data.mint))) throw stale();
  }
  if (isFull(file)) return install(directory, data, commit);
  await commit();
  return directory;
}
