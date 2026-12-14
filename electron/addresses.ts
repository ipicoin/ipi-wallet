import { bech32 } from "@scure/base";
import { CHAIN } from "./config.js";

export function validateIpiAddress(raw: unknown, label = "Recipient"): string {
  if (typeof raw !== "string") throw new Error(`${label} address is required`);
  try {
    const decoded = bech32.decode(raw as `${string}1${string}`, 90);
    const bytes = bech32.fromWords(decoded.words);
    if (decoded.prefix !== CHAIN.bech32Prefix || (bytes.length !== 20 && bytes.length !== 32)) throw new Error("invalid");
    return raw.toLowerCase();
  } catch { throw new Error(`${label} must be a valid IPI address`); }
}

export function validateBitcoinMainnetAddress(raw: unknown): string {
  if (typeof raw !== "string") throw new Error("Invalid Bitcoin Mainnet address");
  try {
    const decoded = bech32.decode(raw as `${string}1${string}`, 90);
    const program = bech32.fromWords(decoded.words.slice(1));
    if (decoded.prefix !== "bc" || decoded.words[0] !== 0 || program.length !== 20) throw new Error("invalid");
    return raw.toLowerCase();
  } catch {
    throw new Error("Invalid native SegWit Bitcoin Mainnet address");
  }
}
