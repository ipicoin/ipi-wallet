import { createHash } from "node:crypto";
import { TxBody } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkoutMessage, decodeCheckout, verifyCheckout, verifyCheckoutReceipt, verifyCheckoutSettlement } from "./checkout.js";
import { ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";

// Keep the signed historical Go vectors byte-for-byte, scoped to this test module.
vi.mock("./config.js", async original => {
  const config = await original<typeof import("./config.js")>();
  return { ...config, CHAIN: { ...config.CHAIN, cosmosChainId: "ipi-testnet-1" } };
});
vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
const get = vi.mocked(fetchJson);

// Public, expired simulation vector from the Go checkout client's
// cmd/ipi-local-checkout-v2/testdata/v3_03_keplr_sign_doc.json (V3-03-1).
const vector = {
  buyer: "ipi1t6vyv8gya4agm8zll7h6n8yanqrafprh83jxsw",
  merchant_address: "ipi1k25nyds8fl2df87qfvkgsst5j5szyq4v04se80",
  merchant_id: "merchant-ipi-demo",
  terminal_id: "ipi-terminal-development-001",
  terminal_key_id: "terminal-key-1d327b42e4b2bb21",
  chain_id: "ipi-testnet-1",
  checkout_id: "checkout-v3-03-keplr-probe",
  request_id: "request-v3-03-keplr-probe",
  request_hash: "7122d2fe1821e77f84357fe00fe75af42e0d65de2a6bfca98d0a2732f4c879a9",
  created_at_ms: 1784997000000, expires_at_ms: 1784997300000,
  denomination: "aipi", total_amount: "3500000000000000000",
  products: [{
    product_id: "IPI-V3-02-PRODUCT-001", tag_uid: "049A198A142290", quantity: 1,
    unit_price: "3500000000000000000", line_total: "3500000000000000000",
    expected_owner: "ipi1k25nyds8fl2df87qfvkgsst5j5szyq4v04se80",
  }],
  nonce: "664819d7f1e37254191127c887ea2624fc7a08bad2a57df08dd5b6f5ad97e42a",
  ipi_card_commitment: "4396f2c8eb924255eb0e78fb852bda2b74c551fc1e24d19643f90af005f7a0d0",
  card_verification_config_id: "development-sdm-config-v1",
  card_proof_identity: "69c4327349aef1bb9cccfc94f18df01f5d98ebe519ac1fbc4fcde961734a93d1",
  card_read_counter: 11,
  terminal_signature: "c8c9644b1e53b12a0ac14d2aae5ee88396111f7fa67ef166feddb1e3e32a1e3f56cdf636c2c85c78eed24c4f01507471d71870fa500c96e4f145b3cb2e3ffa3c",
};
const json = JSON.stringify(vector);
const qr = "IPIQR3:" + Buffer.from(json).toString("base64url");
const { buyer, merchant_id, merchant_address, terminal_id, terminal_key_id, checkout_id, total_amount, denomination, ipi_card_commitment } = vector;
const { product_id, tag_uid } = vector.products[0];
const terminal = {
  merchant_id, merchant_address, terminal_id, terminal_key_id, active: true,
  terminal_public_key: "02b9a7ad365df9339a5d97dbffd156d381399f2ca1142f7df9ecd36dfd0e4047cb",
};
const product = { product_id, tag_uid, current_owner: merchant_address, active: true, transferable: true };
const root = ENDPOINTS.rest + "/ipi/checkout/v1";
const replay = ["checkout_id", "request_id", "request_hash", "nonce", "card_proof_identity"] as const;
const paths = [
  `${root}/merchants/${merchant_id}/terminals/${terminal_id}`,
  ...replay.map(field => `${root}/replay/${field}/${vector[field]}`),
  `${root}/products/${product_id}/owner`,
];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(vector.created_at_ms);
  get.mockReset().mockImplementation(async path => {
    if (path === paths[0]) return { terminal };
    if (path === paths.at(-1)) return { product };
    if (paths.includes(path)) return { used: false };
    throw new Error("Unexpected request");
  });
});
afterEach(() => { vi.useRealTimers(); });

describe("native Checkout V2", () => {
  it("verifies the Go terminal signature and reproduces the exact message and TxBody", async () => {
    const r = decodeCheckout(qr, buyer);
    expect(r).toEqual({ ...vector, card_read_counter: "11" });
    expect(decodeCheckout(JSON.stringify(vector, null, 2), buyer)).toEqual(r);
    await verifyCheckout(r, buyer);
    expect(get.mock.calls).toEqual(paths.map(path => [path]));
    const msg = checkoutMessage(r);
    expect(msg.typeUrl).toBe("/ipi.checkout.v1.MsgExecuteCheckoutV2");
    const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
    expect(digest(msg.value)).toBe("f868173340d7bf7431e554ac421e3c10b5d3dcdfdc396de7b73488daf148d480");
    const body = TxBody.fromPartial({ messages: [msg], memo: "IPI V3-03 simulation-only signing probe; never broadcast" });
    expect(digest(TxBody.encode(body).finish())).toBe("4452b8894d5082d5b14fc216c035c5895436628f953505a9176c0775bfb323c2");
  });

  it("matches the Go codec for an unsigned mutation with a uint64 counter and UTF-8 product sorting", () => {
    // Computed with types.V2RequestHash and MsgExecuteCheckoutV2.Marshal.
    // The original terminal signature is retained only for codec comparison.
    const p = vector.products[0];
    const text = JSON.stringify({
      ...vector, total_amount: "3500000000000000001", request_hash: "9b9bf1e837ea0e958f63aff4ae40857780d8ea64443bd23b6cf665eee789e4a1",
      products: [{ ...p, product_id: "😀&<>" }, { ...p, product_id: "\uE000", tag_uid: "ABCD", unit_price: "1", line_total: "1" }],
    }).replace('"card_read_counter":11', '"card_read_counter":18446744073709551615');
    const r = decodeCheckout(text, buyer);
    expect(r.card_read_counter).toBe("18446744073709551615");
    expect(createHash("sha256").update(checkoutMessage(r).value).digest("hex"))
      .toBe("75ecdff43c4a4d06b659d814ffb0103294db6eac6ee0400bad6bb2e55ba8166f");
  });

  it("rejects ambiguous JSON, malformed QR data and invalid native terms before network access", () => {
    const p = vector.products[0];
    const malformed = [
      null, vector, "https://example.invalid", qr + "=", "IPIQR3:_w", " ".repeat(200000) + qr,
      json.replace("{", '{"buyer":"ignored",'), json.replace('"quantity":1', '"quantity":1.00000000000000001'),
      json.replace('"quantity":1', '"quantity":2,"quanti\\u0074y":1'),
      ...[
        { terminal_public_key: terminal.terminal_public_key }, { merchant_address: buyer }, { merchant_id: ".." },
        { terminal_id: "foo/bar" }, { checkout_id: "a\u202eb" }, { request_id: "tampered" },
        { nonce: "f".repeat(64) }, { chain_id: "other" }, { denomination: "IPI" }, { total_amount: "01" },
        { total_amount: (1n << 256n).toString() }, { total_amount: "3500000000000000001" },
        { card_read_counter: 0 }, { card_read_counter: "18446744073709551616" },
        { expires_at_ms: vector.created_at_ms + 900_001 }, { expires_at_ms: vector.created_at_ms + 299_999 },
        { products: [] }, { products: [p, p] }, { products: Array(33).fill(p) },
        ...[{ quantity: 2 }, { unit_price: "0" }, { tag_uid: "abcd" }, { expected_owner: buyer }, { title: "extra" }]
          .map(change => ({ products: [{ ...p, ...change }] })),
      ].map(change => JSON.stringify({ ...vector, ...change })),
    ];
    for (const raw of malformed) expect(() => decodeCheckout(raw, buyer)).toThrow();
    expect(() => decodeCheckout(json, merchant_address)).toThrow(/buyer/);
    expect(get).not.toHaveBeenCalled();
  });

  it("checks freshness at decoding, after network I/O and at signing", async () => {
    const r = decodeCheckout(json, buyer);
    vi.setSystemTime(r.created_at_ms - 30_001);
    expect(() => decodeCheckout(json, buyer)).toThrow(/validity/);
    vi.setSystemTime(r.created_at_ms);
    const pending = verifyCheckout(r, buyer);
    vi.setSystemTime(r.expires_at_ms);
    await expect(pending).rejects.toThrow(/expired/);
    expect(() => checkoutMessage(r)).toThrow(/expired/);
  });

  it("rejects unregistered keys, revoked terminals, invalid signatures and high-S counterparts", async () => {
    const r = decodeCheckout(json, buyer);
    for (const change of [{ active: false }, { terminal_id: "different" }, { merchant_address: buyer },
      { terminal_key_id: "replaced" }, { terminal_public_key: "03" + "00".repeat(32) }]) {
      get.mockResolvedValueOnce({ terminal: { ...terminal, ...change } });
      await expect(verifyCheckout(r, buyer)).rejects.toThrow(/terminal/);
    }
    const n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
    const highS = (n - BigInt("0x" + r.terminal_signature.slice(64))).toString(16);
    for (const sig of ["00".repeat(64), r.terminal_signature.slice(0, 64) + highS]) {
      await expect(verifyCheckout(decodeCheckout(json.replace(r.terminal_signature, sig), buyer), buyer)).rejects.toThrow(/signature/);
    }
    expect(get.mock.calls.every(([url]) => url === paths[0])).toBe(true);
  });

  it("fails closed on each replay key, missing data or product ownership changes", async () => {
    const r = decodeCheckout(json, buyer);
    for (const path of paths.slice(1, -1)) {
      get.mockImplementation(async url => url === paths[0] ? { terminal } : { used: url === path });
      await expect(verifyCheckout(r, buyer)).rejects.toThrow(/already used/);
    }
    get.mockResolvedValueOnce({ terminal }).mockResolvedValue({});
    await expect(verifyCheckout(r, buyer)).rejects.toThrow(/unavailable/);
    for (const change of [{ active: false }, { transferable: false }, { tag_uid: "AA" }, { product_id: "other" }, { current_owner: buyer }]) {
      get.mockImplementation(async url => url === paths[0] ? { terminal } :
        url === paths.at(-1) ? { product: { ...product, ...change } } : { used: false });
      await expect(verifyCheckout(r, buyer)).rejects.toThrow(/product/);
    }
  });
});

describe("native settlement", () => {
  const common = { checkout_id, amount: total_amount, denomination };
  const makeEvent = (type: string, values: Record<string, string>) => ({
    type, attributes: Object.entries(values).map(([key, value]) => ({ key, value })),
  });
  const settled = makeEvent("ipi_checkout_settled", {
    ...common, buyer, merchant: merchant_address, item_count: "1", terminal_key_id, ipi_card_commitment, card_read_counter: "11",
  });
  const paid = makeEvent("ipi_payment_transferred", { ...common, payer: buyer, recipient: merchant_address });
  const transferred = makeEvent("ipi_product_ownership_transferred", { checkout_id, product_id, previous_owner: merchant_address, new_owner: buyer });
  const events = [settled, paid, transferred];
  it("checks each transfer, each party and all amounts in plain and base64 Cosmos attributes", () => {
    const r = decodeCheckout(json, buyer);
    const base64 = (s: string) => Buffer.from(s).toString("base64");
    const encoded = events.map(({ type, attributes }) => ({
      type, attributes: attributes.map(({ key, value }) => ({ key: base64(key), value: base64(value) })),
    }));
    verifyCheckoutReceipt(r, [{ type: "coin_spent" }, ...events]);
    verifyCheckoutReceipt(r, encoded);
    for (const e of events) {
      expect(() => verifyCheckoutReceipt(r, events.filter(other => other !== e))).toThrow(/incomplete/);
      expect(() => verifyCheckoutReceipt(r, [...events, e])).toThrow(/mismatch/);
      for (const attr of e.attributes) {
        const bad = { ...e, attributes: e.attributes.map(a => a === attr ? { ...a, value: "different" } : a) };
        expect(() => verifyCheckoutReceipt(r, events.map(other => other === e ? bad : other))).toThrow(/mismatch/);
      }
    }
    const duplicate = { ...paid, attributes: [...paid.attributes, paid.attributes[0]] };
    expect(() => verifyCheckoutReceipt(r, [settled, duplicate, transferred])).toThrow(/duplicate/);
    const mixed = { ...encoded[1], attributes: [...encoded[1].attributes, paid.attributes[0]] };
    expect(() => verifyCheckoutReceipt(r, [settled, mixed, transferred])).toThrow(/mixed/);
  });

  it("requires the same immutable SETTLED record and block even when the request has since expired", async () => {
    const r = decodeCheckout(json, buyer);
    const checkout = {
      checkout_id, merchant_id, merchant: merchant_address, buyer, terminal_id, terminal_key_id, total_amount, denomination,
      ipi_card_commitment, card_read_counter: "11", card_proof_identity: r.card_proof_identity,
      card_verification_config_id: r.card_verification_config_id, request_id: r.request_id, request_hash: r.request_hash,
      nonce: r.nonce, chain_id: r.chain_id, protocol_version: 2, status: "SETTLED", product_ids: [product_id],
      settled_at_height: "77", settled_at_ms: String(r.created_at_ms),
      item_commitment: "6a1a6b929dd9de711f4d2ad04926799f3158ec5b8641ad322083bb5f3baba74e",
    };
    vi.setSystemTime(r.expires_at_ms + 900_000);
    get.mockResolvedValueOnce({ checkout });
    await verifyCheckoutSettlement(r, "77");
    expect(get).toHaveBeenCalledWith(`${root}/checkouts/${checkout_id}`);
    for (const ms of [r.created_at_ms - 30_000, r.expires_at_ms + 30_000]) {
      get.mockResolvedValueOnce({ checkout: { ...checkout, settled_at_ms: ms } });
      await verifyCheckoutSettlement(r, "77");
    }
    for (const ms of [r.created_at_ms - 30_001, r.expires_at_ms + 30_001]) {
      get.mockResolvedValueOnce({ checkout: { ...checkout, settled_at_ms: ms } });
      await expect(verifyCheckoutSettlement(r, "77")).rejects.toThrow(/differs/);
    }
    for (const field of Object.keys(checkout)) {
      get.mockResolvedValueOnce({ checkout: { ...checkout, [field]: "different" } });
      await expect(verifyCheckoutSettlement(r, "77")).rejects.toThrow();
    }
    get.mockRejectedValueOnce(new Error("HTTP 404"));
    await expect(verifyCheckoutSettlement(r, "77")).rejects.toThrow(/404/);
  });
});
