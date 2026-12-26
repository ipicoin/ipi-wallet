import { bech32 } from "@scure/base";
import { sharedRelease } from "./shared-release.js";
import { validateIpiAddress } from "./addresses.js";
import {
  type Deployment, deployment, nftRest, ownedPage, readManifest, record,
  tokenId, verifyCode, verifyDigital, verifyInstance,
} from "./nft-inventory.js";
import type { ItemEvent, SharedEntry, SharedInventory, SharedListing, SharedPage, SharedStatus } from "./shared-types.js";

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
  if (wasmSha256 !== sharedRelease.vault || digital.wasmSha256 !== sharedRelease.digital ||
      (physical && physical.wasmSha256 !== sharedRelease.physical) ||
      codeId === digital.codeId || codeId === physical?.codeId || physical?.codeId === digital.codeId ||
      physical?.collection === digital.collection) {
    throw new Error("Invalid shared wallet deployment");
  }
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
  const found: Movement[] = [];
  let previous: bigint | undefined;
  for (const raw of txs) {
    const tx = record(raw);
    if (uint(typeof tx.code === "number" ? String(tx.code) : tx.code, 32, true) !== "0") continue;
    const height = uint(tx.height);
    if ((previous !== undefined && BigInt(height) > previous) || !Array.isArray(tx.events) ||
        typeof tx.txhash !== "string" || !/^[0-9a-f]{64}$/i.test(tx.txhash) ||
        typeof tx.timestamp !== "string" || !Number.isFinite(Date.parse(tx.timestamp))) {
      throw new Error("Invalid NFT transaction");
    }
    previous = BigInt(height);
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
      const action = attrs.get("action");
      const mint = action === "mint";
      if (!mint && action !== "transfer_nft" && action !== "send_nft") continue;
      const sender = address(attrs.get(mint ? "minter" : "sender"));
      const recipient = address(attrs.get(mint ? "owner" : "recipient"));
      // IPI Digital adds these two attributes together on a successful buy.
      const price = attrs.has("price_aipi") ? uint(attrs.get("price_aipi"), 128) : null;
      const listingId = attrs.has("listing_id") ? uint(attrs.get("listing_id")) : null;
      if ((listingId === null) !== (price === null) || (price !== null && action !== "transfer_nft")) {
        throw new Error("Invalid sale event");
      }
      found.push({ listingId, entry: { price, sender, recipient, height, txHash, timestamp, ...(mint ? { mint } : {}) } });
      if (found.length > 200) throw new Error("History page too large");
    }
  }
  return found;
}

// A vault remembers its last purchase after a sale or a later return. Only
// its newest indexed movement can describe how the current holding arrived.
function acquisition(latest: Movement | undefined, owner: string, last: ReturnType<typeof purchase> | undefined) {
  if (!latest || latest.entry.recipient !== owner) return null;
  const { entry, listingId } = latest;
  if (!entry.mint && entry.sender === owner) return null;
  if (last && (entry.mint || BigInt(last.receipt.height) > BigInt(entry.height))) return null;
  // Personal cards have no vault receipts. For vault sales require both sources.
  if (last !== undefined && entry.price !== null &&
      (!last || last.listingId !== listingId || last.receipt.height !== entry.height || last.receipt.price !== entry.price)) return null;
  return entry;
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
        if (protocol.chain_id !== digital.chainId || protocol.proof_protocol !== "ipi-nft-chip-v2" ||
            protocol.version !== "0.2.0" || protocol.contract !== "crates.io:ipi-nft") throw new Error("Wrong object protocol");
      }),
    ]);
    verifyCode(code, this.profile);
    const header = record(record(block.sdk_block ?? block.block).header);
    if (header.chain_id !== digital.chainId || sync.syncing !== false) throw new Error("Finance node is not synchronized");
    this.current();
    return uint(header.height);
  }

  async verifyVault(vault: string) {
    const { codeId, wasmSha256, digital, physical } = this.profile;
    address(vault, 32);
    const info = await this.rest.get(wasm + "/contract/" + vault);
    verifyInstance(info, { ...digital, codeId, wasmSha256, collection: vault });
    const cfg = await this.rest.query({ config: {} }, vault);
    if (cfg.version !== "2" || cfg.chain_id !== digital.chainId || cfg.denom !== "aipi" ||
        cfg.digital !== digital.collection || cfg.physical !== (physical?.collection ?? null) ||
        typeof cfg.member_count !== "number" || !Number.isSafeInteger(cfg.member_count) || cfg.member_count < 1) {
      throw new Error("Incompatible shared wallet");
    }
    return cfg.member_count;
  }

  async balance(owner: string) {
    const { balance } = await this.rest.get("/cosmos/bank/v1beta1/balances/" + address(owner) + "/by_denom?denom=aipi");
    if (balance === null) return "0";
    if (record(balance).denom !== "aipi") throw new Error("Wrong wallet currency");
    return uint(record(balance).amount, 256, true);
  }

  async account(card: string) {
    let a = record((await this.rest.get("/cosmos/auth/v1beta1/accounts/" + address(card, 20))).account);
    if (a.base_account) a = record(a.base_account);
    if (a.address !== card) throw new Error("Unexpected signing account");
    return { number: BigInt(uint(a.account_number, 64, true)), sequence: BigInt(uint(a.sequence, 64, true)) };
  }

  async controllers(vault: string, key: "members" | "invitations") {
    const out: string[] = [];
    for (;;) {
      const row = await this.rest.query({ [key]: { start_after: out.at(-1), limit: 100 } }, vault);
      const page = row[key];
      if (!Array.isArray(page) || page.length > 100) throw new Error("Invalid card list");
      for (const item of page) {
        const card = address(record(item).address, 20);
        if (card <= (out.at(-1) ?? "")) throw new Error("Invalid card order");
        out.push(card);
      }
      if (page.length < 100) return out;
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
    if (members.length !== count || invitations.some(c => members.includes(c))) throw new Error("Membership changed. Refresh the wallet.");
    const role = members.includes(card) ? "member" : invitations.includes(card) ? "invited" : "none";
    return { card, vault, height, cardBalance, balance, role, members, invitations, chainId: digital.chainId,
      digital: digital.collection, physical: physical?.collection ?? null };
  }

  async member(card: string, vault: string) {
    await this.verifyVault(vault);
    this.current();
    const { member } = await this.rest.query({ member: { address: card } }, vault);
    if (!member || record(member).address !== card) throw new Error("Card is not an active member");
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
    if (kind === "market") {
      const row = await this.rest.query({ listings: { start_after: cursor, limit: 8 } });
      if (!Array.isArray(row.listings) || row.listings.length > 8) throw new Error("Invalid market response");
      let previous = cursor ?? "";
      const items = row.listings.map(raw => {
        const id = tokenId(record(raw).token_id);
        if (id <= previous) throw new Error("Market order changed");
        previous = id;
        return { tokenId: id, listing: listing(raw, id), purchase: null };
      });
      const next = row.next_start_after === null ? null : tokenId(row.next_start_after);
      if (next && (next < previous || next <= (cursor ?? ""))) throw new Error("Market page did not advance");
      await Promise.all(items.map(async item => {
        if (await this.owner(item.tokenId) !== item.listing.seller) throw new Error("Seller changed");
      }));
      this.current();
      return { items, next };
    }
    if (!["digital", "personal", "physical", "personalPhysical"].includes(kind)) throw new Error("Unknown inventory");
    const physical = kind === "physical" || kind === "personalPhysical";
    const d = physical ? this.profile.physical : this.profile.digital;
    if (!d) throw new Error("Object collection is disabled");
    const owner = kind === "personal" || kind === "personalPhysical" ? card : vault;
    const page = await ownedPage(d, owner, cursor, this.current, msg => this.rest.query(msg, d.collection));
    const deadline = AbortSignal.timeout(2000);
    const items = await Promise.all(page.tokens.map(async id => {
      if (physical) return { tokenId: id, listing: null, purchase: null };
      const [offer, last, latest] = await Promise.all([
        this.listing(id),
        kind === "digital" ? this.rest.query({ purchase: { token_id: id } }, vault).then(r => purchase(r.purchase)) : undefined,
        // Historical context is optional. A missing, slow or incomplete index
        // must never hide an item whose current owner was verified above.
        this.indexed(id, 1, deadline).then(r => r.entries[0]).catch(() => undefined),
      ]);
      if (offer && offer.seller !== owner) throw new Error("Listing owner changed");
      return { tokenId: id, listing: offer, purchase: last?.receipt ?? null, acquisition: acquisition(latest, owner, last) };
    }));
    this.current();
    return { items, next: page.next };
  }

  private async indexed(id: string, page: number, deadline?: AbortSignal) {
    const collection = this.profile.digital.collection;
    const limit = deadline ? 5 : 10;
    const search = new URLSearchParams({
      query: "wasm._contract_address='" + collection + "' AND wasm.token_id='" + id + "'",
      order_by: "ORDER_BY_DESC", page: String(page), limit: String(limit),
    });
    const data = await this.rest.get("/cosmos/tx/v1beta1/txs?" + search, deadline ? 512 * 1024 : 2 * 1024 * 1024, deadline);
    if (!Array.isArray(data.tx_responses) || data.tx_responses.length > limit) throw new Error("Malformed NFT history");
    const entries = movements(data.tx_responses, collection, id);
    const more = page < 100 && (typeof data.total === "string" ? BigInt(uint(data.total, 64, true)) > BigInt(page * limit) : data.tx_responses.length === limit);
    return { entries, more };
  }

  async itemHistory(card: string, vault: string, token: string, page: number) {
    const id = tokenId(token);
    if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw new Error("Invalid history page");
    await this.member(card, vault);
    const { entries, more } = await this.indexed(id, page);
    this.current();
    return { entries: entries.map(row => row.entry).filter(entry => !entry.mint), more };
  }

  async history(card: string, vault: string, start?: string) {
    const cursor = start === undefined ? undefined : uint(start);
    await this.member(card, vault);
    const { entries } = await this.rest.query({ history: { start_after: cursor, limit: 11 } }, vault);
    if (!Array.isArray(entries) || entries.length > 11) throw new Error("Invalid wallet history");
    let previous = cursor;
    const rows = entries.map((raw): SharedEntry => {
      const row = record(raw);
      const id = uint(row.id);
      if (previous && BigInt(id) >= BigInt(previous)) throw new Error("Invalid history cursor");
      previous = id;
      return { id, action: tokenId(row.action), height: uint(row.height), controller: address(row.controller, 20),
        tokenId: row.token_id == null ? null : tokenId(row.token_id),
        amount: row.amount == null ? null : uint(row.amount, 128, true), address: row.address == null ? null : address(row.address) };
    });
    this.current();
    return { entries: rows.slice(0, 10), next: rows.length > 10 ? rows[9].id : null };
  }
}
