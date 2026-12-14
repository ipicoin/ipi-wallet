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
  if (!bytes || decoded?.prefix !== "ipi" || ![20, 32].includes(bytes.length)) throw new Error("Invalid IPI Testnet recipient");
  return address.toLowerCase();
}

export function ipiRequest(address: string, amount: string): string {
  return "ipi:" + ipiRecipient(address) + "?chain=ipi-testnet-1&amount=" + ipiAmount(amount);
}

export function parseIpiRequest(text: string): { address: string; amount?: string } {
  if (/^ipi1/i.test(text)) return { address: ipiRecipient(text) };
  const match = /^ipi:(ipi1[a-z0-9]+)\?chain=ipi-testnet-1&amount=([0-9.]+)$/.exec(text);
  if (!match) throw new Error("Expected an IPI Testnet request or signed Checkout V2 message");
  return { address: ipiRecipient(match[1]), amount: ipiAmount(match[2]) };
}

// Multipart transport for the unpadded base64url portion of an IPIQR3 envelope.
// The checksum covers the encoded ASCII string. Only the terminal signature
// authenticates the contents, and that is checked in the main process.
export class QrParts {
  #checksum = "";
  #total = 0;
  #chunks = new Map<number, string>();

  async add(part: string): Promise<{ text?: string; count: number; total: number }> {
    const match = /^IPIQR3:([a-f0-9]{64}):([1-9]\d{0,2})\/([1-9]\d{0,2}):([A-Za-z0-9_-]{1,2048})$/.exec(part);
    if (!match) {
      if (this.#total) throw new Error("Finish the current QR set or clear all parts first");
      return { text: part, count: 1, total: 1 };
    }
    const [, checksum, position, size, bytes] = match;
    const index = Number(position);
    const total = Number(size);
    if (total < 2 || total > 128 || index > total || (this.#total && (this.#checksum !== checksum || total !== this.#total))) {
      throw new Error("These QR parts do not belong to one request");
    }
    if (this.#chunks.has(index) && this.#chunks.get(index) !== bytes) throw new Error("Conflicting QR part");
    this.#checksum = checksum;
    this.#total = total;
    this.#chunks.set(index, bytes);
    const count = this.#chunks.size;
    if (count < total) return { count, total };
    const encoded = Array.from({ length: total }, (_, offset) => this.#chunks.get(offset + 1)).join("");
    const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(encoded));
    if (Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("") !== checksum) throw new Error("Invalid QR set checksum");
    this.#chunks.clear();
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
