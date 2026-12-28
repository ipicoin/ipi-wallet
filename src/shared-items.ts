import type { SharedBridge, SharedInventory, SharedItem, SharedStatus } from "../electron/shared-types";

export const tabs: Record<SharedInventory, string> = {
  digital: "IPI Digital", market: "Marketplace", personal: "From card",
  physical: "Physical", personalPhysical: "Physical from card",
};
export const filters = ["All", "Purchased", "Received", "Created", "Listed", "Unknown"] as const;
export type Filter = typeof filters[number];

export function origin(item: SharedItem) {
  return item.origin ?? "Unknown";
}

export async function detectImports(api: SharedBridge, status: SharedStatus) {
  const sources: SharedInventory[] = status.physical ? ["personal", "personalPhysical"] : ["personal"];
  const results = await Promise.allSettled(sources.map(kind => api.page(status.card, status.vault!, kind)));
  const found = results.flatMap((r, i) => r.status === "fulfilled" && r.value.items.length
    ? [{ source: sources[i], count: r.value.items.length + (r.value.next ? "+" : "") }] : []);
  return { found, unavailable: results.some(r => r.status === "rejected") };
}

export async function inventoryPage(
  api: SharedBridge, status: SharedStatus, kind: SharedInventory, cursor: string | undefined,
  selected: Filter, current: () => boolean,
) {
  // Scan up to three pages. The cursor always points beyond the last inspected token.
  for (let scanned = 1; scanned <= 3; scanned++) {
    const { items, next } = await api.page(status.card, status.vault!, kind, cursor);
    if (!current()) return;
    if (selected === "All") return { items, next };
    const matches = items.filter(item => selected === "Listed" ? item.listing : origin(item) === selected);
    if (matches.length || !next || scanned === 3) return { items: matches, next };
    cursor = next;
  }
}
