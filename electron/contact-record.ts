import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { bech32 } from "@scure/base";
import { contact, contactLimit } from "./contacts.js";
import { CHAIN } from "./config.js";
import type { Asset, Contact } from "./wallet-types.js";

const networks: readonly Asset[] = ["ipi", "ethereum", "bitcoin"];
const version = 1;

// 4 header bytes, UUID, 64 UTF-16 code units, up to 32 address bytes.
// Zero padding hides the network and lengths from the card and the reader.
function encode(row: Contact): Buffer {
  const nameLength = row.name.length;
  const network = networks.indexOf(row.asset) + 1;
  let address: Buffer;
  if (row.asset === "ethereum") address = Buffer.from(row.address.slice(2), "hex");
  else {
    const { words } = bech32.decode(row.address as Parameters<typeof bech32.decode>[0]);
    address = Buffer.from(bech32.fromWords(row.asset === "bitcoin" ? words.slice(1) : words));
  }
  const bytes = Buffer.alloc(180);
  bytes.set([version, network, nameLength, address.length]);
  bytes.write(row.id.replaceAll("-", ""), 4, 16, "hex");
  bytes.write(row.name, 20, 128, "utf16le");
  bytes.set(address, 148);
  return bytes;
}

function decode(bytes: Buffer): Contact {
  const asset = networks[bytes[1] - 1];
  const length = bytes[3];
  if (bytes[0] !== version || !asset || bytes[2] > 64 || !(length === 20 || (asset === "ipi" && length === 32))) throw new Error();
  const id = bytes.toString("hex", 4, 20).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, "$1-$2-$3-$4-$5");
  const name = bytes.toString("utf16le", 20, 20 + 2 * bytes[2]);
  const data = bytes.subarray(148, 148 + length);
  const address = asset === "ethereum" ? "0x" + data.toString("hex")
    : asset === "bitcoin" ? bech32.encode("bc", [0, ...bech32.toWords(data)])
      : bech32.encode(CHAIN.bech32Prefix, bech32.toWords(data));
  const row = contact({ id, name, asset, address });
  const canonical = encode(row);
  try {
    if (!canonical.equals(bytes)) throw new Error();
    return row;
  } finally { canonical.fill(0); }
}

// The bridge only receives the authentication key. The distinct encryption
// key and all plaintext stay in the wallet process until the book is locked.
export class ContactKeys {
  readonly #auth: Buffer;
  readonly #encryption: Buffer;
  readonly #context: Buffer;
  #destroyed = false;

  constructor(publicKey: string, salt: string, credential: unknown) {
    if (!/^04[0-9a-f]{128}$/.test(publicKey) || !/^[0-9a-f]{32}$/.test(salt) ||
        typeof credential !== "string" || !/^[0-9a-f]{64}$/.test(credential)) throw new Error("Invalid contacts credential");
    const owner = createHash("sha256").update(Buffer.from(publicKey, "hex")).digest();
    const cardSalt = Buffer.from(salt, "hex");
    const secret = Buffer.from(credential, "hex");
    const derive = (domain: string) => Buffer.from(hkdfSync("sha256", secret, cardSalt, Buffer.concat([Buffer.from(domain), owner]), 32));
    try {
      this.#auth = derive("IPI_CONTACTS_AUTH_V1\0");
      this.#encryption = derive("IPI_CONTACTS_ENCRYPTION_V1\0");
    } finally { secret.fill(0); }
    this.#context = Buffer.concat([Buffer.from("IPI_CONTACTS_RECORD_V1\0"), cardSalt, owner]);
  }

  authHex(): string {
    if (this.#destroyed) throw new Error("Contacts locked");
    return this.#auth.toString("hex");
  }

  #aad(slot: number): Buffer {
    if (this.#destroyed || !Number.isInteger(slot) || slot < 0 || slot >= contactLimit) throw new Error("Invalid or locked contact slot");
    return Buffer.concat([this.#context, Buffer.of(slot)]);
  }

  seal(slot: number, row: Contact): string {
    const aad = this.#aad(slot);
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.#encryption, nonce);
    cipher.setAAD(aad);
    const bytes = encode(contact(row));
    try {
      return Buffer.concat([nonce, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]).toString("hex");
    } finally { bytes.fill(0); }
  }

  open(slot: number, blob: unknown): Contact {
    const aad = this.#aad(slot);
    if (typeof blob !== "string" || !/^[0-9a-f]{416}$/.test(blob)) throw new Error("Invalid encrypted contact size");
    const value = Buffer.from(blob, "hex");
    const cipher = createDecipheriv("aes-256-gcm", this.#encryption, value.subarray(0, 12));
    cipher.setAAD(aad);
    cipher.setAuthTag(value.subarray(192));
    const bytes = cipher.update(value.subarray(12, 192));
    try {
      cipher.final();
      return decode(bytes);
    } catch { throw new Error("Card contact failed authentication or validation"); }
    finally { bytes.fill(0); }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#encryption.fill(0);
    this.#auth.fill(0);
  }
}
