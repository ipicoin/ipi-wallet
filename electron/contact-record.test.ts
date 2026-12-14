import { randomBytes, randomUUID } from "node:crypto";
import { bech32 } from "@scure/base";
import { expect, it } from "vitest";
import { contact } from "./contacts.js";
import { ContactKeys } from "./contact-record.js";

const key = () => randomBytes(32).toString("hex");
const pub = "04" + key() + key();
const salt = key().slice(0, 32);
const password = key();
const words = (size: number) => bech32.toWords(randomBytes(size));

it("fits all supported destinations, 64 UTF-16 units and a UUID in each 208-byte sealed record", () => {
  const keys = new ContactKeys(pub, salt, password);
  for (const [asset, address] of [
    ["ipi", bech32.encode("ipi", words(20))], ["ipi", bech32.encode("ipi", words(32))],
    ["bitcoin", bech32.encode("bc", [0, ...words(20)])], ["ethereum", "0x" + "ac".repeat(20)],
  ]) {
    const row = contact({ id: randomUUID(), asset, address, name: "💜ż日".repeat(16) });
    const blob = keys.seal(199, row);
    expect(blob).toMatch(/^[a-f0-9]{416}$/);
    expect(blob).not.toContain(Buffer.from(row.name, "utf16le").toString("hex"));
    expect(blob).not.toContain(row.id.replaceAll("-", ""));
    expect(keys.open(199, blob)).toEqual(row);
    expect(keys.seal(199, row)).not.toBe(blob);
  }
  keys.destroy();
});

it("rejects slot substitution, tampering, malformed inputs and key reuse across identities", () => {
  const keys = new ContactKeys(pub, salt, password);
  expect(keys.authHex()).not.toBe(password);
  const row = contact({ id: randomUUID(), asset: "ipi", address: bech32.encode("ipi", words(20)), name: "Żółć" });
  const blob = keys.seal(0, row);
  for (const index of [0, 12, 193]) {
    const modified = Buffer.from(blob, "hex");
    modified[index] ^= 1;
    expect(() => keys.open(0, modified.toString("hex"))).toThrow("authentication");
  }
  for (const slot of [1, -1, 200, 256, 1.5]) expect(() => keys.open(slot, blob)).toThrow();
  for (const alternative of [new ContactKeys(pub, salt, key()), new ContactKeys(pub, key().slice(0, 32), password),
    new ContactKeys("04" + key() + key(), salt, password)]) {
    expect(alternative.authHex()).not.toBe(keys.authHex());
    expect(() => alternative.open(0, blob)).toThrow("authentication");
    alternative.destroy();
  }
  expect(() => keys.open(0, blob.slice(2))).toThrow();
  expect(() => keys.seal(0, { ...row, name: "x".repeat(65) })).toThrow();
  keys.destroy();
  expect(() => keys.open(0, blob)).toThrow();
  expect(() => keys.authHex()).toThrow();
});
