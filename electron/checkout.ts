import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32 } from "@scure/base";
import { BinaryWriter } from "cosmjs-types/binary";
import type { Any } from "cosmjs-types/google/protobuf/any";
import type { CheckoutEvidence, CheckoutItem, CheckoutRequest } from "./checkout-types.js";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";

const maxBytes = 131_072;
const skewMs = 30_000;
const prefix = "IPIQR3:";
const root = `${ENDPOINTS.rest}/ipi/checkout/v1`;
const replayFields = ["checkout_id", "request_id", "request_hash", "nonce", "card_proof_identity"] as const;

function requireValue(condition: unknown, reason: string): asserts condition {
  if (!condition) throw new Error(`Checkout: ${reason}`);
}

function record(value: unknown): Record<string, unknown> {
  requireValue(value && typeof value === "object" && !Array.isArray(value), "invalid record");
  return value as Record<string, unknown>;
}

function identifier(value: unknown): string {
  // IDs are shown to the user and some also occupy one REST path segment.
  requireValue(typeof value === "string" && value && value === value.trim().normalize("NFC") &&
    Buffer.byteLength(value) <= 128 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}/\\%]/u.test(value) &&
    value !== "." && value !== "..", "invalid identifier");
  return value;
}

function address(value: unknown, buyer = false): string {
  requireValue(typeof value === "string" && value === value.toLowerCase(), "invalid IPI address");
  try {
    const { prefix: hrp, words } = bech32.decode(value as `${string}1${string}`, 90);
    const length = bech32.fromWords(words).length;
    if (hrp === CHAIN.bech32Prefix && (length === 20 || (!buyer && length === 32))) return value;
  } catch { /* use the same error for all invalid addresses */ }
  throw new Error("Checkout: invalid IPI address");
}

function hex(value: unknown, bytes = 32): string {
  requireValue(typeof value === "string" && value.length === bytes * 2 && /^[a-f0-9]+$/.test(value), "invalid hexadecimal field");
  return value;
}

function amount(value: unknown): string {
  requireValue(typeof value === "string" && /^(?:0|[1-9][0-9]{0,77})$/.test(value) &&
    BigInt(value) < 1n << 256n, "invalid aipi amount");
  return value;
}

function timestamp(value: unknown): number {
  const ms = typeof value === "string" && /^[1-9][0-9]{0,15}$/.test(value) ? Number(value) : value;
  requireValue(typeof ms === "number" && Number.isSafeInteger(ms) && ms > 0, "invalid millisecond timestamp");
  return ms;
}

function item(input: unknown): CheckoutItem {
  const p = record(input);
  requireValue(Object.keys(p).length === 6 && p.quantity === 1 && p.unit_price === p.line_total, "invalid product terms");
  requireValue(typeof p.tag_uid === "string" && /^(?:[0-9A-F]{2})+$/.test(p.tag_uid), "invalid product tag");
  return {
    product_id: identifier(p.product_id), tag_uid: p.tag_uid, quantity: 1, unit_price: amount(p.unit_price),
    line_total: amount(p.line_total), expected_owner: address(p.expected_owner),
  };
}

function sha256(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

// Match Go encoding/json's HTML escaping and bytewise string order, independent
// of the OS locale. The order of the fields below is part of the signature.
function goJson(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"));
}

function sortedProducts(r: CheckoutEvidence): CheckoutItem[] {
  return [...r.products].sort((a, b) => Buffer.compare(Buffer.from(a.product_id), Buffer.from(b.product_id)));
}

function terminalBytes(r: CheckoutEvidence, signed: boolean): string {
  const body = goJson({
    domain: "IPI_CHECKOUT_V2_TERMINAL_AUTHORIZATION", protocol_version: 2,
    signature_algorithm: "secp256k1-sha256-p1363-low-s-v1",
    buyer: r.buyer, merchant_address: r.merchant_address, merchant_id: r.merchant_id,
    terminal_id: r.terminal_id, terminal_key_id: r.terminal_key_id, chain_id: r.chain_id,
    checkout_id: r.checkout_id, request_id: r.request_id, created_at_ms: r.created_at_ms,
    expires_at_ms: r.expires_at_ms, denomination: r.denomination, total_amount: r.total_amount,
    products: sortedProducts(r), nonce: r.nonce, ipi_card_commitment: r.ipi_card_commitment,
    card_verification_config_id: r.card_verification_config_id, card_proof_identity: r.card_proof_identity,
  });
  // Go encodes the uint64 as a JSON number, including values above 2^53.
  const hash = signed ? `,"request_hash":"${r.request_hash}"` : "";
  return `${body.slice(0, -1)},"card_read_counter":${r.card_read_counter}${hash}}`;
}

function checkTime(r: CheckoutRequest): void {
  const lifetime = r.expires_at_ms - r.created_at_ms;
  const now = Date.now();
  // Never start signing after expiry, even during the chain's skew allowance.
  requireValue(lifetime >= 300_000 && lifetime <= 900_000 && r.created_at_ms <= now + skewMs && now < r.expires_at_ms,
    "request expired or outside its validity window");
}

function validateTerms(r: CheckoutEvidence, buyer: string): void {
  requireValue(r.buyer === buyer && r.merchant_address !== buyer, "wrong buyer or self-payment");
  requireValue(r.chain_id === CHAIN.cosmosChainId && r.denomination === CHAIN.baseDenom, "wrong chain or denomination");
  requireValue(new Set(r.products.map(p => p.product_id)).size === r.products.length, "duplicate product");
  requireValue(r.products.every(p => p.expected_owner === r.merchant_address), "unexpected product owner");
  const sum = r.products.reduce((acc, p) => acc + BigInt(p.line_total), 0n);
  requireValue(sum > 0n && sum.toString() === r.total_amount, "product total mismatch");
  requireValue(sha256(terminalBytes(r, false)) === r.request_hash, "request hash mismatch");
}

// Wallet input convention: the native Go message JSON, or IPIQR3: followed by
// unpadded base64url of that UTF-8 JSON. No URLs, keys or transaction bytes.
export function decodeCheckout(raw: unknown, buyer: string): CheckoutRequest {
  requireValue(typeof raw === "string" && raw.length <= prefix.length + Math.ceil(maxBytes * 4 / 3), "invalid input size");
  let text = raw.trim();
  if (text.startsWith(prefix)) {
    const encoded = text.slice(prefix.length);
    const bytes = Buffer.from(encoded, "base64url");
    requireValue(bytes.toString("base64url") === encoded, "invalid base64url");
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  requireValue(Buffer.byteLength(text) <= maxBytes, "request too large");
  let input: unknown;
  try {
    // Node 24 exposes the original numeric lexeme; keep uint64 lossless and
    // disallow fractions or exponents that round to integers when parsed.
    input = JSON.parse(text, (key, value, context?: { source: string }) => {
      if (typeof value !== "number") return value;
      requireValue(context && /^[0-9]+$/.test(context.source), "invalid integer");
      return key === "card_read_counter" ? context.source : value;
    });
  } catch { throw new Error("Checkout: invalid request JSON"); }
  const v = record(input);
  requireValue(Array.isArray(v.products) && v.products.length >= 1 && v.products.length <= 32, "invalid product count");
  // Count all member separators outside strings. JSON.parse alone silently
  // overwrites duplicate keys, including keys with alternate Unicode escapes.
  const members = text.match(/"(?:\\.|[^"\\])*"|:/g)?.filter(token => token === ":").length;
  requireValue(Object.keys(v).length === 20 && members === 20 + 6 * v.products.length, "unexpected or duplicate field");
  const { terminal_signature, ...terms } = v;
  const request = Object.freeze({ ...checkoutEvidence(terms, buyer), terminal_signature: hex(terminal_signature, 64) });
  checkTime(request);
  return request;
}

// This path is also used to revalidate stored evidence. It cannot produce
// a signable request, which requires the terminal signature and a live window.
export function checkoutEvidence(input: unknown, buyer: string): CheckoutEvidence {
  const v = record(input);
  requireValue(Object.keys(v).length === 19 && Array.isArray(v.products) && v.products.length >= 1 && v.products.length <= 32,
    "invalid checkout evidence");
  requireValue(typeof v.card_read_counter === "string" && /^[1-9][0-9]{0,19}$/.test(v.card_read_counter) &&
    BigInt(v.card_read_counter) <= 0xffffffffffffffffn, "invalid card read counter");
  const request: CheckoutEvidence = {
    buyer: address(v.buyer, true), merchant_address: address(v.merchant_address), merchant_id: identifier(v.merchant_id),
    terminal_id: identifier(v.terminal_id), terminal_key_id: identifier(v.terminal_key_id), chain_id: identifier(v.chain_id),
    checkout_id: identifier(v.checkout_id), request_id: identifier(v.request_id), request_hash: hex(v.request_hash),
    created_at_ms: timestamp(v.created_at_ms), expires_at_ms: timestamp(v.expires_at_ms), denomination: identifier(v.denomination),
    total_amount: amount(v.total_amount), products: v.products.map(item), nonce: hex(v.nonce),
    ipi_card_commitment: hex(v.ipi_card_commitment), card_verification_config_id: identifier(v.card_verification_config_id),
    card_proof_identity: hex(v.card_proof_identity), card_read_counter: v.card_read_counter,
  };
  validateTerms(request, buyer);
  request.products.forEach(p => Object.freeze(p));
  Object.freeze(request.products);
  return Object.freeze(request);
}

async function query(...path: string[]): Promise<Record<string, unknown>> {
  return record(await fetchJson(`${root}/${path.map(encodeURIComponent).join("/")}`));
}

export async function verifyCheckout(r: CheckoutRequest, buyer: string): Promise<void> {
  validateTerms(r, buyer);
  checkTime(r);
  const terminal = record((await query("merchants", r.merchant_id, "terminals", r.terminal_id)).terminal);
  requireValue(terminal.active === true && terminal.merchant_id === r.merchant_id && terminal.terminal_id === r.terminal_id &&
    terminal.merchant_address === r.merchant_address && terminal.terminal_key_id === r.terminal_key_id, "terminal is not authorized");
  const key = Buffer.from(hex(terminal.terminal_public_key, 33), "hex");
  requireValue(`terminal-key-${sha256(key).slice(0, 16)}` === r.terminal_key_id, "terminal key mismatch");
  const valid = secp256k1.verify(Buffer.from(r.terminal_signature, "hex"), Buffer.from(terminalBytes(r, true)), key,
    { prehash: true, lowS: true, format: "compact" });
  requireValue(valid, "invalid terminal signature");

  // Query exposes five replay identifiers. Only the keeper can compare the
  // read counter with the previous high-water mark, atomically at settlement.
  await Promise.all(replayFields.map(async field => {
    const { used } = await query("replay", field, r[field]);
    requireValue(used === false, "request already used or replay status unavailable");
  }));
  for (let i = 0; i < r.products.length; i += 5) {
    await Promise.all(r.products.slice(i, i + 5).map(async p => {
      const current = record((await query("products", p.product_id, "owner")).product);
      requireValue(current.active === true && current.transferable === true && current.product_id === p.product_id &&
        current.tag_uid === p.tag_uid && current.current_owner === p.expected_owner, "product unavailable or ownership changed");
    }));
  }
  checkTime(r);
}

// ipi/checkout/v1/tx.proto and types.proto. Signing preserves the original
// product order; only the terminal digest and item commitment sort the items.
export function checkoutMessage(r: CheckoutRequest): Any {
  checkTime(r);
  const w = BinaryWriter.create();
  w.uint32(10).string(r.buyer).uint32(18).string(r.merchant_address).uint32(26).string(r.merchant_id)
    .uint32(34).string(r.terminal_id).uint32(42).string(r.terminal_key_id).uint32(50).string(r.chain_id)
    .uint32(58).string(r.checkout_id).uint32(66).string(r.request_id).uint32(74).string(r.request_hash)
    .uint32(80).int64(r.created_at_ms).uint32(88).int64(r.expires_at_ms).uint32(98).string(r.denomination)
    .uint32(106).string(r.total_amount);
  for (const p of r.products) {
    w.uint32(114).fork().uint32(10).string(p.product_id).uint32(18).string(p.tag_uid).uint32(24).uint32(p.quantity)
      .uint32(34).string(p.unit_price).uint32(42).string(p.line_total).uint32(50).string(p.expected_owner).ldelim();
  }
  w.uint32(122).string(r.nonce).uint32(130).string(r.ipi_card_commitment).uint32(138).string(r.card_verification_config_id)
    .uint32(146).string(r.card_proof_identity).uint32(152).uint64(r.card_read_counter).uint32(162).string(r.terminal_signature);
  requireValue(w.len <= maxBytes, "encoded message too large");
  return { typeUrl: "/ipi.checkout.v1.MsgExecuteCheckoutV2", value: w.finish() };
}

function matches(actual: Record<string, unknown>, expected: Record<string, unknown>): boolean {
  return Object.entries(expected).every(([key, value]) => actual[key] === value);
}

// SDK event attributes can be plain strings or legacy base64. Establish one
// encoding from checkout_id, and never guess from the value itself.
function eventFields(event: Record<string, unknown>): Record<string, string> {
  const attrs = event.attributes;
  requireValue(Array.isArray(attrs), "invalid receipt attributes");
  const encoded = attrs.some(attr => attr?.key === "Y2hlY2tvdXRfaWQ="); // checkout_id
  function decode(value: unknown): string {
    requireValue(typeof value === "string", "invalid receipt field");
    if (!encoded) return value;
    const bytes = Buffer.from(value, "base64");
    requireValue(bytes.toString("base64") === value, "mixed receipt encodings");
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  }
  const fields: Record<string, string> = Object.create(null);
  for (const attr of attrs) {
    const key = decode(attr?.key);
    requireValue(!(key in fields), "duplicate receipt field");
    fields[key] = decode(attr?.value);
  }
  requireValue(!("msg_index" in fields) || fields.msg_index === "0", "unexpected receipt message");
  return fields;
}

// Called only after checking the signed transaction hash, code and height.
export function verifyCheckoutReceipt(r: CheckoutEvidence, events: unknown[]): void {
  const common = { checkout_id: r.checkout_id, amount: r.total_amount, denomination: r.denomination };
  const pending = new Set(r.products.map(p => p.product_id));
  let settled = false;
  let paid = false;
  for (const event of events) {
    if (!event || typeof event !== "object" || !("type" in event)) continue;
    if (event.type === "ipi_checkout_settled") {
      requireValue(!settled && matches(eventFields(record(event)), {
        ...common, buyer: r.buyer, merchant: r.merchant_address, item_count: String(r.products.length),
        terminal_key_id: r.terminal_key_id, ipi_card_commitment: r.ipi_card_commitment, card_read_counter: r.card_read_counter,
      }), "settlement event mismatch");
      settled = true;
    } else if (event.type === "ipi_payment_transferred") {
      requireValue(!paid && matches(eventFields(record(event)), {
        ...common, payer: r.buyer, recipient: r.merchant_address,
      }), "payment event mismatch");
      paid = true;
    } else if (event.type === "ipi_product_ownership_transferred") {
      const fields = eventFields(record(event));
      requireValue(pending.delete(fields.product_id) && matches(fields, {
        checkout_id: r.checkout_id, previous_owner: r.merchant_address, new_owner: r.buyer,
      }), "ownership event mismatch");
    }
  }
  requireValue(settled && paid && pending.size === 0, "incomplete settlement receipt");
}

export async function verifyCheckoutSettlement(r: CheckoutEvidence, height: string): Promise<void> {
  const result = record((await query("checkouts", r.checkout_id)).checkout);
  // A later resale could change the current owner. Check the immutable
  // settlement record at the included height instead of the latest owner.
  const items = sortedProducts(r).map(({ expected_owner: _, ...product }) => product);
  const ids = result.product_ids;
  const time = timestamp(result.settled_at_ms);
  requireValue(/^[1-9][0-9]{0,18}$/.test(height) && time >= r.created_at_ms - skewMs && time <= r.expires_at_ms + skewMs &&
    Array.isArray(ids) && ids.length === r.products.length && ids.every((id, i) => id === r.products[i].product_id) &&
    matches(result, {
      status: "SETTLED", protocol_version: 2, chain_id: r.chain_id, settled_at_height: height,
      checkout_id: r.checkout_id, request_id: r.request_id, request_hash: r.request_hash, nonce: r.nonce,
      buyer: r.buyer, merchant: r.merchant_address, merchant_id: r.merchant_id, terminal_id: r.terminal_id,
      terminal_key_id: r.terminal_key_id, denomination: r.denomination, total_amount: r.total_amount,
      ipi_card_commitment: r.ipi_card_commitment, card_verification_config_id: r.card_verification_config_id,
      card_proof_identity: r.card_proof_identity, card_read_counter: r.card_read_counter, item_commitment: sha256(goJson(items)),
    }), "on-chain settlement differs from the signed request");
}
