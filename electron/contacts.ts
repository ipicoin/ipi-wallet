import { decide, Rom } from "@ipi/rom";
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
  const aliases = new Map<string, number>();
  const alias = (key: string) => {
    if (!aliases.has(key)) aliases.set(key, aliases.size);
    return aliases.get(key)!;
  };
  const { valid } = decide("contact-books", { valid: false }, "distinct", {
    names: rows.map(row => alias(row.asset + ":" + row.name.toLowerCase())),
    addresses: rows.map(row => alias(row.asset + ":" + row.address)),
  });
  if (!valid) throw new Error("That name or address is already saved on this network");
}

const books = new Rom<{ slots: Record<string, number>; choices: number[] }>(":memory:", "contact-slots");

export function contactSlot(rows: Iterable<[number, Contact]>, id?: string, vacancies?: number[]) {
  let choices = id === undefined ? vacancies : undefined;
  if (!choices) {
    const slots = Object.fromEntries(Array.from(rows, ([slot, row]) => [row.id, slot]));
    try {
      choices = books.decide("book", { slots, choices: [] }, "select", id ?? null).choices;
    } catch (error) {
      if (error instanceof Error && error.message === "IPI ROM: Conflict") throw new Error("Contact no longer exists");
      throw error;
    }
  }
  const [slot, ...remaining] = choices;
  if (slot === undefined) throw new Error("This address book already has 200 contacts");
  return { slot, vacancies: id === undefined ? remaining : undefined };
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
    const adding = (raw as Record<string, unknown>).id === undefined;
    rows[contactSlot(rows.entries(), adding ? undefined : item.id).slot] = item;
    checkDuplicates(rows);
    return this.#store(rows.sort((a, b) => a.name.localeCompare(b.name)));
  }

  remove(id: unknown): Contact[] {
    const key = validateId(id);
    const rows = this.list();
    rows.splice(contactSlot(rows.entries(), key).slot, 1);
    return this.#store(rows);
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
