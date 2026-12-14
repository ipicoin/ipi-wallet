import { CHAIN, PAYMENT_RELAY } from "./config.js";

type RelayReview = {
  contractAddress: string | null;
  signer: string;
  target: string | null;
  amount: string | null;
  paymentId?: string;
  route?: string[];
  routeSlots?: number[];
};

const relayFields = new Set([
  "_contract_address", "contract_address", "relay", "action", "payment_id", "vault", "controller",
  "slot", "next", "recipient", "amount", "denom", "remaining_hops",
]);

function plainBase64(text: string): string | null {
  const bytes = Buffer.from(text, "base64");
  const encoded = bytes.toString("base64");
  if (text !== encoded && text !== encoded.replace(/=+$/, "")) return null;
  const decoded = bytes.toString("utf8");
  return /^[\x20-\x7e]+$/.test(decoded) ? decoded : null;
}

function readAttributes(attributes: unknown): Map<string, string> {
  if (!Array.isArray(attributes)) throw new Error("Missing relay event attributes");
  const fields = new Map<string, string>();
  let encoded: boolean | undefined;
  for (const attr of attributes) {
    if (typeof attr?.key !== "string" || typeof attr.value !== "string") {
      throw new Error("Invalid relay event attribute");
    }
    // Determine encoding from protocol field names. Plain values such as "aipi"
    // are themselves valid Base64 and must never be guessed independently.
    const isEncoded = !relayFields.has(attr.key);
    const name = isEncoded ? plainBase64(attr.key) : attr.key;
    if (!name || !relayFields.has(name)) continue;
    if (encoded !== undefined && encoded !== isEncoded) throw new Error("Mixed relay event encodings");
    encoded = isEncoded;
    const value = encoded ? plainBase64(attr.value) : attr.value;
    if (value === null || fields.has(name)) throw new Error("Invalid or duplicate relay event field");
    fields.set(name, value);
  }
  return fields;
}

export function verifyRelayPaymentEvents(events: unknown[], review: RelayReview): void {
  const { count } = PAYMENT_RELAY;
  const { contractAddress, signer, target, amount, paymentId, route, routeSlots } = review;
  if (!contractAddress || !signer || !target || !amount || !paymentId ||
    !route || route.length !== count || new Set(route).size !== count ||
    !routeSlots || routeSlots.length !== count || new Set(routeSlots).size !== count ||
    !routeSlots.every((slot) => Number.isInteger(slot) && slot >= 0 && slot < count)) {
    throw new Error("Reviewed relay payment is incomplete");
  }

  const matched = new Set<string>();
  for (const raw of events) {
    if (!raw || typeof raw !== "object" || !("type" in raw)) continue;
    if (raw.type !== "wasm-ipi_payment_relay" && raw.type !== "ipi_payment_relay") continue;
    const fields = readAttributes("attributes" in raw ? raw.attributes : undefined);
    const relay = fields.get("relay");
    if (!relay || matched.has(relay)) throw new Error("Missing or repeated relay in payment events");
    const index = route.indexOf(relay);
    const last = index === count - 1;
    if (index < 0 ||
      (fields.has("_contract_address") && fields.get("_contract_address") !== relay) ||
      (fields.has("contract_address") && fields.get("contract_address") !== relay) ||
      fields.get("slot") !== String(routeSlots[index]) ||
      fields.get("action") !== (last ? "relay_deliver" : "relay_forward") ||
      fields.get("remaining_hops") !== String(count - index - 1) ||
      fields.get("next") !== (last ? target : route[index + 1]) ||
      fields.get("payment_id") !== paymentId || fields.get("vault") !== contractAddress ||
      fields.get("controller") !== signer || fields.get("recipient") !== target ||
      fields.get("amount") !== amount || fields.get("denom") !== CHAIN.baseDenom) {
      throw new Error("Confirmed payment relay route differs from the reviewed operation");
    }
    matched.add(relay);
  }
  if (matched.size !== count) throw new Error("Confirmed transaction did not report the complete payment relay route");
}
