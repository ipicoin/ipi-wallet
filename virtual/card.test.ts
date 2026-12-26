import { randomBytes } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32 } from "@scure/base";
import { computeAddress } from "ethers";
import { beforeAll, expect, it } from "vitest";
import { generateCard, inspectCard, signWithCard, verifyCard } from "./card.js";

const name = "Karta Łódź";
const password = randomBytes(24).toString("base64url");
let file: string;
let second: string;

beforeAll(async () => {
  file = await generateCard(name, password);
  second = await generateCard(name, password);
});

it("issues independent encrypted files and exposes only the compressed public identity", async () => {
  const first = inspectCard(file);
  expect(Object.keys(first).sort()).toEqual(["address", "name", "publicKey"]);
  expect(first.name).toBe(name);
  expect(first.publicKey).toMatch(/^0[23][a-f0-9]{64}$/);
  const decoded = bech32.decodeToBytes(first.address);
  expect(decoded.prefix).toBe("ipi");
  expect("0x" + Buffer.from(decoded.bytes).toString("hex")).toBe(computeAddress("0x" + first.publicKey).toLowerCase());
  expect(file.includes(password)).toBe(false);
  expect(await verifyCard(file + "\n", password)).toEqual(first);
  expect(inspectCard(second).address).not.toBe(first.address);
  for (const field of ["salt", "iv", "ciphertext", "tag"]) {
    expect(JSON.parse(file)[field]).not.toBe(JSON.parse(second)[field]);
  }
});

it("signs a snapshot of the exact digest in compact low-S format", async () => {
  const digest = randomBytes(32);
  const original = Uint8Array.from(digest);
  const pending = signWithCard(file, password, digest);
  digest.fill(0);
  const signature = await pending;
  expect(signature).toHaveLength(64);
  expect(secp256k1.Signature.fromBytes(signature, "compact").hasHighS()).toBe(false);
  const publicKey = Buffer.from(inspectCard(file).publicKey, "hex");
  expect(secp256k1.verify(signature, original, publicKey, { prehash: false, lowS: true })).toBe(true);
  expect(secp256k1.verify(signature, digest, publicKey, { prehash: false })).toBe(false);
  for (const length of [0, 31, 33]) {
    await expect(signWithCard(file, password, new Uint8Array(length))).rejects.toThrow("32-byte digest");
  }
});

it("rejects malformed, oversized, duplicate, noncanonical and unsupported files", () => {
  const parsed = JSON.parse(file);
  const other = inspectCard(second);
  for (const text of [
    "", "{", "null", "[]", " ".repeat(2049), file + "\n\n",
    '{"name":"duplicate",' + file.slice(1), JSON.stringify(parsed, null, 2),
    ...[
      { format: "ipi-virtual-card-v2" }, { extra: null }, { salt: undefined }, { iv: "zz".repeat(12) },
      { name: " " }, { address: other.address }, { publicKey: other.publicKey }, { publicKey: "00".repeat(33) },
      { N: 2 ** 26 }, { p: 2 }, { r: 0 }, { kdf: "other" }, { cipher: "other" },
      { ciphertext: "00".repeat(31) }, { tag: "00".repeat(17) }, { salt: "00".repeat(17) }, { iv: "00".repeat(11) },
    ].map(fields => JSON.stringify({ ...parsed, ...fields })),
  ]) expect(() => inspectCard(text)).toThrow("Invalid IPI virtual card file");
});

it("requires authentication of the complete public identity before opening or signing", async () => {
  const changed = JSON.stringify({ ...JSON.parse(file), name: "Other" });
  expect(inspectCard(changed).name).toBe("Other");
  await expect(verifyCard(changed, password)).rejects.toThrow("Cannot open the virtual card");
  const swapped = JSON.stringify({ ...JSON.parse(file), ...inspectCard(second) });
  expect(inspectCard(swapped)).toEqual(inspectCard(second));
  await expect(signWithCard(swapped, password, randomBytes(32))).rejects.toThrow("Cannot open the virtual card");
});

it("rejects wrong passwords and changes to salt, nonce, ciphertext or authentication tag", async () => {
  const wrong = randomBytes(24).toString("base64url");
  await expect(verifyCard(file, wrong)).rejects.toThrow("Cannot open the virtual card");
  await expect(signWithCard(file, wrong, randomBytes(32))).rejects.toThrow("Cannot open the virtual card");
  for (const key of ["salt", "iv", "ciphertext", "tag"]) {
    const raw = JSON.parse(file);
    raw[key] = (raw[key][0] === "0" ? "1" : "0") + raw[key].slice(1);
    await expect(verifyCard(JSON.stringify(raw), password)).rejects.toThrow("Cannot open the virtual card");
  }
}, 15_000);

it("validates Unicode length and preserves password characters exactly", async () => {
  for (const bad of ["", " ", " Card", "Card\n", "A\u202eB", "a".repeat(41), "\ud800"]) {
    await expect(generateCard(bad, password)).rejects.toThrow("card name");
  }
  for (const bad of ["🙂".repeat(11), "a".repeat(129), " ".repeat(12), password + "\ud800"]) {
    await expect(generateCard(name, bad)).rejects.toThrow("password");
  }
  const exact = " " + "🙂".repeat(127);
  const longName = "Ż".repeat(40);
  const text = await generateCard(longName, exact);
  expect((await verifyCard(text, exact)).name).toBe(longName);
  await expect(verifyCard(text, exact.trim())).rejects.toThrow("Cannot open the virtual card");
});
