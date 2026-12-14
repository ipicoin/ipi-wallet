import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bech32, bech32m } from "@scure/base";
import { getAddress } from "ethers";
import { beforeEach, describe, expect, it } from "vitest";
import { validateBitcoinMainnetAddress, validateIpiAddress } from "./addresses.js";
import { AddressBook } from "./contacts.js";

const ipi = (byte: number, length = 20) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(length, byte)));
const program = bech32.toWords(Buffer.alloc(20, 7));
const bitcoin = bech32.encode("bc", [0, ...program]);
const ethereum = "0x" + "ab".repeat(20);
const owner = ipi(1);
const entry = { asset: "ipi", name: "Test", address: ipi(2) };

describe("recipient addresses", () => {
  it("accepts IPI accounts and contracts only with the right length, prefix and checksum", () => {
    for (const address of [ipi(1), ipi(2, 32)]) {
      expect(validateIpiAddress(address.toUpperCase())).toBe(address);
    }
    for (const address of [null, [owner], ipi(1, 21), ipi(2, 31), bech32.encode("cosmos", program),
      bech32m.encode("ipi", program), bitcoin, "I" + owner.slice(1), owner.slice(0, -1) + "!"]) {
      expect(() => validateIpiAddress(address)).toThrow();
    }
  });

  it("only accepts Bitcoin mainnet v0 native SegWit with a 20-byte program", () => {
    expect(validateBitcoinMainnetAddress(bitcoin.toUpperCase())).toBe(bitcoin);
    for (const address of [undefined, owner, bech32.encode("tb", [0, ...program]), bech32.encode("bc", [1, ...program]),
      bech32m.encode("bc", [1, ...program]), bech32.encode("bc", [0, ...bech32.toWords(Buffer.alloc(32))])]) {
      expect(() => validateBitcoinMainnetAddress(address)).toThrow();
    }
  });
});

describe("local contacts", () => {
  let root: string;
  let book: AddressBook;
  let file: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "wallet-contacts-"));
    book = new AddressBook(root, owner);
    file = join(root, "contacts", createHash("sha256").update(owner).digest("hex") + ".json");
    return () => rmSync(root, { recursive: true, force: true });
  });

  it("persists only contact fields in a private account-specific file and supports updates and removal", () => {
    expect(book.list()).toEqual([]);
    expect(() => new AddressBook(root, "../other")).toThrow();
    const [item] = book.save({ ...entry, name: "  Cafe\u0301  ", address: entry.address.toUpperCase(), extra: "ignored" });
    expect(item).toEqual({ ...entry, name: "Café", id: expect.any(String) });
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([item]);
    expect(statSync(join(root, "contacts")).mode & 0o077).toBe(0);
    expect(statSync(file).mode & 0o077).toBe(0);
    expect(new AddressBook(root, owner.toUpperCase()).list()).toEqual([item]);
    const other = new AddressBook(root, ipi(3));
    expect(other.list()).toEqual([]);
    expect(() => other.save(item)).toThrow(/no longer exists/);
    const updated = { ...item, name: "Zulu", address: ipi(4, 32) };
    expect(book.save(updated)).toEqual([updated]);
    const rows = book.save({ name: "Alpha", asset: "bitcoin", address: bitcoin.toUpperCase() });
    expect(rows).toEqual([{ name: "Alpha", asset: "bitcoin", address: bitcoin, id: expect.any(String) }, updated]);
    expect(book.remove(rows[0].id)).toEqual([updated]);
    expect(() => book.remove(rows[0].id)).toThrow(/no longer exists/);
    expect(() => book.remove("../other")).toThrow(/ID/);
    expect(book.remove(item.id)).toEqual([]);
    expect(readdirSync(join(root, "contacts"))).toHaveLength(1);
  });

  it("checks normalized names and addresses per network, including edits", () => {
    const [first] = book.save(entry);
    expect(() => book.save({ ...entry, name: "Different", address: entry.address.toUpperCase() })).toThrow(/already saved/);
    expect(() => book.save({ ...entry, name: " teST ", address: ipi(3) })).toThrow(/already saved/);
    const rows = book.save({ name: entry.name, asset: "ethereum", address: ethereum });
    const eth = rows.find(row => row.asset === "ethereum")!;
    expect(eth.address).toBe(getAddress(ethereum));
    expect(() => book.save({ ...eth, asset: "ipi", address: first.address })).toThrow(/already saved/);
    expect(book.list()).toEqual(rows);
  });

  it("rejects malformed entries and wrong-network or invalid Ethereum addresses before writing", () => {
    const badChecksum = getAddress(ethereum).replace(/[A-F]/, letter => letter.toLowerCase());
    for (const raw of [null, [], { ...entry, id: "x" }, { ...entry, asset: "other" },
      ...["", "   ", "a".repeat(65), "\u0344".repeat(33), "a\u202eb", "a\u2028b", "a\nb"].map(name => ({ ...entry, name })),
      { ...entry, address: ethereum }, { ...entry, asset: "bitcoin" },
      ...[badChecksum, bitcoin, "0x" + "0".repeat(40), "0x" + "0".repeat(36) + "ffff"].map(address => ({
        ...entry, asset: "ethereum", address,
      }))]) {
      expect(() => book.save(raw)).toThrow();
    }
    expect(readdirSync(root)).toEqual([]);
  });

  it("limits contacts to 200 while allowing replacement at capacity", () => {
    book.save(entry);
    const rows = Array.from({ length: 200 }, (_, n) => ({ id: randomUUID(), asset: "ipi", name: String(n), address: ipi(n) }));
    writeFileSync(file, JSON.stringify(rows));
    expect(() => book.save({ ...entry, address: ipi(201) })).toThrow(/200/);
    expect(book.save({ ...rows[0], name: "Updated" })).toHaveLength(200);
  });

  it("preserves malformed, oversized or ambiguous files during read, save and delete", () => {
    const [row] = book.save(entry);
    for (const data of ["{", "{}", " ".repeat(196608) + "[]", JSON.stringify([{ ...row, address: "bad" }]),
      JSON.stringify([row, { ...row, id: randomUUID(), name: " teST ", address: ipi(6) }]),
      JSON.stringify([row, { ...row, id: randomUUID(), name: "Other", address: row.address.toUpperCase() }]),
      JSON.stringify([row, { ...row, name: "Other", address: ipi(6) }])]) {
      writeFileSync(file, data);
      expect(() => book.list()).toThrow(/left intact/);
      expect(() => book.save(entry)).toThrow(/left intact/);
      expect(() => book.remove(row.id)).toThrow(/left intact/);
      expect(readFileSync(file, "utf8")).toBe(data);
    }
  });
});
