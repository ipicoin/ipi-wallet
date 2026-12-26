import { record } from "./nft-inventory.js";
import { address, SharedNetwork, type SharedProfile } from "./shared-network.js";
import type { SharedAccess } from "./shared-types.js";

// Any contract can emit wasm.card. Events supply bounded hints only. Never
// persist a hint or select a wallet on the strength of discovery.
const actions = new Set(["instantiate", "invite_card", "accept_invitation", "cancel_invitation", "remove_card"]);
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
    if (fields.get("card") === card && actions.has(fields.get("action") ?? "")) {
      return address(fields.get("_contract_address"), 32);
    }
  } catch { /* Unrelated or malformed event. */ }
}

export async function discoverWallets(profile: SharedProfile, card: string, current: () => void): Promise<SharedAccess[]> {
  const net = new SharedNetwork(profile, current);
  current();
  address(card, 20);
  await net.verify();
  const query = new URLSearchParams({
    query: "wasm.card='" + card + "'", order_by: "ORDER_BY_DESC", page: "1", limit: "25",
  });
  const data = await net.rest.get("/cosmos/tx/v1beta1/txs?" + query, 2 * 1024 * 1024);
  current();
  if (!Array.isArray(data.tx_responses) || data.tx_responses.length > 25) throw new Error("Invalid wallet index");
  const hints = new Set<string>();
  for (const tx of data.tx_responses) {
    if ((tx?.code !== 0 && tx?.code !== "0") || !Array.isArray(tx.events)) continue;
    for (const event of tx.events) {
      const hint = candidate(event, card);
      if (hint) hints.add(hint);
      if (hints.size >= 8) break;
    }
    if (hints.size >= 8) break;
  }
  const results = await Promise.allSettled([...hints].map(async (vault): Promise<SharedAccess | null> => {
    const members = await net.verifyVault(vault);
    current();
    const [active, pending] = await Promise.all([
      net.rest.query({ member: { address: card } }, vault),
      net.rest.query({ invitation: { address: card } }, vault),
    ]);
    if (active.member === null && pending.invitation === null) return null;
    if (active.member !== null && pending.invitation === null && record(active.member).address === card) {
      return { vault, role: "member", members };
    }
    if (active.member === null && pending.invitation !== null && record(pending.invitation).address === card) {
      return { vault, role: "invited", members };
    }
    throw new Error("Inconsistent card access");
  }));
  current();
  const found = results.flatMap(r => r.status === "fulfilled" && r.value ? [r.value] : []);
  if (!found.length && results.some(r => r.status === "rejected")) throw new Error("Could not verify recent wallet access");
  return found.sort((a, b) => Number(a.role === "invited") - Number(b.role === "invited"));
}
