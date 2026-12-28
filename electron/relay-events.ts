import { relayProof } from "./contract-info.js";
import { CHAIN } from "./config.js";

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
  const { contractAddress, signer, target, amount, paymentId, route, routeSlots } = review;
  if (!contractAddress || !signer || !target || !amount || !paymentId || !route || !routeSlots) {
    throw new Error("Reviewed relay payment is incomplete");
  }
  const aliases = new Map<string, string>();
  function alias(value: string) {
    if (!value) return "";
    if (!aliases.has(value)) aliases.set(value, String(aliases.size));
    return aliases.get(value)!;
  }
  const publicValues = new Set(["slot", "action", "remaining_hops", "amount", "denom"]);
  const rows = [];
  for (const raw of events) {
    if (!raw || typeof raw !== "object" || !("type" in raw)) continue;
    if (raw.type !== "wasm-ipi_payment_relay" && raw.type !== "ipi_payment_relay") continue;
    const fields = readAttributes("attributes" in raw ? raw.attributes : undefined);
    for (const [k,v] of fields) if (!publicValues.has(k)) fields.set(k, alias(v));
    rows.push(Object.fromEntries(fields));
  }
  relayProof("review", { events: rows, relays: route.map(alias), slots: routeSlots, expected: {
    vault: alias(contractAddress), controller: alias(signer), recipient: alias(target),
    payment_id: alias(paymentId), amount, denom: CHAIN.baseDenom,
  } });
}
