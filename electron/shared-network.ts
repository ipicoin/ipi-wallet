import { decide } from "@ipi/rom";
import { roster } from "./roster.js";
import { bech32 } from "@scure/base";
import { sharedRelease } from "./shared-release.js";
import { validateIpiAddress } from "./addresses.js";
import {
  type Deployment, deployment, inventory, nftRest, ownedPage, pageOrder, readManifest, record,
  tokenId, verifyCode, verifyDigital, verifyInstance,
} from "./nft-inventory.js";
import type { ItemEvent, SharedEntry, SharedInventory, SharedItem, SharedListing, SharedPage, SharedStatus } from "./shared-types.js";

export type SharedProfile = {
  digital: Deployment;
  physical: Deployment | null;
  codeId: string;
  wasmSha256: string;
  vault: string | null;
};

export function address(raw: unknown, size?: 20 | 32): string {
  const valid = validateIpiAddress(raw);
  if (valid !== raw || (size && bech32.decodeToBytes(valid).bytes.length !== size)) throw new Error("Wrong IPI address type");
  return valid;
}

export function uint(raw: unknown, bits = 64, zero = false): string {
  if (typeof raw !== "string" || !/^(0|[1-9][0-9]{0,77})$/.test(raw) || (!zero && raw === "0") ||
      BigInt(raw) >= 1n << BigInt(bits)) throw new Error("Invalid unsigned value");
  return raw;
}

// Wallet operators supply the reviewed deployment explicitly. Never infer a V2 code from the old testnet.
export async function readSharedProfile(file: string): Promise<SharedProfile> {
  const raw = await readManifest(file, null);
  if (!raw) throw new Error("A shared deployment is required");
  const digital = deployment(raw);
  const physical = raw.physical == null ? null : deployment({ ...record(raw.physical), chainId: digital.chainId, rest: digital.rest });
  const codeId = uint(raw.vaultCodeId);
  const wasmSha256 = raw.vaultWasmSha256;
  if (typeof wasmSha256 !== "string") throw new Error("Invalid shared wallet deployment");
  inventory("profile", {
    vault: wasmSha256, vault_pin: sharedRelease.vault, digital: digital.wasmSha256, digital_pin: sharedRelease.digital,
    physical: physical?.wasmSha256 ?? null, physical_pin: sharedRelease.physical ?? null,
    vault_code: codeId, digital_code: digital.codeId, physical_code: physical?.codeId ?? null,
    same_collection: physical?.collection === digital.collection,
  });
  return { digital, physical, codeId, wasmSha256, vault: raw.vault == null ? null : address(raw.vault, 32) };
}

function listing(raw: unknown, id: string): SharedListing {
  const row = record(raw);
  if (row.token_id !== id) throw new Error("Unexpected listing");
  return { seller: address(row.seller), listingId: uint(row.listing_id), price: uint(row.price, 128), expiresHeight: uint(row.expires_height) };
}

function purchase(raw: unknown) {
  if (raw === null) return null;
  const row = record(raw);
  return {
    listingId: uint(row.listing_id),
    receipt: { controller: address(row.controller, 20), price: uint(row.price, 128), height: uint(row.height) },
  };
}

type Movement = { entry: ItemEvent; listingId: string | null };

// Match attributes on one event. An indexed transaction can involve several
// contracts and tokens, or move this token more than once.
function movements(txs: unknown[], collection: string, id: string) {
  const events: { attrs: Map<string, string>; height: string; timestamp: string; txHash: string }[] = [];
  const heights: string[] = [];
  for (const raw of txs) {
    const tx = record(raw);
    if (uint(typeof tx.code === "number" ? String(tx.code) : tx.code, 32, true) !== "0") continue;
    const height = uint(tx.height);
    if (!Array.isArray(tx.events) ||
        typeof tx.txhash !== "string" || !/^[0-9a-f]{64}$/i.test(tx.txhash) ||
        typeof tx.timestamp !== "string" || !Number.isFinite(Date.parse(tx.timestamp))) {
      throw new Error("Invalid NFT transaction");
    }
    heights.push(height);
    const txHash = tx.txhash.toUpperCase(), timestamp = new Date(tx.timestamp).toISOString();
    for (const event of tx.events.slice().reverse()) {
      if (event?.type !== "wasm") continue;
      if (!Array.isArray(event.attributes) || event.attributes.length > 64) throw new Error("Invalid NFT event");
      const attrs = new Map<string, string>();
      for (const row of event.attributes) {
        if (typeof row?.key !== "string" || typeof row.value !== "string" || attrs.has(row.key)) throw new Error("Ambiguous NFT event");
        attrs.set(row.key, row.value);
      }
      if (attrs.get("_contract_address") !== collection || attrs.get("token_id") !== id) continue;
      events.push({ attrs, height, timestamp, txHash });
    }
  }
  const { slots } = inventory("events", {
    heights, actions: events.map(({ attrs }) => {
      const action = attrs.get("action") ?? "";
      return /^[a-z_]{1,32}$/.test(action) ? action : "";
    }),
    prices: events.map(e => e.attrs.has("price_aipi")), listings: events.map(e => e.attrs.has("listing_id")),
  });
  return slots.map((slot): Movement => {
    const { attrs, height, timestamp, txHash } = events[slot];
    const mint = attrs.get("action") === "mint";
    const sender = address(attrs.get(mint ? "minter" : "sender"));
    const recipient = address(attrs.get(mint ? "owner" : "recipient"));
    const price = attrs.has("price_aipi") ? uint(attrs.get("price_aipi"), 128) : null;
    const listingId = attrs.has("listing_id") ? uint(attrs.get("listing_id")) : null;
    return { listingId, entry: { price, sender, recipient, height, txHash, timestamp, ...(mint ? { mint } : {}) } };
  });
}

// A movement and a purchase can describe different acquisitions of the same item.
function acquisition(latest: Movement | undefined, owner: string, last: ReturnType<typeof purchase> | undefined, offer: SharedListing | null) {
  const entry = latest?.entry;
  const result = inventory("acquisition", {
    received: entry?.recipient === owner, sent: entry?.sender === owner, mint: !!entry?.mint,
    height: entry?.height ?? null, price: entry?.price ?? null, listing: latest?.listingId ?? null,
    vault: last !== undefined, last_height: last?.receipt.height ?? null, last_price: last?.receipt.price ?? null,
    last_listing: last?.listingId ?? null, seller_matches: !offer || offer.seller === owner,
  });
  return result.route ? { origin: result.route as SharedItem["origin"], acquisition: entry! } : { acquisition: null };
}

const wasm = "/cosmwasm/wasm/v1";
const codeLimit = 4 * 1024 * 1024;

// One short-lived REST context per operation. The configured REST node remains trusted for state.
export class SharedNetwork {
  readonly rest: ReturnType<typeof nftRest>;
  constructor(readonly profile: SharedProfile, readonly current: () => void) {
    this.rest = nftRest(profile.digital);
  }

  async verify() {
    const { digital, physical, codeId } = this.profile;
    const { get, query } = this.rest;
    const [_, code, block, sync] = await Promise.all([
      verifyDigital(digital, this.rest), get(wasm + "/code/" + codeId, codeLimit),
      get("/cosmos/base/tendermint/v1beta1/blocks/latest", codeLimit),
      get("/cosmos/base/tendermint/v1beta1/syncing"),
      physical && Promise.all([
        get(wasm + "/contract/" + physical.collection),
        get(wasm + "/code/" + physical.codeId, codeLimit),
        query({ protocol: {} }, physical.collection),
      ]).then(([info, bytes, protocol]) => {
        verifyInstance(info, physical);
        verifyCode(bytes, physical);
        inventory("physical", { network: protocol.chain_id === digital.chainId, protocol: protocol.proof_protocol,
          version: protocol.version, contract: protocol.contract });
      }),
    ]);
    verifyCode(code, this.profile);
    const header = record(record(block.sdk_block ?? block.block).header);
    inventory("finance", { network: header.chain_id === digital.chainId, synced: sync.syncing === false });
    this.current();
    return uint(header.height);
  }

  async verifyVault(vault: string) {
    const { codeId, wasmSha256, digital, physical } = this.profile;
    address(vault, 32);
    const info = await this.rest.get(wasm + "/contract/" + vault);
    verifyInstance(info, { ...digital, codeId, wasmSha256, collection: vault });
    const cfg = await this.rest.query({ config: {} }, vault);
    const members = typeof cfg.member_count === "number" && Number.isSafeInteger(cfg.member_count) && cfg.member_count > 0 ? cfg.member_count : 0;
    inventory("vault", { network: cfg.chain_id === digital.chainId, version: cfg.version, denom: cfg.denom,
      digital: cfg.digital === digital.collection, physical: cfg.physical === (physical?.collection ?? null), members });
    return members;
  }

  async balance(owner: string) {
    const { balance } = await this.rest.get("/cosmos/bank/v1beta1/balances/" + address(owner) + "/by_denom?denom=aipi");
    const coin = balance === null ? null : record(balance);
    return inventory("balance", { denom: coin?.denom ?? null, amount: coin ? uint(coin.amount, 256, true) : null }).route;
  }

  async account(card: string) {
    let a = record((await this.rest.get("/cosmos/auth/v1beta1/accounts/" + address(card, 20))).account);
    if (a.base_account) a = record(a.base_account);
    if (a.address !== card) throw new Error("Unexpected signing account");
    return { number: BigInt(uint(a.account_number, 64, true)), sequence: BigInt(uint(a.sequence, 64, true)) };
  }

  async controllers(vault: string, key: "members" | "invitations") {
    const out: string[] = [];
    const { limit } = inventory("window", "controllers");
    for (;;) {
      const row = await this.rest.query({ [key]: { start_after: out.at(-1), limit } }, vault);
      const page = row[key];
      if (!Array.isArray(page) || page.length > limit) throw new Error("Invalid card list");
      const cards = page.map(item => address(record(item).address, 20));
      const { more } = pageOrder("controllers", cards, out.at(-1));
      out.push(...cards);
      if (!more) return out;
      this.current();
    }
  }

  async status(card: string, vault: string | null, height: string): Promise<SharedStatus> {
    const { digital, physical } = this.profile;
    const count = vault ? await this.verifyVault(vault) : 0;
    this.current();
    const [cardBalance, balance, members, invitations] = await Promise.all([
      this.balance(card), vault ? this.balance(vault) : "0",
      vault ? this.controllers(vault, "members") : [] as string[], vault ? this.controllers(vault, "invitations") : [] as string[],
    ]);
    this.current();
    const role = roster(members, invitations, card, !!vault, count);
    const budget = decide("vault-budgets", { create: "", standard: "", reserve: "", deposit: "", funded: false }, "budget", cardBalance);
    return { budget, card, vault, height, cardBalance, balance, role, members, invitations, chainId: digital.chainId,
      digital: digital.collection, physical: physical?.collection ?? null };
  }

  async member(card: string, vault: string) {
    await this.verifyVault(vault);
    this.current();
    const { member } = await this.rest.query({ member: { address: card } }, vault);
    inventory("access", { member: member ? record(member).address === card : null, invited: null, required: true });
    this.current();
  }

  async owner(id: string, collection?: string) {
    return address((await this.rest.query({ owner_of: { token_id: tokenId(id) } }, collection)).owner);
  }

  async listing(id: string) {
    const row = await this.rest.query({ listing: { token_id: tokenId(id) } });
    return row.listing === null ? null : listing(row.listing, id);
  }

  async page(card: string, vault: string, kind: SharedInventory, start?: string): Promise<SharedPage> {
    const cursor = start === undefined ? undefined : tokenId(start);
    await this.member(card, vault);
    const plan = inventory("route", { kind, objects: !!this.profile.physical });
    if (plan.route === "market") {
      const { limit } = inventory("window", "market");
      const row = await this.rest.query({ listings: { start_after: cursor, limit } });
      if (!Array.isArray(row.listings) || row.listings.length > limit) throw new Error("Invalid market response");
      const items = row.listings.map(raw => {
        const id = tokenId(record(raw).token_id);
        return { tokenId: id, listing: listing(raw, id), purchase: null };
      });
      const next = row.next_start_after === null ? null : tokenId(row.next_start_after);
      pageOrder("market", items.map(item => item.tokenId), cursor, next);
      const matches = await Promise.all(items.map(async item => await this.owner(item.tokenId) === item.listing.seller));
      inventory("ownership", { market: true, matches });
      this.current();
      return { items, next };
    }
    const d = plan.physical ? this.profile.physical! : this.profile.digital;
    const owner = plan.route === "card" ? card : vault;
    const page = await ownedPage(d, owner, cursor, this.current, msg => this.rest.query(msg, d.collection));
    const deadline = AbortSignal.timeout(2000);
    const items = await Promise.all(page.tokens.map(async id => {
      if (plan.physical) return { tokenId: id, listing: null, purchase: null };
      const [offer, last, latest] = await Promise.all([
        this.listing(id),
        plan.route === "vault" ? this.rest.query({ purchase: { token_id: id } }, vault).then(r => purchase(r.purchase)) : undefined,
        // Historical context is optional. A missing, slow or incomplete index
        // must never hide an item whose current owner was verified above.
        this.indexed(id, 1, deadline).then(r => r.entries[0]).catch(() => undefined),
      ]);
      return { tokenId: id, listing: offer, purchase: last?.receipt ?? null, ...acquisition(latest, owner, last, offer) };
    }));
    this.current();
    return { items, next: page.next };
  }

  private async indexed(id: string, page: number, deadline?: AbortSignal) {
    const collection = this.profile.digital.collection;
    const { limit } = inventory("window", deadline ? "lookup" : "transactions");
    const search = new URLSearchParams({
      query: "wasm._contract_address='" + collection + "' AND wasm.token_id='" + id + "'",
      order_by: "ORDER_BY_DESC", page: String(page), limit: String(limit),
    });
    const data = await this.rest.get("/cosmos/tx/v1beta1/txs?" + search, deadline ? 512 * 1024 : 2 * 1024 * 1024, deadline);
    if (!Array.isArray(data.tx_responses) || data.tx_responses.length > limit) throw new Error("Malformed NFT history");
    const entries = movements(data.tx_responses, collection, id);
    const { slots, more } = inventory("history", { page, limit, count: data.tx_responses.length,
      total: typeof data.total === "string" ? uint(data.total, 64, true) : null, mints: entries.map(row => !!row.entry.mint) });
    return { entries, slots, more };
  }

  async itemHistory(card: string, vault: string, token: string, page: number) {
    const id = tokenId(token);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw new Error("Invalid history page");
    await this.member(card, vault);
    const { entries, slots, more } = await this.indexed(id, page);
    this.current();
    return { entries: slots.map(slot => entries[slot].entry), more };
  }

  async history(card: string, vault: string, start?: string) {
    const cursor = start === undefined ? undefined : uint(start);
    await this.member(card, vault);
    return this.historyPage(vault, cursor);
  }

  // Called only after planShared checks membership and the target against a
  // fresh roster. History can attribute an open invite, never grant access.
  async checkInvitationCapacity(vault: string, card: string, members: string[], invitations: string[]) {
    let own = 0, others = 0;
    const check = () => inventory("invitations", { members: members.length, pending: invitations.length, own, others });
    const { more, limit } = check();
    if (!more) return limit;
    const unresolved = new Set(invitations);
    const active = new Set(members);
    const changed = "Invitation history changed. Refresh the wallet.";
    let cursor: string | undefined;
    // At most 300 entries under the same REST deadline as the fresh roster.
    // Visit newest first so a cancelled and reissued invite is counted once.
    for (let page = 0; page < 30; page++) {
      const { entries, next } = await this.historyPage(vault, cursor);
      for (const entry of entries) {
        if (cursor && BigInt(entry.id) + 1n !== BigInt(cursor)) throw new Error(changed);
        cursor = entry.id;
        if (entry.action === "remove_card") active.delete(address(entry.address, 20));
        if (!["invite_card", "accept_invitation", "cancel_invitation"].includes(entry.action)) continue;
        const target = address(entry.address, 20);
        if (!unresolved.delete(target)) continue;
        if (entry.action !== "invite_card" || !active.has(entry.controller)) throw new Error(changed);
        if (entry.controller === card) own++;
        else others++;
      }
      if (!check().more) return limit;
      if (!next) break;
    }
    throw new Error("Cannot verify this card's invitation limit from recent history. Refresh or cancel an invitation first.");
  }

  private async historyPage(vault: string, cursor?: string) {
    const { limit } = inventory("window", "history");
    const { entries } = await this.rest.query({ history: { start_after: cursor, limit } }, vault);
    if (!Array.isArray(entries) || entries.length > limit) throw new Error("Invalid wallet history");
    const rows = entries.map((raw): SharedEntry => {
      const row = record(raw);
      const id = uint(row.id);
      return { id, action: tokenId(row.action), height: uint(row.height), controller: address(row.controller, 20),
        tokenId: row.token_id == null ? null : tokenId(row.token_id),
        amount: row.amount == null ? null : uint(row.amount, 128, true), address: row.address == null ? null : address(row.address) };
    });
    this.current();
    const { slots, more } = inventory("entries", { cursor: cursor ?? null, ids: rows.map(row => row.id) });
    const displayed = slots.map(slot => rows[slot]);
    return { entries: displayed, next: more ? displayed.at(-1)!.id : null };
  }
}
