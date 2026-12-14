import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getAddress } from "ethers";
import { validateBitcoinMainnetAddress, validateIpiAddress } from "./addresses.js";
import type { Contact } from "./wallet-types.js";

export const contactLimit = 200;

export function validateId(raw: unknown): string {
  if (typeof raw !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(raw)) throw new Error("Invalid contact ID");
  return raw;
}

export function contact(input: unknown, create = false): Contact {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid contact");
  const raw = input as Record<string, unknown>;
  const id = create && raw.id === undefined ? randomUUID() : validateId(raw.id);
  if (typeof raw.name !== "string" || raw.name.length > 64 || /[\p{C}\p{Zl}\p{Zp}]/u.test(raw.name)) throw new Error("Use up to 64 visible characters for the name");
  const name = raw.name.trim().normalize("NFC");
  if (!name) throw new Error("Enter a contact name");
  if (name.length > 64) throw new Error("Use up to 64 visible characters for the name");
  const asset = raw.asset;
  if (asset !== "ipi" && asset !== "ethereum" && asset !== "bitcoin") throw new Error("Unknown contact network");
  if (typeof raw.address !== "string" || raw.address.length > 90) throw new Error("Invalid address");
  let address = raw.address.trim();
  if (asset === "ipi") address = validateIpiAddress(address);
  if (asset === "bitcoin") address = validateBitcoinMainnetAddress(address);
  if (asset === "ethereum") {
    try {
      if (!/^0x[0-9a-f]{40}$/i.test(address) || BigInt(address) <= 0xffffn) throw new Error();
      address = getAddress(address);
    } catch { throw new Error("Enter a valid Ethereum account address and verify its checksum"); }
  }
  return { id, name, asset, address };
}

export function checkDuplicates(rows: Contact[]): void {
  const names = new Set<string>();
  const addresses = new Set<string>();
  for (const row of rows) {
    const name = row.asset + ":" + row.name.toLowerCase();
    const address = row.asset + ":" + row.address;
    if (names.has(name) || addresses.has(address)) throw new Error("That name or address is already saved on this network");
    names.add(name);
    addresses.add(address);
  }
}

// All paths are derived from the main process account. No renderer-provided filenames.
export class AddressBook {
  readonly #folder: string;
  readonly #file: string;

  constructor(userData: string, owner: string) {
    this.#folder = join(userData, "contacts");
    const account = createHash("sha256").update(validateIpiAddress(owner)).digest("hex");
    this.#file = join(this.#folder, account + ".json");
  }

  list(): Contact[] {
    if (!existsSync(this.#file)) return [];
    try {
      if (statSync(this.#file).size > 196608) throw new Error();
      const saved = JSON.parse(readFileSync(this.#file, "utf8"));
      if (!Array.isArray(saved) || saved.length > contactLimit) throw new Error();
      const rows = saved.map(row => contact(row));
      if (new Set(rows.map(row => row.id)).size !== rows.length) throw new Error();
      checkDuplicates(rows);
      return rows;
    } catch {
      throw new Error("The address book could not be read. The existing file was left intact.");
    }
  }

  save(raw: unknown): Contact[] {
    const item = contact(raw, true);
    const rows = this.list();
    const index = rows.findIndex(row => row.id === item.id);
    if (index < 0 && (raw as Record<string, unknown>).id !== undefined) throw new Error("Contact no longer exists");
    if (index < 0) rows.push(item);
    else rows[index] = item;
    checkDuplicates(rows);
    if (rows.length > contactLimit) throw new Error("This address book already has 200 contacts");
    return this.#store(rows.sort((a, b) => a.name.localeCompare(b.name)));
  }

  remove(id: unknown): Contact[] {
    const key = validateId(id);
    const rows = this.list();
    if (!rows.some(row => row.id === key)) throw new Error("Contact no longer exists");
    return this.#store(rows.filter(row => row.id !== key));
  }

  #store(rows: Contact[]): Contact[] {
    const temporary = this.#file + "." + randomUUID();
    try {
      mkdirSync(this.#folder, { mode: 0o700, recursive: true });
      writeFileSync(temporary, JSON.stringify(rows), { flag: "wx", mode: 0o600 });
      renameSync(temporary, this.#file);
    } catch {
      if (existsSync(temporary)) unlinkSync(temporary);
      throw new Error("Could not save your address book on this computer");
    }
    return rows;
  }
}
