import { CHAIN, ENDPOINTS } from "./config.js";
import { validateIpiAddress } from "./addresses.js";
import { fetchJson } from "./network.js";
import type { IncomingPage, IncomingPayment } from "./wallet-types.js";

const pageSize = 10;
const maxPage = 100;
const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

function validTimestamp(value: unknown): value is string {
  if (typeof value !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return false;
  // Date.parse alone accepts partial dates and rolls impossible days into the next month.
  const day = value.slice(0, 10);
  const date = new Date(day);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function fields(event: Record<string, unknown>): Map<string, string> | null {
  if (!Array.isArray(event.attributes) || event.attributes.length > 64) return null;
  const result = new Map<string, string>();
  for (const attr of event.attributes) {
    if (!record(attr) || typeof attr.key !== "string" || typeof attr.value !== "string") return null;
    if (result.has(attr.key)) return null;
    result.set(attr.key, attr.value);
  }
  return result;
}

export function parseIncoming(payload: unknown, recipient: string, page: number): IncomingPage {
  if (!record(payload) || !Array.isArray(payload.tx_responses) || payload.tx_responses.length > pageSize) {
    throw new Error("Unable to read indexed transfers");
  }
  const payments: IncomingPayment[] = [];
  const seen = new Set<string>();
  for (const tx of payload.tx_responses) {
    if (!record(tx) || (tx.code !== 0 && tx.code !== "0") || !Array.isArray(tx.events)) continue;
    const { timestamp, txhash, height } = tx;
    if (typeof txhash !== "string" || !/^[0-9a-f]{64}$/i.test(txhash) ||
        typeof height !== "string" || !/^[1-9]\d{0,18}$/.test(height) || BigInt(height) > 0x7fff_ffff_ffff_ffffn ||
        !validTimestamp(timestamp)) continue;
    const txHash = txhash.toUpperCase();
    if (seen.has(txHash)) continue;
    seen.add(txHash);
    for (const event of tx.events) {
      if (!record(event) || event.type !== "transfer") continue;
      const attrs = fields(event);
      if (!attrs || attrs.get("recipient") !== recipient) continue;
      let sender: string;
      try { sender = validateIpiAddress(attrs.get("sender")); } catch { continue; }
      if (sender === recipient) continue;
      const coins = attrs.get("amount")?.split(",") ?? [];
      if (coins.length > 100 || !coins.every(coin => /^[1-9]\d{0,77}[a-zA-Z][a-zA-Z0-9/:._-]{2,127}$/.test(coin))) continue;
      const amounts = coins.filter(coin => /^[1-9]\d{0,77}aipi$/.test(coin));
      if (amounts.length !== 1) continue;
      payments.push({ txHash, height, timestamp, sender, recipient, amount: amounts[0].slice(0, -4) });
      if (payments.length > 200) throw new Error("Too many transfer events to display");
    }
  }
  const more = page < maxPage && (typeof payload.total === "string" && /^\d{1,20}$/.test(payload.total)
    ? BigInt(payload.total) > BigInt(page * pageSize) : payload.tx_responses.length === pageSize);
  return { payments, page, more };
}

export async function incomingPayments(address: string, page: unknown): Promise<IncomingPage> {
  const recipient = validateIpiAddress(address);
  if (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1 || page > maxPage) throw new Error("Invalid history page");
  const info = await fetchJson(ENDPOINTS.rest + "/cosmos/base/tendermint/v1beta1/node_info");
  if (!record(info) || !record(info.default_node_info) || info.default_node_info.network !== CHAIN.cosmosChainId) {
    throw new Error("Unexpected IPI network");
  }
  const query = new URLSearchParams({
    query: "transfer.recipient='" + recipient + "'", order_by: "ORDER_BY_DESC",
    limit: String(pageSize), page: String(page),
  });
  const result = await fetchJson(ENDPOINTS.rest + "/cosmos/tx/v1beta1/txs?" + query);
  return parseIncoming(result, recipient, page);
}
