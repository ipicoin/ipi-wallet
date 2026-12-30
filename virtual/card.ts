// Local software cards for offline experiments. Only the public identity may
// cross the UI boundary. Keep signing behind a typed, reviewed operation.
import { createCipheriv, createDecipheriv, createHash, randomBytes, scrypt } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";

export type Card = { name: string; address: string; publicKey: string };

// V1 has one fixed cost. Never accept resource limits supplied by a file.
const cost = { N: 131072, r: 8, p: 1 };
const algorithm = "aes-256-gcm";
const authTagLength = 16;

function validText(value: string, min: number, max: number) {
  if (typeof value !== "string" || value.length > max * 2 || /\p{Cs}/u.test(value)) return false;
  const length = Array.from(value).length;
  return length >= min && length <= max && value.trim().length > 0;
}

function checkName(name: string) {
  if (!validText(name, 1, 40) || name.trim() !== name || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new Error("Use a card name of 1–40 visible characters without spaces at either end.");
  }
}

function identity(name: string, key: Uint8Array): Card {
  const point = secp256k1.Point.fromBytes(key);
  const bytes = keccak_256(point.toBytes(false).subarray(1)).subarray(-20);
  const address = bech32.encode("ipi", bech32.toWords(bytes));
  return { name, address, publicKey: Buffer.from(point.toBytes(true)).toString("hex") };
}

async function derive(password: string, salt: Buffer) {
  if (!validText(password, 12, 128)) throw new Error("Use a password of 12–128 characters.");
  const bytes = Buffer.from(password, "utf8");
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(bytes, salt, 32, { ...cost, maxmem: 160 * 1024 * 1024 }, (err, key) => {
        if (err) reject(new Error("Cannot derive the virtual card key."));
        else resolve(key);
      });
    });
  } finally { bytes.fill(0); }
}

function header(card: Card, salt: Buffer, iv: Buffer) {
  return {
    format: "ipi-virtual-card-v1", ...card, kdf: "scrypt", ...cost, salt: salt.toString("hex"),
    cipher: algorithm, iv: iv.toString("hex"),
  };
}

function serialize(meta: ReturnType<typeof header>, ciphertext: Buffer, tag: Buffer) {
  return JSON.stringify({ ...meta, ciphertext: ciphertext.toString("hex"), tag: tag.toString("hex") });
}

function hex(value: unknown, length: number) {
  if (typeof value !== "string" || value.length !== length * 2 || !/^[0-9a-f]+$/.test(value)) {
    throw new Error("Invalid virtual card field");
  }
  return Buffer.from(value, "hex");
}

function parse(text: string) {
  try {
    if (typeof text !== "string" || text.length > 2048 || Buffer.byteLength(text) > 2048) throw new Error();
    const raw = text.endsWith("\n") ? text.slice(0, -1) : text;
    const file = JSON.parse(raw);
    checkName(file.name);
    const card = identity(file.name, hex(file.publicKey, 33));
    const salt = hex(file.salt, 16), iv = hex(file.iv, 12);
    const ciphertext = hex(file.ciphertext, 32), tag = hex(file.tag, authTagLength);
    const meta = header(card, salt, iv);
    // Reconstruct the entire canonical record, including the derived address,
    // to reject extra fields, duplicate keys and unsupported suites before KDF.
    if (serialize(meta, ciphertext, tag) !== raw) throw new Error();
    return { card, meta, salt, iv, ciphertext, tag };
  } catch {
    throw new Error("Invalid IPI virtual card file.");
  }
}

/** Unauthenticated preview. Use verifyCard before trusting the file identity. */
export function inspectCard(text: string): Card {
  return parse(text).card;
}

export async function generateCard(name: string, password: string): Promise<string> {
  checkName(name);
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await derive(password, salt);
  let secret: Uint8Array | undefined;
  try {
    secret = secp256k1.utils.randomSecretKey();
    const card = identity(name, secp256k1.getPublicKey(secret));
    // Exercise the same signing path as a reopened card before encrypting
    // anything. This local challenge never reaches the UI or a transaction.
    const digest = createHash("sha256").update("ipi-virtual-lab/card-create/v1\0").update(randomBytes(32)).digest();
    const proof = signDigest(secret, digest);
    if (!secp256k1.verify(proof, digest, Buffer.from(card.publicKey, "hex"), { prehash: false, lowS: true })) {
      throw new Error("Cannot verify the new virtual card key pair.");
    }
    const meta = header(card, salt, iv);
    const cipher = createCipheriv(algorithm, key, iv, { authTagLength });
    cipher.setAAD(Buffer.from(JSON.stringify(meta)));
    const ciphertext = Buffer.concat([cipher.update(secret), cipher.final()]);
    return serialize(meta, ciphertext, cipher.getAuthTag());
  } finally {
    secret?.fill(0);
    key.fill(0);
  }
}

async function withSecret<T>(text: string, password: string, use: (card: Card, secret: Uint8Array) => T): Promise<T> {
  const { card, meta, salt, iv, ciphertext, tag } = parse(text);
  const key = await derive(password, salt);
  let secret: Buffer | undefined;
  try {
    const decipher = createDecipheriv(algorithm, key, iv, { authTagLength });
    decipher.setAAD(Buffer.from(JSON.stringify(meta)));
    decipher.setAuthTag(tag);
    secret = decipher.update(ciphertext);
    // GCM emits all bytes in update. Authenticate before using any plaintext.
    const end = decipher.final();
    end.fill(0);
    if (end.length || secret.length !== 32 ||
        !Buffer.from(secp256k1.getPublicKey(secret)).equals(Buffer.from(card.publicKey, "hex"))) throw new Error();
    return use(card, secret);
  } catch {
    throw new Error("Cannot open the virtual card. Check the password and file.");
  } finally {
    secret?.fill(0);
    key.fill(0);
  }
}

export async function verifyCard(text: string, password: string): Promise<Card> {
  return withSecret(text, password, card => card);
}

function signDigest(secret: Uint8Array, message: Uint8Array) {
  return secp256k1.sign(message, secret, { format: "compact", lowS: true, prehash: false });
}

export async function signWithCard(text: string, password: string, digest: Uint8Array): Promise<Uint8Array> {
  if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new Error("Expected a 32-byte digest.");
  const message = new Uint8Array(digest);
  return withSecret(text, password, (_, secret) => signDigest(secret, message));
}
