import { bech32 } from "@scure/base";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHAIN, ENDPOINTS } from "./config.js";
import { incomingPayments, parseIncoming } from "./incoming.js";
import { fetchJson } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
const request = vi.mocked(fetchJson);
const address = (byte: number, length = 20) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(length, byte)));
const recipient = address(1);
const sender = address(2);
const relay = address(3, 32);
const txhash = "ab".repeat(32);
const txHash = txhash.toUpperCase();
const timestamp = "2024-02-29T23:59:59.123456789Z";
const height = "9223372036854775807";
function transfer(amount = "1aipi", from: string = sender, to: string = recipient) {
  const attributes = Object.entries({ recipient: to, sender: from, amount }).map(([key, value]) => ({ key, value }));
  return { type: "transfer", attributes };
}
const tx = { code: 0, timestamp, txhash, height, events: [transfer()] };
const parse = (events: unknown[]) => parseIncoming({ tx_responses: [{ ...tx, events }] }, recipient, 1).payments;

describe("incoming IPI transfer events", () => {
  it("preserves individual transfers and exact integer amounts while deduplicating transaction hashes", () => {
    const events = [transfer(), transfer("9other,9007199254740993aipi", relay)];
    const result = parseIncoming({ tx_responses: [{ ...tx, code: "0", events }, { ...tx, txhash: txHash }] }, recipient, 1);
    expect(result).toEqual({ page: 1, more: false, payments: [
      { txHash, timestamp, height, sender, recipient, amount: "1" },
      { txHash, timestamp, height, sender: relay, recipient, amount: "9007199254740993" },
    ] });
  });

  it("requires a successful included transaction, a canonical positive int64 height and a complete timestamp", () => {
    const invalid = [
      ...[null, undefined, "00", false, 1, 21].map(code => ({ code })),
      ...["0", "-1", "01", "9223372036854775808", 1, null].map(height => ({ height })),
      ...["", "1", "2024-02-29", "2023-02-29T00:00:00Z", "2024-02-30T00:00:00Z",
        "2024-01-01T10:00:00", "2024-01-01T24:00:00Z", "2024-01-01T00:00:00+90:00"].map(timestamp => ({ timestamp })),
      { txhash: [txhash] }, { txhash: txhash.slice(1) }, { txhash: "x".repeat(64) }, { events: {} },
    ];
    for (const fields of invalid) {
      expect(parseIncoming({ tx_responses: [{ ...tx, ...fields }] }, recipient, 1).payments).toEqual([]);
    }
    for (const time of ["2026-01-01T12:30:45Z", "2026-01-01T12:30:45.123+01:00"]) {
      const { payments } = parseIncoming({ tx_responses: [{ ...tx, timestamp: time }] }, recipient, 1);
      expect(payments[0].timestamp).toBe(time);
    }
  });

  it("ignores unrelated events, self payments, invalid senders and ambiguous attributes", () => {
    const event = transfer();
    expect(parse([
      null, { ...event, type: "coin_received" }, transfer("1aipi", sender, relay),
      transfer("1aipi", recipient.toUpperCase()), transfer("1aipi", "bad"),
      { ...event, attributes: [...event.attributes, event.attributes[1]] },
      { ...event, attributes: [...event.attributes, null] },
      { ...event, attributes: [...event.attributes, { key: "extra", value: 9 }] },
      { ...event, attributes: event.attributes.slice(0, 2) },
      { ...event, attributes: [...event.attributes, ...Array.from({ length: 62 }, (_, n) => ({ key: String(n), value: "" }))] },
    ])).toEqual([]);
  });

  it("rejects fractional, duplicate, malformed and unbounded coin lists", () => {
    const invalid = ["0aipi", "01aipi", "-1aipi", "1.1aipi", "1e9aipi", "1AIPI", "1aipi,1aipi",
      "1aipi,0other", "1aipi,", "1aipi, 2usd", "1aipi,2x", "1other", "1".repeat(79) + "aipi", "1other,".repeat(100) + "1aipi"];
    expect(parse(invalid.map(amount => transfer(amount)))).toEqual([]);
  });

  it("bounds the page and the number of visible payments", () => {
    for (const payload of [null, [], {}, { tx_responses: {} }, { tx_responses: Array(11).fill(tx) }]) {
      expect(() => parseIncoming(payload, recipient, 1)).toThrow(/indexed transfers/);
    }
    expect(parse(Array(200).fill(transfer()))).toHaveLength(200);
    expect(() => parse(Array(201).fill(transfer()))).toThrow(/Too many/);
  });

  it("uses indexed totals or a full page as a fallback and stops at page 100", () => {
    const full = { tx_responses: Array(10).fill(tx) };
    expect(parseIncoming(full, recipient, 1).more).toBe(true);
    expect(parseIncoming({ ...full, total: "20" }, recipient, 2).more).toBe(false);
    expect(parseIncoming({ ...full, total: "1001" }, recipient, 100).more).toBe(false);
    expect(parseIncoming({ tx_responses: [], total: "21" }, recipient, 2).more).toBe(true);
  });
});

describe("indexed incoming transfer lookup", () => {
  beforeEach(() => { request.mockReset(); });

  it("checks the selected REST network before querying the normalized recipient in descending order", async () => {
    request.mockResolvedValueOnce({ default_node_info: { network: CHAIN.cosmosChainId } })
      .mockResolvedValueOnce({ tx_responses: [tx], total: "25" });
    const result = await incomingPayments(recipient.toUpperCase(), 2);
    expect(result).toMatchObject({ page: 2, more: true, payments: [{ txHash, recipient, amount: "1" }] });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]).toEqual([ENDPOINTS.rest + "/cosmos/base/tendermint/v1beta1/node_info"]);
    const [url, init] = request.mock.calls[1];
    expect(init).toBeUndefined();
    expect(url.split("?")[0]).toBe(ENDPOINTS.rest + "/cosmos/tx/v1beta1/txs");
    expect(Object.fromEntries(new URL(url).searchParams)).toEqual({
      query: "transfer.recipient='" + recipient + "'", order_by: "ORDER_BY_DESC", page: "2", limit: "10",
    });
  });

  it("rejects invalid addresses and pages before any request", async () => {
    for (const page of [null, false, undefined, "1", 0, -1, 1.5, 101, Number.NaN]) {
      await expect(incomingPayments(recipient, page)).rejects.toThrow(/page/);
    }
    await expect(incomingPayments(recipient + "'", 1)).rejects.toThrow(/address/);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps the recipient out of requests on a mismatched or unidentifiable network", async () => {
    for (const info of [null, {}, { default_node_info: { network: "other" } }]) {
      request.mockResolvedValueOnce(info);
      await expect(incomingPayments(recipient, 1)).rejects.toThrow(/network/);
    }
    expect(request).toHaveBeenCalledTimes(3);
    expect(request.mock.calls.every(([url]) => url.endsWith("/node_info"))).toBe(true);
  });
});
