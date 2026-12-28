import { inventory, record } from "./nft-inventory.js";
import { address, SharedNetwork, type SharedProfile } from "./shared-network.js";
import type { SharedAccess } from "./shared-types.js";

// Any contract can emit wasm.card. Events supply bounded hints only. Never
// persist a hint or select a wallet on the strength of discovery.
function candidate(event: unknown, card: string) {
  try {
    const { type, attributes } = record(event);
    if (type !== "wasm" || !Array.isArray(attributes) || attributes.length > 32) return;
    const fields = new Map<string, string>();
    for (const attr of attributes) {
      const { key, value } = record(attr);
      if (typeof key !== "string" || typeof value !== "string" || fields.has(key)) return;
      fields.set(key, value);
    }
    const action = fields.get("action");
    if (fields.get("card") === card && action && /^[a-z_]{1,32}$/.test(action)) {
      return { action, vault: address(fields.get("_contract_address"), 32) };
    }
  } catch { /* Unrelated or malformed event. */ }
}

export async function discoverWallets(profile: SharedProfile, card: string, current: () => void): Promise<SharedAccess[]> {
  const net = new SharedNetwork(profile, current);
  current();
  address(card, 20);
  await net.verify();
  const { limit } = inventory("window", "discovery");
  const query = new URLSearchParams({
    query: "wasm.card='" + card + "'", order_by: "ORDER_BY_DESC", page: "1", limit: String(limit),
  });
  const data = await net.rest.get("/cosmos/tx/v1beta1/txs?" + query, 2 * 1024 * 1024);
  current();
  if (!Array.isArray(data.tx_responses) || data.tx_responses.length > limit) throw new Error("Invalid wallet index");
  const vaults = new Map<string, number>();
  const hints = { actions: [] as string[], slots: [] as number[] };
  for (const tx of data.tx_responses) {
    if ((tx?.code !== 0 && tx?.code !== "0") || !Array.isArray(tx.events)) continue;
    for (const event of tx.events) {
      const hint = candidate(event, card);
      if (!hint) continue;
      if (!vaults.has(hint.vault)) vaults.set(hint.vault, vaults.size);
      hints.actions.push(hint.action);
      hints.slots.push(vaults.get(hint.vault)!);
    }
  }
  const addresses = [...vaults.keys()];
  const selected = inventory("hints", hints).slots.map(slot => addresses[slot]);
  const results = await Promise.allSettled(selected.map(async (vault): Promise<SharedAccess | null> => {
    const members = await net.verifyVault(vault);
    current();
    const [active, pending] = await Promise.all([
      net.rest.query({ member: { address: card } }, vault),
      net.rest.query({ invitation: { address: card } }, vault),
    ]);
    const access = inventory("access", {
      member: active.member === null ? null : record(active.member).address === card,
      invited: pending.invitation === null ? null : record(pending.invitation).address === card,
      required: false,
    });
    if (access.route === "member" || access.route === "invited") return { vault, role: access.route, members };
    return null;
  }));
  current();
  const found = results.flatMap(r => r.status === "fulfilled" && r.value ? [r.value] : []);
  const order = inventory("order", { roles: found.map(row => row.role), rejected: results.some(row => row.status === "rejected") });
  return order.slots.map(slot => found[slot]);
}
