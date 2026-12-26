import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { record } from "./nft-inventory.js";
import { address, type SharedProfile, uint } from "./shared-network.js";

// Store public routing and reconciliation data only. An address here never proves membership.
export type Submission = { hash: string; timeout: string; vault: string | null; invitee?: string };
type Local = { vault: string | null; pending?: Submission };

export class SharedStore {
  readonly folder: string;
  constructor(userData: string, private readonly profile: SharedProfile) {
    this.folder = join(userData, "shared-wallets");
  }

  private path(card: string) {
    const { digital, physical, codeId, wasmSha256 } = this.profile;
    const id = createHash("sha256").update([digital.chainId, digital.collection, physical?.collection ?? "-", codeId, wasmSha256, address(card, 20)].join("/")).digest("hex");
    return join(this.folder, id + ".json");
  }

  read(card: string): Local {
    const path = this.path(card);
    if (!existsSync(path)) return { vault: null };
    try {
      const file = lstatSync(path);
      if (!file.isFile() || file.size > 2048) throw new Error();
      const raw = record(JSON.parse(readFileSync(path, "utf8")));
      const vault = raw.vault === null ? null : address(raw.vault, 32);
      if (!raw.pending) return { vault };
      const entry = record(raw.pending);
      if (typeof entry.hash !== "string" || !/^[0-9A-F]{64}$/.test(entry.hash) || entry.vault !== vault) throw new Error();
      return { vault, pending: { hash: entry.hash, timeout: uint(entry.timeout), vault,
        invitee: entry.invitee === undefined ? undefined : address(entry.invitee, 20) } };
    } catch {
      throw new Error("Cannot read the shared wallet link. Check local storage before signing.");
    }
  }

  write(card: string, value: Local) {
    const file = this.path(card);
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    const temp = join(this.folder, randomUUID() + ".tmp");
    writeFileSync(temp, JSON.stringify(value), { flag: "wx", mode: 0o600, flush: true });
    renameSync(temp, file);
  }

  acknowledge(card: string, tx: Submission) {
    if (this.read(card).pending?.hash !== tx.hash) throw new Error("Transaction changed");
    // Preserve a durable, public hash for later reconciliation on an archival node.
    writeFileSync(join(this.folder, tx.hash + ".json"), JSON.stringify(tx), { mode: 0o600, flag: "wx", flush: true });
    this.write(card, { vault: tx.vault });
  }

  link(card: string, vault: string | null) {
    const current = this.read(card);
    if (vault !== current.vault) {
      if (current.pending) throw new Error("Check the outstanding transaction before changing wallets");
      this.write(card, { vault });
    }
  }
}
