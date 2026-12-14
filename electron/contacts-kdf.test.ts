import { scryptSync } from "node:crypto";
import { expect, it } from "vitest";
import { deriveContactsCredential } from "../src/card-kdf.js";

it("derives the contacts credential with its own NFKC scrypt domain and per-card salt", async () => {
  const salt = Buffer.from(Array.from({ length: 16 }, (_, i) => i));
  const expected = scryptSync("test contacts 1", Buffer.concat([Buffer.from("IPI_CARD_CONTACTS_PASSWORD_V1\0"), salt]), 32, {
    N: 65536, r: 8, p: 1, maxmem: 128 << 20,
  });
  expect(await deriveContactsCredential("test contacts ①", salt.toString("hex"))).toBe(expected.toString("hex"));
  await expect(deriveContactsCredential("short", salt.toString("hex"))).rejects.toThrow("10 to 128");
  await expect(deriveContactsCredential("test contacts 1", "00")).rejects.toThrow("salt");
});
