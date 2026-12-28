import { Rom } from "@ipi/rom";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { record } from "./nft-inventory.js";
import { address, type SharedProfile, uint } from "./shared-network.js";

// Public routing and reconciliation only. Membership always comes from the vault.
export type Submission = { hash: string; timeout: string; vault: string | null; invitee?: string };
type Local = { vault: string | null; pending?: Submission };
type Link = { vault: string | null; hash: string | null; timeout: string | null; invitee: string | null; resolved: string | null };

function encode({ vault, pending }: Local, resolved: string | null = null): Link {
  if (pending && pending.vault !== vault) throw new Error("Transaction vault changed");
  return { vault, hash: pending?.hash ?? null, timeout: pending?.timeout ?? null, invitee: pending?.invitee ?? null, resolved };
}

function decode(row: Record<keyof Link, unknown>): Local {
  const vault = row.vault === null ? null : address(row.vault, 32);
  if (row.hash === null && row.timeout === null && row.invitee === null) return { vault };
  if (typeof row.hash !== "string" || !/^[0-9A-F]{64}$/.test(row.hash)) throw new Error("Invalid transaction");
  return { vault, pending: { hash: row.hash, timeout: uint(row.timeout), vault,
    invitee: row.invitee === null ? undefined : address(row.invitee, 20) } };
}

export class SharedStore {
  readonly folder: string;
  private readonly links: Rom<Link>;
  constructor(userData: string, private readonly profile: SharedProfile) {
    this.folder = join(userData, "shared-wallets");
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    this.links = new Rom(join(this.folder, "links.sqlite"), "vault-links");
  }

  private load(card: string) {
    const { digital, physical, codeId, wasmSha256 } = this.profile;
    const id = createHash("sha256").update([digital.chainId, digital.collection, physical?.collection ?? "-", codeId, wasmSha256, address(card, 20)].join("/")).digest("hex");
    const saved = this.links.read(id);
    if (saved) return { id, revision: saved.revision, local: decode(saved.value) };
    // Import once, only after validating the old per-profile JSON. Retain the original for backup.
    const path = join(this.folder, id + ".json");
    const file = lstatSync(path, { throwIfNoEntry: false });
    if (!file) return { id, revision: 0, local: { vault: null } as Local };
    if (!file.isFile() || file.size > 2048) throw new Error("Invalid wallet link file");
    const raw = record(JSON.parse(readFileSync(path, "utf8")));
    const pending = raw.pending === undefined ? null : record(raw.pending);
    if (pending && (pending.vault !== raw.vault || !pending.hash || pending.invitee === null)) throw new Error("Invalid submission");
    const local = decode({ vault: raw.vault, hash: pending?.hash ?? null,
      timeout: pending?.timeout ?? null, invitee: pending?.invitee ?? null, resolved: null });
    const imported = this.links.create(id, encode(local), "legacy");
    return { id, revision: imported.revision, local };
  }

  read(card: string): Local {
    try { return this.load(card).local; }
    catch { throw new Error("Cannot read the shared wallet link. Check local storage before signing."); }
  }

  write(card: string, value: Local, resolved: string | null = null) {
    const { id, revision } = this.load(card);
    const next = encode(value, resolved);
    decode(next);
    if (revision) this.links.replace(id, revision, next);
    else this.links.create(id, next);
  }

  acknowledge(card: string, tx: Submission) {
    if (this.read(card).pending?.hash !== tx.hash) throw new Error("Transaction changed");
    // Preserve the public receipt file for archival reconciliation, including a retry after a crash.
    const path = join(this.folder, tx.hash + ".json");
    const bytes = JSON.stringify(tx);
    try { writeFileSync(path, bytes, { mode: 0o600, flag: "wx", flush: true }); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !lstatSync(path).isFile() || readFileSync(path, "utf8") !== bytes) throw error;
    }
    this.write(card, { vault: tx.vault }, tx.hash);
  }

  link(card: string, vault: string | null) {
    const current = this.read(card);
    if (vault !== current.vault) {
      if (current.pending) throw new Error("Check the outstanding transaction before changing wallets");
      this.write(card, { vault });
    }
  }
}
