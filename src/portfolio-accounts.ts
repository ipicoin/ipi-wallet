import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { getAddress } from "ethers/address";
import type { AssetCatalog } from "../electron/evm-types";
import { NATIVE_COINS } from "../electron/native-coins";

// Only choices made in Overview are local. Account addresses, balances and
// signing permissions must come from the current wallet session and catalogue.
export type PortfolioEntry = { networkKey: string; contract?: string; customSymbol?: string };
export type ResolvedPortfolioEntry = {
  entry: PortfolioEntry;
  name: string;
  symbol: string;
  network: string;
  custom: boolean;
};

export const MAX_PORTFOLIO_ENTRIES = 2048;
const maxStoredLength = MAX_PORTFOLIO_ENTRIES * 160;
const cardNetworks = new Set<string>(NATIVE_COINS.map(coin => coin.id));

function storageKey(owner: string): string {
  if (!owner || !owner.trim()) throw new Error("Open an IPI account first");
  return "ipi-portfolio-v1:" + bytesToHex(sha256(utf8ToBytes(owner.toLowerCase())));
}

export function parsePortfolioEntry(raw: unknown): PortfolioEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.hasOwn(raw, "networkKey") ||
    !("networkKey" in raw) || typeof raw.networkKey !== "string" || raw.networkKey.length > 32 ||
    Object.keys(raw).some(key => key !== "networkKey" && key !== "contract" && key !== "customSymbol")) return null;
  const networkKey = raw.networkKey.toLowerCase();
  const evm = /^evm-[1-9]\d*$/.test(networkKey) && Number.isSafeInteger(Number(networkKey.slice(4)));
  if (!evm && !cardNetworks.has(networkKey)) return null;
  if (!("contract" in raw) || raw.contract === undefined) {
    // Native ETH is already one of the three base profiles.
    return networkKey === "evm-1" ? null : { networkKey };
  }
  const contract = raw.contract;
  if (!evm || !Object.hasOwn(raw, "contract") || typeof contract !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(contract) || BigInt(contract) <= 0xffffn) return null;
  // Validate mixed-case checksums before removing case for storage.
  if (/[A-F]/.test(contract) && /[a-f]/.test(contract)) {
    try { getAddress(contract); } catch { return null; }
  }
  const entry: PortfolioEntry = { networkKey, contract: contract.toLowerCase() };
  // Display only. The contract symbol is untrusted even after a successful read.
  if ("customSymbol" in raw && Object.hasOwn(raw, "customSymbol") && typeof raw.customSymbol === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/.test(raw.customSymbol)) entry.customSymbol = raw.customSymbol;
  return entry;
}

function distinctEntries(rows: unknown[]): PortfolioEntry[] {
  const seen = new Set<string>();
  const entries: PortfolioEntry[] = [];
  for (const row of rows) {
    const entry = parsePortfolioEntry(row);
    if (!entry) continue;
    const key = entry.networkKey + ":" + (entry.contract ?? "");
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push(entry);
  }
  return entries;
}

export function readPortfolio(owner: string, storage: Storage = localStorage): PortfolioEntry[] {
  const raw = storage.getItem(storageKey(owner));
  if (!raw || raw.length > maxStoredLength) return [];
  let rows: unknown;
  try { rows = JSON.parse(raw); } catch { return []; }
  return Array.isArray(rows) && rows.length <= MAX_PORTFOLIO_ENTRIES ? distinctEntries(rows) : [];
}

export function savePortfolio(owner: string, entries: PortfolioEntry[], storage: Storage = localStorage): void {
  const key = storageKey(owner);
  if (entries.length > MAX_PORTFOLIO_ENTRIES) throw new Error("Too many accounts in Overview");
  const rows = distinctEntries(entries);
  if (rows.length) storage.setItem(key, JSON.stringify(rows));
  else storage.removeItem(key);
}

export function resolvePortfolioEntry(catalog: AssetCatalog, raw: PortfolioEntry): ResolvedPortfolioEntry | null {
  const entry = parsePortfolioEntry(raw);
  if (!entry) return null;
  const { networkKey, contract } = entry;
  const network = networkKey.startsWith("evm-")
    ? catalog.evm.find(row => networkKey === "evm-" + row.chainId)
    : catalog.watch.find(row => row.id === networkKey);
  if (!network) return null;
  if (!contract) return { entry, name: network.name, symbol: network.symbol, network: network.name, custom: false };
  if (!("chainId" in network)) return null;
  const preset = catalog.tokens.find(row => row.chainId === network.chainId && row.contract.toLowerCase() === contract);
  if (preset) return {
    entry: { networkKey, contract: preset.contract }, name: preset.symbol,
    symbol: preset.symbol, network: network.name, custom: false,
  };
  return {
    entry, name: contract.slice(0, 8) + "…" + contract.slice(-6),
    symbol: entry.customSymbol ?? "ERC-20", network: network.name, custom: true,
  };
}
