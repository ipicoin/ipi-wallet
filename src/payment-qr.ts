import { IPI_CHAIN_ID, IPI_NETWORK_NAME } from "../electron/ipi-network";
import { bech32 } from "@scure/base";

function ipiAmount(input: string): string {
  if (!/^\d{1,21}(?:\.\d{1,18})?$/.test(input)) throw new Error("Enter a positive amount with up to 18 decimal places");
  const [whole, fraction = ""] = input.split(".");
  const units = BigInt(whole + fraction.padEnd(18, "0"));
  if (units <= 0n || units >= 2n ** 128n) throw new Error("Amount outside the supported range");
  return input;
}

function ipiRecipient(address: string): string {
  const decoded = bech32.decodeUnsafe(address, 90);
  const bytes = decoded && bech32.fromWordsUnsafe(decoded.words);
  if (!bytes || decoded?.prefix !== "ipi" || ![20, 32].includes(bytes.length)) throw new Error(`Invalid ${IPI_NETWORK_NAME} recipient`);
  return address.toLowerCase();
}

export function ipiRequest(address: string, amount?: string): string {
  const request = `ipi:${ipiRecipient(address)}?chain=${IPI_CHAIN_ID}`;
  return amount === undefined ? request : request + "&amount=" + ipiAmount(amount);
}

export function parseIpiRequest(text: string): { address: string; amount?: string } {
  const match = /^ipi:(ipi1[a-z0-9]+)\?chain=([a-z0-9-]+)(?:&amount=([0-9.]+))?$/.exec(text);
  if (!match || match[2] !== IPI_CHAIN_ID) throw new Error(`Expected an ${IPI_NETWORK_NAME} payment request`);
  const address = ipiRecipient(match[1]);
  return match[3] === undefined ? { address } : { address, amount: ipiAmount(match[3]) };
}

// Keep pretty-printed native JSON intact. A scanner can also paste one
// IPIQR3 frame per line in a single submission.
export function qrLines(input: string): string[] {
  const text = input.trim();
  return text.startsWith("IPIQR3:") ? text.split(/\r\n?|\n/).map(line => line.trim()).filter(Boolean) : [text];
}

type Progress = { text?: string; count: number; total: number };
const maxEncoded = Math.ceil(131072 * 4 / 3);
const frame = /^IPIQR3:([a-f0-9]{64}):([1-9]\d{0,2})\/([1-9]\d{0,2}):([A-Za-z0-9_-]{1,2048})$/;

// The checksum covers the encoded ASCII string. Only the terminal signature
// authenticates the contents, and that is checked in the main process.
export class QrParts {
  #checksum = "";
  #total = 0;
  #chunks = new Map<number, string>();

  missing(): number[] {
    return Array.from({ length: this.#total }, (_, i) => i + 1).filter(i => !this.#chunks.has(i));
  }

  add(part: string): Promise<Progress> {
    return this.addBatch([part]);
  }

  async addBatch(parts: string[]): Promise<Progress> {
    if (!parts.length || parts.length > 128) throw new Error("Choose up to 128 QR parts at a time");
    // Validate the entire selection before committing any new parts. An
    // extra frame after the last missing one must not trigger early review.
    let checksum = this.#checksum;
    let total = this.#total;
    const chunks = new Map(this.#chunks);
    for (const part of parts) {
      const match = frame.exec(part);
      if (!match) {
        if (total || parts.length !== 1) throw new Error("Finish the current QR set or clear all parts first");
        if (part.startsWith("IPIQR3:") && part.slice(7).includes(":")) throw new Error("Invalid multipart QR frame");
        return { text: part, count: 1, total: 1 };
      }
      const [, digest, position, size, bytes] = match;
      const index = Number(position);
      const n = Number(size);
      if (n < 2 || n > 128 || index > n || (total && (checksum !== digest || n !== total))) {
        throw new Error("These QR parts do not belong to one request");
      }
      if (chunks.has(index) && chunks.get(index) !== bytes) throw new Error("Conflicting QR part");
      checksum = digest;
      total = n;
      chunks.set(index, bytes);
    }
    const count = chunks.size;
    if ([...chunks.values()].reduce((sum, chunk) => sum + chunk.length, 0) + total - count > maxEncoded) {
      throw new Error("QR request exceeds the supported size");
    }
    if (count < total) {
      this.#checksum = checksum;
      this.#total = total;
      this.#chunks = chunks;
      return { count, total };
    }
    const encoded = Array.from({ length: total }, (_, offset) => chunks.get(offset + 1)).join("");
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded));
    if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("") !== checksum) {
      throw new Error("Invalid QR set checksum. Rescan the missing parts or clear the set.");
    }
    this.#chunks.clear();
    this.#checksum = "";
    this.#total = 0;
    return { text: "IPIQR3:" + encoded, count, total };
  }
}

export async function readQrImage(file: File): Promise<string> {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 8 * 1024 * 1024) {
    throw new Error("Choose a PNG, JPEG or WebP up to 8 MB");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1800 / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d")!;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    const { default: jsQR } = await import("jsqr");
    const result = jsQR(pixels.data, pixels.width, pixels.height);
    if (!result) throw new Error("No readable QR code in this image");
    return result.data;
  } finally { bitmap.close(); }
}
