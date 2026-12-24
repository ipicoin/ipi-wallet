import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { AssetCatalog } from "../electron/evm-types";
import { MAX_PORTFOLIO_ENTRIES, parsePortfolioEntry, resolvePortfolioEntry, type PortfolioEntry } from "./portfolio-accounts";

export const MAX_PORTFOLIO_BACKUP_BYTES = 256 * 1024;
const format = "ipi-wallet-portfolio";
const version = 1;

// Prevent mixing up cards. This public fingerprint cannot authenticate a file.
function ownerHash(owner: string): string {
  if (!owner || !owner.trim()) throw new Error("Open an IPI account first");
  return bytesToHex(sha256(utf8ToBytes("ipi-wallet-portfolio-v1:" + owner.toLowerCase())));
}

function entriesForFile(raw: unknown, catalog?: AssetCatalog): PortfolioEntry[] {
  if (!Array.isArray(raw) || raw.length > MAX_PORTFOLIO_ENTRIES) throw new Error("Invalid account list size");
  const seen = new Set<string>();
  const entries: PortfolioEntry[] = [];
  for (const row of raw) {
    // Export only IDs. Never accept even an otherwise valid display hint from a file.
    const parsed = parsePortfolioEntry(row);
    if (!parsed || (catalog && Object.hasOwn(row, "customSymbol"))) throw new Error("Invalid account list entry");
    const { networkKey, contract } = parsed;
    const key = networkKey + ":" + (contract ?? "");
    if (seen.has(key)) throw new Error("Duplicate account in the list");
    seen.add(key);
    const entry = contract ? { networkKey, contract } : { networkKey };
    if (catalog) {
      const resolved = resolvePortfolioEntry(catalog, entry);
      if (!resolved) throw new Error("Account unavailable in this wallet");
      entries.push(resolved.entry);
    } else entries.push(entry);
  }
  return entries;
}

export function exportPortfolio(owner: string, entries: PortfolioEntry[]): string {
  // The maximum number of compact ASCII records fits the same limit as import.
  return JSON.stringify({ format, version, ownerHash: ownerHash(owner), entries: entriesForFile(entries) });
}

export function importPortfolio(owner: string, text: string, catalog: AssetCatalog): PortfolioEntry[] {
  if (typeof text !== "string" || text.length > MAX_PORTFOLIO_BACKUP_BYTES || utf8ToBytes(text).length > MAX_PORTFOLIO_BACKUP_BYTES) {
    throw new Error("Account list file is too large");
  }
  let file: unknown;
  try { file = JSON.parse(text); } catch { throw new Error("Invalid account list file"); }
  if (!file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).length !== 4 ||
    !("format" in file) || file.format !== format || !("version" in file) || file.version !== version ||
    !("ownerHash" in file) || !("entries" in file)) throw new Error("Unsupported account list file");
  if (file.ownerHash !== ownerHash(owner)) throw new Error("Account list belongs to a different IPI Card");
  return entriesForFile(file.entries, catalog);
}
