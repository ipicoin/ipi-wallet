import { bech32 } from "@scure/base";
import { expect, it, vi } from "vitest";
import { financeDigital, record } from "./nft-inventory.js";
import { SharedNetwork } from "./shared-network.js";

const address = (n: number, size = 20) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(size, n)));
const card = address(1), seller = address(2), vault = address(3, 32);
const digital = financeDigital.collection;
const receipt = { listing_id: "8", price: "100", height: "40", controller: card };
const base = { _contract_address: digital, token_id: "art:1" };
const transfer = { ...base, action: "transfer_nft", sender: seller, recipient: vault };
const sale = { ...transfer, listing_id: "8", price_aipi: "100" };
const mint = { ...base, action: "mint", minter: card, owner: card };

function tx(height: number, ...events: object[]) {
  return {
    code: 0, height: String(height), timestamp: "2026-12-24T05:30:25Z", txhash: "a".repeat(64),
    events: events.map(raw => ({
      type: "wasm", attributes: Object.entries(raw).map(([key, value]) => ({ key, value })),
    })),
  };
}

function fixture(txs: unknown[], purchase: typeof receipt | null = receipt, ids = ["art:1"]) {
  let valid = true;
  const net = new SharedNetwork({
    digital: financeDigital, physical: null, vault, codeId: "3", wasmSha256: "1".repeat(64),
  }, () => { if (!valid) throw new Error("Session changed"); });
  net.member = vi.fn(async () => {});
  const get = vi.fn(async (_url: string, _max?: number, _deadline?: AbortSignal) => ({ tx_responses: txs }));
  net.rest.get = get;
  const page = (kind: "digital" | "personal" = "digital") => {
    net.rest.query = async msg => {
      const owner = kind === "digital" ? vault : card;
      const request = record(msg);
      if (request.tokens) return { tokens: ids };
      if (request.owner_of) return { owner };
      if (request.listing) return { listing: null };
      if (request.purchase && kind === "digital") return { purchase };
      throw new Error("Unexpected query");
    };
    return net.page(card, vault, kind);
  };
  return { page, get, net, invalidate: () => { valid = false; } };
}

it("uses the last successful IPID movement and matches the vault receipt", async () => {
  const { page } = fixture([
    tx(42, { ...base, action: "list" }),
    { ...tx(41, transfer), code: 5 },
    tx(40, sale, { ...transfer, _contract_address: vault }, { ...transfer, token_id: "art:2" }),
  ]);
  expect((await page()).items[0].acquisition).toEqual({
    sender: seller, recipient: vault, height: "40", price: "100",
    txHash: "A".repeat(64), timestamp: "2026-12-24T05:30:25.000Z",
  });
});

it("keeps a personal purchase and a subsequent shared deposit distinct", async () => {
  const paid = tx(40, { ...sale, recipient: card });
  const personal = fixture([paid], null);
  expect((await personal.page("personal")).items[0]).toMatchObject({
    origin: "Purchased", purchase: null, acquisition: { recipient: card, price: "100", height: "40" },
  });
  const deposited = fixture([tx(41, { ...transfer, sender: card }), paid], null);
  expect((await deposited.page()).items[0]).toMatchObject({
    origin: "Received", purchase: null, acquisition: { recipient: vault, price: null, height: "41" },
  });
});

it("keeps an earlier vault purchase separate from a later return, including within one transaction", async () => {
  const sold = { ...sale, sender: vault, recipient: seller, listing_id: "9" };
  for (const txs of [[tx(42, transfer), tx(41, sold), tx(40, sale)], [tx(40, sale, sold, transfer)]]) {
    const item = (await fixture(txs).page()).items[0];
    expect(item.purchase).toEqual({ price: "100", height: "40", controller: card });
    expect(item.acquisition).toMatchObject({ price: null, recipient: vault, sender: seller });
  }
});

it("reports the initial minter and owner without attributing another account's work to the holder", async () => {
  const created = fixture([tx(35, mint)], null);
  expect((await created.page("personal")).items[0]).toMatchObject({
    origin: "Created", acquisition: { mint: true, sender: card, recipient: card, price: null },
  });
  const gifted = fixture([tx(35, { ...mint, minter: seller, owner: vault })], null);
  expect((await gifted.page()).items[0]).toMatchObject({
    origin: "Received", acquisition: { mint: true, sender: seller, recipient: vault, price: null },
  });
  expect((await gifted.net.itemHistory(card, vault, "art:1", 1)).entries).toEqual([]);
});

it("leaves uncertain origins unknown without losing the verified holding", async () => {
  const duplicate = tx(41, transfer);
  duplicate.events[0].attributes.push({ key: "recipient", value: vault });
  for (const txs of [
    [], [tx(39, transfer)], [tx(41, sale)], [tx(40, { ...sale, price_aipi: "99" })],
    [tx(40, { ...sale, listing_id: "9" })], [tx(41, { ...transfer, sender: vault })],
    [tx(41, { ...transfer, recipient: card }), tx(40, sale)], [duplicate, tx(40, sale)],
    [tx(41, { ...transfer, listing_id: "9" }), tx(40, sale)], [tx(40, sale), tx(41, transfer)],
    [tx(41, { ...transfer, price_aipi: "100" })], [tx(41, { ...transfer, action: "mint" })],
    Array(6).fill(tx(40, sale)),
  ]) {
    expect((await fixture(txs).page()).items[0]).toMatchObject({ tokenId: "art:1", acquisition: null });
  }
  expect((await fixture([tx(40, sale)], null).page()).items[0].acquisition).toBeNull();
});

it("bounds index queries to one small page per displayed token with a single deadline", async () => {
  const ids = Array.from({ length: 9 }, (_, i) => "art:" + (i + 1));
  const { page, get } = fixture([], null, ids);
  get.mockRejectedValue(new Error("Index offline"));
  const items = await page();
  expect(items.next).toBe("art:8");
  expect(items.items.map(i => i.acquisition)).toEqual(Array(8).fill(null));
  expect(get).toHaveBeenCalledTimes(8);
  const deadline = get.mock.calls[0][2];
  expect(deadline).toBeInstanceOf(AbortSignal);
  get.mock.calls.forEach(([url, max, signal], i) => {
    const query = new URL(url, "https://finance.invalid").searchParams;
    expect(query.get("query")).toBe("wasm._contract_address='" + digital + "' AND wasm.token_id='" + ids[i] + "'");
    expect(query.get("limit")).toBe("5");
    expect(query.get("page")).toBe("1");
    expect(query.get("order_by")).toBe("ORDER_BY_DESC");
    expect(max).toBe(512 * 1024);
    expect(signal).toBe(deadline);
  });
});

it("propagates a session change during a failed index lookup", async () => {
  const { page, get, invalidate } = fixture([]);
  get.mockImplementationOnce(async () => {
    invalidate();
    throw new Error("Index offline");
  });
  await expect(page()).rejects.toThrow("Session changed");
});
