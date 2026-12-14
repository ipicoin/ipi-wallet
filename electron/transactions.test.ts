import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import { broadcastAndConfirm, CardTransfers, type CardTransfer } from "./transactions.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));

const request = vi.mocked(fetchJson);
const url = `${ENDPOINTS.rest}/cosmos/tx/v1beta1/txs`;
const bytes = Buffer.from("synthetic signed transaction");
const hashOf = (value: Uint8Array) => createHash("sha256").update(value).digest("hex").toUpperCase();
const hash = hashOf(bytes);
const otherHash = hashOf(Buffer.from("another transaction"));
const review = { sender: "alice", recipient: "bob", amount: "9007199254740993", fee: "123" };
const reply = (fields: Record<string, unknown> = {}) => ({ tx_response: { txhash: hash.toLowerCase(), code: 0, ...fields } });
const pending = { state: "pending", txHash: hash, code: null, height: null };
const confirmed = { state: "confirmed", txHash: hash, code: 0, height: "19" };
const missing = new Error("HTTP 404");

function deferredResponse() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>(complete => { resolve = complete; });
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  request.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("personal card transfer history", () => {
  it("records the public review before POST and confirms after indexing without retaining private data", async () => {
    const ledger = new CardTransfers();
    const started = Date.now();
    const input = { ...review, signDoc: { private: true }, credentialSalt: "secret", txBytes: bytes };
    let atSubmission: unknown;
    request.mockImplementationOnce(async () => {
      atSubmission = ledger.list();
      return reply({ height: "0" });
    }).mockRejectedValueOnce(missing).mockResolvedValueOnce(reply({ height: "19", code: "0" }));
    const result = ledger.broadcast(bytes, hash, input);
    expect(atSubmission).toEqual([{ ...pending, ...review, createdAt: started }]);
    await vi.advanceTimersByTimeAsync(3000);
    const snapshot = await result;
    expect(snapshot).toEqual({ ...confirmed, ...review, createdAt: started });
    expect(request.mock.calls).toEqual([
      [url, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ tx_bytes: bytes.toString("base64"), mode: "BROADCAST_MODE_SYNC" }),
      }],
      [`${url}/${hash}`], [`${url}/${hash}`],
    ]);
    snapshot.state = "rejected";
    ledger.list()[0].height = "20";
    expect(await ledger.recheck(hash)).toEqual({ ...confirmed, ...review, createdAt: started });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("distinguishes rejection before inclusion from a failed included transaction", async () => {
    const ledger = new CardTransfers();
    request.mockResolvedValueOnce(reply({ code: "32", raw_log: "do not retain" }));
    expect(await ledger.broadcast(bytes, hash, review)).toMatchObject({ state: "rejected", code: 32, height: null });
    expect(JSON.stringify(ledger.list())).not.toContain("do not retain");
    expect(request).toHaveBeenCalledTimes(1);

    ledger.reset();
    request.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply({ code: 32, height: "672" }));
    const result = ledger.broadcast(bytes, hash, review);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toMatchObject({ state: "failed", code: 32, height: "672" });
    expect(await ledger.recheck(hash)).toMatchObject({ state: "failed" });
    expect(request).toHaveBeenCalledTimes(3);
  });

  it("recovers a lost POST result with GET only and coalesces overlapping checks", async () => {
    const ledger = new CardTransfers();
    request.mockRejectedValueOnce(new Error("timeout"))
      .mockRejectedValueOnce(missing)
      .mockResolvedValueOnce(reply({ height: "19" }));
    expect(await ledger.broadcast(bytes, hash, review)).toMatchObject(pending);
    expect(await ledger.broadcast(bytes, hash.toLowerCase(), review)).toMatchObject(pending);
    expect(await ledger.recheck(hash)).toMatchObject(pending);
    const [one, two] = await Promise.all([ledger.recheck(hash), ledger.recheck(hash.toLowerCase())]);
    expect(one).toMatchObject(confirmed);
    expect(two).toEqual(one);
    expect(request.mock.calls.slice(1)).toEqual([[`${url}/${hash}`], [`${url}/${hash}`]]);
  });

  it("returns pending after the polling deadline and can recover later", async () => {
    const ledger = new CardTransfers();
    request.mockResolvedValueOnce(reply()).mockRejectedValue(missing);
    const result = ledger.broadcast(bytes, hash, review);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await result).toMatchObject(pending);
    expect(request.mock.calls.filter(call => call[1]?.method === "POST")).toHaveLength(1);
    request.mockResolvedValueOnce(reply({ height: "19" }));
    expect(await ledger.recheck(hash)).toMatchObject(confirmed);
  });

  it("keeps ambiguous broadcast replies pending even when they claim rejection", async () => {
    for (const fields of [
      { txhash: otherHash, code: 42 }, { txhash: [hash], code: 42 }, { code: 42, height: "19" },
      { code: null }, { code: false }, { code: "001" }, { code: undefined }, { code: 1.1 },
    ]) {
      const ledger = new CardTransfers();
      request.mockResolvedValueOnce(reply(fields));
      expect(await ledger.broadcast(bytes, hash, review)).toMatchObject(pending);
    }
  });

  it("requires a matching hash, positive canonical int64 height and explicit uint32 result code", async () => {
    const ledger = new CardTransfers();
    request.mockRejectedValueOnce(new Error("timeout"));
    await ledger.broadcast(bytes, hash, review);
    for (const fields of [
      ...[otherHash, [hash], null, "", hash.slice(1)].map(txhash => ({ txhash, code: 6 })),
      ...[null, undefined, "", 1, "0", "01", "-1", "1.5", "9223372036854775808"].map(height => ({ height })),
      ...[null, undefined, "", false, [], -1, 0.1, "00", "0e1", "4294967296", 4294967296].map(code => ({ code })),
    ]) {
      request.mockResolvedValueOnce(reply({ height: "19", ...fields }));
      expect(await ledger.recheck(hash)).toMatchObject(pending);
    }
    request.mockResolvedValueOnce(reply({ height: "9223372036854775807", code: "4294967295" }));
    expect(await ledger.recheck(hash)).toMatchObject({ state: "failed", height: "9223372036854775807", code: 4294967295 });
  });

  it("never queries an unknown hash or submits mismatched bytes", async () => {
    const ledger = new CardTransfers();
    for (const value of [null, [], [hash], {}, 0, "", "../tx", hash, hash.toLowerCase()]) {
      await expect(ledger.recheck(value)).rejects.toThrow();
    }
    await expect(ledger.broadcast(bytes, otherHash, review)).rejects.toThrow(/hash/);
    await expect(ledger.broadcast(new Uint8Array(), hash, review)).rejects.toThrow(/hash/);
    expect(ledger.list()).toEqual([]);
    expect(request).not.toHaveBeenCalled();
  });

  it("keeps all 21 unresolved transfers searchable behind a 20-row page", async () => {
    const ledger = new CardTransfers();
    request.mockRejectedValue(missing);
    for (let i = 0; i < 21; i++) {
      const data = Buffer.of(i);
      await ledger.broadcast(data, hashOf(data), { ...review, amount: String(i + 1) });
    }
    const items = ledger.list();
    expect(items).toHaveLength(20);
    expect(items[0].txHash).toBe(hashOf(Buffer.of(20)));
    expect(items.at(-1)?.txHash).toBe(hashOf(Buffer.of(1)));
    const first = hashOf(Buffer.of(0));
    expect(ledger.list(1)).toMatchObject([{ txHash: first }]);
    expect(ledger.hasPendingMatch("bob", "1")).toBe(true);
    expect(await ledger.broadcast(Buffer.of(0), first, review)).toMatchObject({ state: "pending" });
    request.mockResolvedValueOnce(reply({ txhash: first, height: "19" }));
    expect(await ledger.recheck(first)).toMatchObject({ ...confirmed, txHash: first });
    expect(ledger.hasPendingMatch("bob", "1")).toBe(false);
    expect(request).toHaveBeenCalledTimes(22);
  });

  it("can stop after the durable write but before POST without submitting on restart", async () => {
    let saved: CardTransfer[] = [];
    const ledger = new CardTransfers([], rows => {
      saved = structuredClone(rows);
      throw new Error("interrupted");
    });
    await expect(ledger.broadcast(bytes, hash, review)).rejects.toThrow("interrupted");
    expect(request).not.toHaveBeenCalled();
    const restarted = new CardTransfers(saved);
    expect(restarted.list()).toMatchObject([{ ...pending, ...review }]);
    request.mockRejectedValueOnce(missing);
    expect(await restarted.recheck(hash)).toMatchObject(pending);
    expect(request.mock.calls).toEqual([[`${url}/${hash}`]]);
  });

  it("restores only read-only pending data after a lost reply and delayed indexing", async () => {
    let saved: CardTransfer[] = [];
    const persist = (rows: CardTransfer[]) => { saved = structuredClone(rows); };
    const ledger = new CardTransfers([], persist);
    let atPost: unknown;
    request.mockImplementationOnce(async () => {
      atPost = saved;
      throw new Error("timeout");
    }).mockRejectedValueOnce(missing).mockResolvedValueOnce(reply({ height: "19" }));
    const input = { ...review, credential: "secret", txBytes: bytes };
    await ledger.broadcast(bytes, hash, input);
    expect(atPost).toEqual([{ ...pending, ...review, createdAt: Date.now() }]);
    ledger.reset();
    const restarted = new CardTransfers(saved, persist);
    expect(await restarted.recheck(hash)).toMatchObject(pending);
    expect(saved).toHaveLength(1);
    expect(await restarted.recheck(hash)).toMatchObject(confirmed);
    expect(saved).toEqual([]);
    expect(request.mock.calls.slice(1)).toEqual([[`${url}/${hash}`], [`${url}/${hash}`]]);
  });

  it("evicts the oldest final entry before unresolved payments", async () => {
    const ledger = new CardTransfers();
    request.mockRejectedValue(missing);
    for (let i = 0; i < 21; i++) {
      const data = Buffer.of(i);
      if (i === 2 || i === 6) request.mockResolvedValueOnce(reply({ txhash: hashOf(data), code: 4 }));
      await ledger.broadcast(data, hashOf(data), review);
    }
    const items = ledger.list();
    expect(items).toHaveLength(20);
    expect(items.at(-1)).toMatchObject({ txHash: hashOf(Buffer.of(0)), state: "pending" });
    expect(items.filter(item => item.state === "rejected").map(item => item.txHash)).toEqual([hashOf(Buffer.of(6))]);
    await expect(ledger.recheck(hashOf(Buffer.of(2)))).rejects.toThrow(/Unknown/);
  });

  it("drops late POST and lookup replies after reset, including reuse of an identical hash", async () => {
    const ledger = new CardTransfers();
    const post = deferredResponse();
    request.mockReturnValueOnce(post.promise);
    const old = ledger.broadcast(bytes, hash, review);
    ledger.reset();
    post.resolve(reply({ code: 7 }));
    await expect(old).rejects.toThrow(/session changed/);
    expect(ledger.list()).toEqual([]);

    const lookup = deferredResponse();
    request.mockRejectedValueOnce(missing).mockReturnValueOnce(lookup.promise).mockRejectedValueOnce(missing);
    await ledger.broadcast(bytes, hash, review);
    const check = ledger.recheck(hash);
    ledger.reset();
    await ledger.broadcast(bytes, hash, review);
    lookup.resolve(reply({ height: "19" }));
    await expect(check).rejects.toThrow(/session changed/);
    expect(ledger.list()[0]).toMatchObject(pending);
  });

  it("stops automatic lookups when the session changes", async () => {
    const ledger = new CardTransfers();
    request.mockResolvedValueOnce(reply()).mockRejectedValue(missing);
    const result = ledger.broadcast(bytes, hash, review);
    await vi.advanceTimersByTimeAsync(1500);
    ledger.reset();
    const failure = expect(result).rejects.toThrow(/session changed/);
    await vi.advanceTimersByTimeAsync(60_000);
    await failure;
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("preserves confirmation when an earlier lookup finishes late", async () => {
    const ledger = new CardTransfers();
    const stale = deferredResponse();
    request.mockResolvedValueOnce(reply()).mockReturnValueOnce(stale.promise).mockResolvedValueOnce(reply({ height: "19" }));
    const result = ledger.broadcast(bytes, hash, review);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await ledger.recheck(hash)).toMatchObject(confirmed);
    stale.resolve(reply({ code: 32, height: "18" }));
    expect(await result).toMatchObject(confirmed);
  });
});

describe("Vault transaction confirmation", () => {
  it("returns verified inclusion events after an ambiguous POST without repeating submission", async () => {
    const events = [{ type: "wasm-ipi_payment_relay" }];
    request.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(reply({ events, height: "42" }));
    const result = broadcastAndConfirm(bytes, hash);
    await vi.advanceTimersByTimeAsync(1500);
    expect(await result).toEqual({ txHash: hash, events, height: "42" });
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[1]).toEqual([`${url}/${hash}`]);
  });

  it("reports an explicit rejection or failed receipt without forwarding remote logs", async () => {
    request.mockResolvedValueOnce(reply({ code: 3, raw_log: "sensitive network log" }));
    await expect(broadcastAndConfirm(bytes, hash)).rejects.toThrow(`Broadcast rejected transaction ${hash} (code 3)`);
    request.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply({ code: 4, height: "19" }));
    const failure = expect(broadcastAndConfirm(bytes, hash)).rejects.toThrow(/failed on-chain/);
    await vi.advanceTimersByTimeAsync(1500);
    await failure;
  });

  it("never treats a mismatched receipt or a missing code as success", async () => {
    for (const fields of [{ txhash: otherHash }, { code: undefined }, { height: null }]) {
      request.mockResolvedValueOnce(reply()).mockResolvedValueOnce(reply({ height: "19", ...fields }));
      const failure = expect(broadcastAndConfirm(bytes, hash)).rejects.toThrow(/unconfirmed/);
      await vi.advanceTimersByTimeAsync(1500);
      await failure;
    }
  });
});

describe("manual transfer lookup", () => {
  const coin = (amount: string) => [{ denom: "aipi", amount }];
  const send = { "@type": "/cosmos.bank.v1beta1.MsgSend", from_address: review.sender,
    to_address: review.recipient, amount: coin(review.amount) };
  const tx = { body: { messages: [send] }, auth_info: { fee: { amount: coin(review.fee) } } };
  const indexed = { ...reply({ height: "19" }), tx };

  it("reports public inclusion separately and never adds an unknown hash to history", async () => {
    const ledger = new CardTransfers();
    await expect(ledger.inspect("../tx")).rejects.toThrow(/hash/);
    request.mockResolvedValueOnce(indexed).mockRejectedValueOnce(missing);
    expect(await ledger.inspect(hash.toLowerCase())).toEqual({ txHash: hash, height: "19", code: 0, match: "none" });
    expect(await ledger.inspect(hash)).toEqual({ txHash: hash, height: null, code: null, match: "none" });
    expect(ledger.list()).toEqual([]);
    expect(request.mock.calls).toEqual([[`${url}/${hash}`], [`${url}/${hash}`]]);
  });

  it("checks the bank message and reviewed fee before claiming full agreement", async () => {
    const ledger = new CardTransfers();
    request.mockRejectedValue(missing);
    await ledger.broadcast(bytes, hash, review);
    expect(await ledger.inspect(hash)).toMatchObject({ height: null, match: "hash" });
    for (const changed of [
      { ...tx, body: { messages: [send, send] } },
      { ...tx, body: { messages: [{ ...send, to_address: "other" }] } },
      { ...tx, body: { messages: [{ ...send, amount: coin("1") }] } },
      { ...tx, auth_info: { fee: { amount: coin("0") } } },
    ]) {
      request.mockResolvedValueOnce({ ...indexed, tx: changed });
      expect(await ledger.inspect(hash)).toMatchObject({ height: "19", code: 0, match: "mismatch" });
      expect(ledger.list()[0]).toMatchObject(pending);
    }
    request.mockResolvedValueOnce(indexed);
    expect(await ledger.inspect(hash)).toMatchObject({ height: "19", code: 0, match: "verified" });
    expect(ledger.list()[0]).toMatchObject(confirmed);
    expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });
});
