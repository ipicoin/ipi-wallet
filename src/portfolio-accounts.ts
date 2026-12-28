import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import type { PortfolioBridge, PortfolioRequest } from "../electron/portfolio";

export type { PortfolioEntry, ResolvedPortfolioEntry, PortfolioResult } from "../electron/portfolio";

// Only the renderer owns storage. Reject a late decision after a card or view
// change, or if another window modified the list during preview or IPC.
export function openPortfolio(owner: string, active: () => boolean, storage: Storage = localStorage,
    review: PortfolioBridge = window.ipiDesktop.portfolio) {
  if (!owner || !owner.trim()) throw new Error("Open an IPI account first");
  const key = "ipi-portfolio-v1:" + bytesToHex(sha256(utf8ToBytes(owner.toLowerCase())));
  return async (request: PortfolioRequest, expected?: string | null) => {
    const snapshot = storage.getItem(key);
    if (!active() || (expected !== undefined && expected !== snapshot)) throw new Error("Account list changed");
    const result = await review(owner, snapshot, request);
    if (!active() || storage.getItem(key) !== snapshot) throw new Error("Account list changed");
    if (request.operation === "add" || request.operation === "remove" || request.operation === "merge") {
      if (result.entries.length) storage.setItem(key, JSON.stringify(result.entries));
      else storage.removeItem(key);
    }
    return { ...result, snapshot };
  };
}
