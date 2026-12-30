import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bech32 } from "@scure/base";
import { MsgExecuteContract, MsgInstantiateContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { afterEach, expect, it, vi } from "vitest";
import { cardFixture } from "./fixtures/card-ipc.js";
import type { SharedReview } from "./shared-types.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.doUnmock("./shared-release.js");
  vi.resetModules();
});

const account = (n: number, size = 32) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(size, n)));
const vault = account(1), digital = account(2), seller = account(3, 20), other = account(4, 20);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const code = Buffer.from("shared"), nft = Buffer.from("digital");
const chainId = "ipi-r1-finance-37905100-1";
const rest = "https://finance.invalid";
const buy = { kind: "buy", tokenId: "art:12", listingId: "8", price: "456" };
const invitees = (count: number) => Array.from({ length: count }, (_, n) => account(n + 10, 20)).sort();
const invite = { kind: "invite", address: account(230, 20) };
const invitation = (controller: string, address: string, action = "invite_card") => ({ controller, address, action });

async function setup(linked = true) {
  const { profile, invoke, signatures, credential, writeText } = cardFixture();
  const file = join(profile, "shared.json");
  writeFileSync(file, JSON.stringify({
    chainId, collection: digital, codeId: "2", wasmSha256: hash(nft), vaultCodeId: "3",
    vaultWasmSha256: hash(code), rest, vault: linked ? vault : null,
  }));
  vi.doMock("./shared-release.js", () => ({ sharedRelease: { digital: hash(nft), vault: hash(code) } }));
  vi.stubEnv("IPI_WALLET_SHARED_DEPLOYMENT", file);
  await import("./main.js");
  const { account: { address: card } } = await invoke("wallet:status") as { account: { address: string } };
  const state = {
    members: [card], invitations: [] as string[], sequence: "2", height: "105", network: chainId,
    admin: "", vaultAdmin: "", code, listingId: "8", price: "456", owners: new Map([["art:12",seller], ["old",card]]),
    missing: false, posts: [] as TxBody[], hash: "", drop: false, codeResult: 0, redirected: false,
    indexed: [] as unknown[],
    history: [] as ReturnType<typeof invitation>[], historyPages: 0,
  };
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    const { pathname: path, origin } = new URL(url);
    if (origin !== rest || options.redirect !== "error") state.redirected = true;
    const ok = (body: object) => Response.json(body);
    if (path.endsWith("node_info")) return ok({ default_node_info: { network: state.network } });
    if (path.endsWith("/blocks/latest")) return ok({ block: { header: { chain_id: chainId, height: state.height } } });
    if (path.endsWith("/syncing")) return ok({ syncing: false });
    if (path.endsWith("/accounts/" + card)) return ok({ account: { address: card, account_number: "25", sequence: state.sequence } });
    if (path.endsWith("/by_denom")) return ok({ balance: { denom: "aipi", amount: "3000000000000000000" } });
    if (path.includes("/code/")) {
      const id = path.split("/").at(-1)!;
      return ok({ code_info: { code_id: id, data_hash: hash(id === "2" ? nft : code) },
        data: (id === "2" ? nft : state.code).toString("base64") });
    }
    if (path.endsWith("/txs") && options.method === "POST") {
      const bytes = Buffer.from(JSON.parse(String(options.body)).tx_bytes, "base64");
      state.hash = hash(bytes).toUpperCase();
      state.posts.push(TxBody.decode(TxRaw.decode(bytes).bodyBytes));
      if (state.drop) throw new Error("Connection lost after submission");
      return ok({ tx_response: { code: 0, height: "0", txhash: state.hash } });
    }
    if (path.endsWith("/txs") && new URL(url).searchParams.get("query")?.startsWith("wasm.")) {
      if (new URL(url).searchParams.get("query") === "wasm.card='" + card + "'") {
        return ok({ tx_responses: state.indexed });
      }
      const event = (fields: object) => ({ type: "wasm", attributes: Object.entries(fields).map(([key, value]) => ({ key, value })) });
      const base = { _contract_address: digital, action: "transfer_nft", token_id: "old", sender: seller, recipient: card };
      const paid = { ...base, listing_id: "1", price_aipi: "75" };
      const tx = { timestamp: "2026-12-24T05:30:25Z", txhash: "A".repeat(64), code: 0, height: "90" };
      return ok({ tx_responses: [
        { ...tx, height: "93", events: [event({ ...base, sender: card, recipient: vault })] },
        { ...tx, code: 1, events: [event(paid)] },
        { ...tx, events: [event({ ...paid, _contract_address: vault }), event({ ...paid, token_id: "wrong" })] },
        { ...tx, events: [event(paid)] },
      ] });
    }
    if (path.endsWith("/txs")) {
      expect(new URL(url).searchParams.get("query")).toBe("transfer.recipient='" + vault + "'");
      return ok({ tx_responses: [{
        code: 0, timestamp: "2026-12-24T05:30:25Z", txhash: "A".repeat(64), height: "105",
        events: [{ type: "transfer", attributes: [{ key: "sender", value: digital }, { key: "recipient", value: vault },
          { key: "amount", value: "500aipi" }] }],
      }] });
    }
    if (path.includes("/txs/") && state.missing) return new Response(null, { status: 404 });
    if (path.endsWith("/txs/" + state.hash)) {
      return ok({ tx_response: { code: state.codeResult, height: "106", txhash: state.hash,
        events: [{ type: "instantiate", attributes: [{ key: "_contract_address", value: vault }] }] } });
    }
    if (path.endsWith(vault) || path.endsWith(digital)) return ok({
      address: path.split("/").at(-1), contract_info: { code_id: path.endsWith(vault) ? "3" : "2", admin: state.admin || (path.endsWith(vault) ? state.vaultAdmin : "") },
    });
    const data = (reply: object) => ok({ data: reply });
    const q = JSON.parse(Buffer.from(decodeURIComponent(path.split("/").at(-1)!), "base64").toString("utf8"));
    if (q.contract_info) return data({ name: "IPI Digital", symbol: "IPID" });
    if (q.config) return data({ version: "2", member_count: state.members.length, chain_id: chainId, denom: "aipi", digital, physical: null });
    for (const key of ["members", "invitations"] as const) {
      if (!q[key]) continue;
      const { start_after, limit } = q[key];
      const start = start_after ? state[key].indexOf(start_after) + 1 : 0;
      return data({ [key]: state[key].slice(start, start + limit).map(address => ({ address })) });
    }
    if (q.member) return data({ member: state.members.includes(q.member.address) ? { address: q.member.address } : null });
    if (q.invitation) return data({ invitation: state.invitations.includes(q.invitation.address) ? { address: q.invitation.address } : null });
    if (q.tokens) return data({ tokens: [...state.owners.keys()].filter(id => state.owners.get(id) === q.tokens.owner) });
    if (q.owner_of) return data({ owner: state.owners.get(q.owner_of.token_id) });
    if (q.listings) return data({ listings: [], next_start_after: "expired" });
    if (q.listing) return data({ listing: q.listing.token_id === buy.tokenId && state.listingId ? {
      token_id: buy.tokenId, seller: state.owners.get(buy.tokenId), price: state.price, listing_id: state.listingId, expires_height: "500",
    } : null });
    if (q.history) {
      state.historyPages++;
      if (!state.history.length) return data({ entries: [{ id: "2", height: "102", action: "buy", amount: "456", controller: card, token_id: "old" }] });
      const { start_after, limit } = q.history;
      const end = start_after ? Number(start_after) - 1 : state.history.length;
      return data({ entries: state.history.slice(Math.max(0, end - limit), end).reverse()
        .map((row, i) => ({ ...row, id: String(end - i), height: "102" })) });
    }
    if (q.purchase) return data({ purchase: null });
    throw new Error("Unexpected REST request");
  });
  vi.stubGlobal("fetch", fetch);
  const review = (action: object, target: string | null = vault) => invoke("shared:review", card, target, action) as Promise<SharedReview>;
  const unlock = () => invoke("security:unlock", credential, "22".repeat(16));
  const execute = (r: SharedReview) => invoke("shared:execute", r.reviewId);
  const status = () => invoke("shared:status", card);
  const { readSharedProfile } = await import("./shared-network.js");
  const { SharedStore } = await import("./shared-store.js");
  const store = new SharedStore(profile, await readSharedProfile(file));
  return { invoke, card, signatures, state, status, review, unlock, execute, store, writeText, fetch };
}

it("rechecks the sole issuer's 32 invitation limit before signing and still permits cancellation", async () => {
  const { state, status, review, unlock, execute, signatures } = await setup();
  state.invitations = invitees(31);
  await status();
  const reviewed = await review(invite);
  expect(reviewed.details).toContainEqual({ label: "Pending invitation limit", value: "32 per card" });
  await unlock();
  state.invitations = invitees(32);
  await expect(execute(reviewed)).rejects.toThrow("32 pending invitations");
  await expect(review(invite)).rejects.toThrow("32 pending invitations");
  await expect(review({ kind: "cancelInvite", address: state.invitations[0] })).resolves.toMatchObject({ action: "cancelInvite" });
  expect(state.historyPages).toBe(0);
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("checks multiple member, invitation and history pages per issuer, without applying a global limit", async () => {
  const { state, card, status, review, signatures } = await setup();
  const third = account(5, 20);
  const additional = Array.from({ length: 97 }, (_, n) => account(n + 111, 20));
  state.members = [card, other, seller, third, ...additional].sort();
  state.invitations = invitees(101);
  const populate = (count: number) => {
    state.history = state.invitations.map((address, i) =>
      invitation(i < count ? card : [other, seller, third][i % 3], address));
  };
  populate(31);
  await expect(status()).resolves.toMatchObject({ members: state.members, invitations: state.invitations });
  expect(state.historyPages).toBe(0);
  await expect(review(invite)).resolves.toMatchObject({ action: "invite" });
  expect(state.historyPages).toBe(7);
  populate(32);
  await expect(review(invite)).rejects.toThrow("32 pending invitations");
  expect(state.historyPages).toBe(18);
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("uses the latest issuer after cancellation and refuses incomplete or contradictory history", async () => {
  const { state, card, status, review, signatures } = await setup();
  state.members = [card, other].sort();
  state.invitations = invitees(32);
  await status();
  await expect(review(invite)).rejects.toThrow("Cannot verify");
  const target = state.invitations[31];
  state.history = [
    ...state.invitations.map(address => invitation(card, address)),
    invitation(card, target, "cancel_invitation"),
  ];
  await expect(review(invite)).rejects.toThrow("Invitation history changed");
  state.history.push(invitation(other, target));
  await expect(review(invite)).resolves.toMatchObject({ action: "invite" });
  state.history.push(invitation(card, other, "remove_card"), invitation(card, other), invitation(other, other, "accept_invitation"));
  await expect(review(invite)).rejects.toThrow("Invitation history changed");
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("bounds history reads without blocking cancellation or the full roster", async () => {
  const { state, card, status, review, signatures } = await setup();
  state.members = [card, other].sort();
  state.invitations = invitees(32);
  state.history = [
    ...state.invitations.map(address => invitation(other, address)),
    ...Array.from({ length: 300 }, () => invitation(card, seller, "transfer")),
  ];
  await expect(status()).resolves.toMatchObject({ members: state.members, invitations: state.invitations });
  await expect(review(invite)).rejects.toThrow("Cannot verify");
  await expect(review({ kind: "cancelInvite", address: state.invitations[0] })).resolves.toMatchObject({ action: "cancelInvite" });
  expect(state.historyPages).toBe(30);
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("discovers verified access on another device without linking it, signing or trusting old events", async () => {
  const { card, invoke, signatures, state, store, fetch } = await setup(false);
  const event = (fields: object) => ({ type: "wasm", attributes: Object.entries(fields).map(([key, value]) => ({ key, value })) });
  const active = { _contract_address: vault, action: "instantiate", card };
  const discover = () => invoke("shared:discover", card);
  state.indexed = [
    { code: 5, events: [event(active)] },
    { code: 0, events: [event({ ...active, card: other }), event({ ...active, action: "buy" })] },
  ];
  await expect(discover()).resolves.toEqual([]);
  await expect(invoke("shared:discover", other)).rejects.toThrow("changed");
  state.indexed.push({ code: "0", events: [
    event({ ...active, _contract_address: digital }), event(active), event({ ...active, action: "invite_card" }),
  ] });
  await expect(discover()).resolves.toEqual([{ vault, members: 1, role: "member" }]);
  expect(fetch.mock.calls.filter(([url]) => url.endsWith("/contract/" + vault))).toHaveLength(1);
  state.members = [other];
  state.invitations = [card];
  await expect(discover()).resolves.toEqual([{ vault, members: 1, role: "invited" }]);
  state.invitations = [];
  state.indexed = [{ code: 0, events: [event(active)] }];
  await expect(discover()).resolves.toEqual([]);
  state.members = [card];
  state.vaultAdmin = other;
  await expect(discover()).rejects.toThrow("verify");
  expect(store.read(card)).toEqual({ vault: null });
  state.vaultAdmin = "";
  await expect(invoke("shared:status", card, vault)).resolves.toMatchObject({ vault, role: "member" });
  expect(store.read(card)).toEqual({ vault });
  store.write(card, { vault, pending: { hash: "A".repeat(64), timeout: "500", vault } });
  await expect(discover()).rejects.toThrow("outstanding");
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("creates an immutable controller-owned wallet and then always buys as the vault, even with one card", async () => {
  const { card, signatures, state, status, review, unlock, execute, invoke, writeText } = await setup(false);
  await expect(status()).resolves.toMatchObject({ vault: null, role: "none" });
  const create = await review({ kind: "create", amount: "1" }, null);
  expect(create.details).toContainEqual({ label: "Card balance after deposit and fee", value: "1.99775 IPI" });
  await unlock();
  await expect(execute(create)).resolves.toMatchObject({ vault, height: "106" });
  const init = MsgInstantiateContract.decode(state.posts[0].messages[0].value);
  expect(init).toMatchObject({ admin: "", sender: card, codeId: 3n, funds: [{ denom: "aipi", amount: "1000000000000000000" }] });
  expect(JSON.parse(Buffer.from(init.msg).toString())).toEqual({ expected_chain_id: chainId, digital, physical: null });
  await expect(status()).resolves.toMatchObject({ vault, role: "member" });
  await invoke("shared:copy", card, vault);
  expect(writeText).toHaveBeenCalledWith(vault);
  await expect(invoke("send:review", seller, "1")).rejects.toThrow("disabled");
  await expect(review({ kind: "create", amount: "0" }, null)).rejects.toThrow("Refresh");
  const r = await review(buy);
  expect(r).toMatchObject({ chainId, card, vault, action: "buy" });
  await unlock();
  state.drop = true;
  await expect(execute(r)).resolves.toMatchObject({ vault, height: "106" });
  expect(state.posts[1].timeoutHeight).toEqual(205n);
  const call = MsgExecuteContract.decode(state.posts[1].messages[0].value);
  expect(call).toMatchObject({ sender: card, contract: vault, funds: [] });
  expect(JSON.parse(Buffer.from(call.msg).toString())).toEqual({ buy: { token_id: buy.tokenId, price: "456", listing_id: "8" } });
  await expect(execute(r)).rejects.toThrow("Review");
  expect(state.posts).toHaveLength(2);
  expect(signatures).toHaveLength(2);
  expect(state.redirected).toBe(false);
});

it("keeps the first card fee visible even when the initial deposit leaves no reserve", async () => {
  const { status, review, state, signatures } = await setup(false);
  await status();
  await expect(review({ kind: "create", amount: "2.997750000000000001" }, null)).rejects.toThrow("network fee");
  const last = await review({ kind: "create", amount: "2.99775" }, null);
  expect(last.fee).toBe("2250000000000000");
  expect(last.details).toContainEqual({ label: "Card balance after deposit and fee", value: "0 IPI" });
  expect(last.warnings).toContainEqual(expect.stringContaining("next wallet action"));
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("budgets a purchase against the listing price even with an unrelated amount", async () => {
  const { state, status, review } = await setup();
  await status();
  state.price = "3000000000000000001";
  await expect(review({ ...buy, price: state.price, amount: "1" })).rejects.toThrow("Insufficient shared balance");
});

it("refuses stale offers, sequence races, locked sessions and removed members before signing", async () => {
  const { card, signatures, state, status, review, unlock, execute, invoke } = await setup();
  await status();
  await unlock();
  const first = await review(buy);
  state.listingId = "9";
  await expect(execute(first)).rejects.toThrow("offer");
  state.listingId = "8";
  const second = await review(buy);
  state.sequence = "3";
  await expect(execute(second)).rejects.toThrow("changed");
  const third = await review(buy);
  await invoke("security:lock");
  await expect(execute(third)).rejects.toThrow("Review");
  const fourth = await review(buy);
  state.members = [other];
  await expect(execute(fourth)).rejects.toThrow("access");
  await expect(invoke("shared:page", card, vault, "digital")).rejects.toThrow("active member");
  await expect(status()).resolves.toMatchObject({ vault: null, members: [], role: "none" });
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
});

it("binds seller reviews to the displayed listing and signs only the verified revision", async () => {
  const { signatures, state, status, review, unlock, execute } = await setup();
  const tokenId = buy.tokenId;
  state.owners.set(tokenId, vault);
  await status();
  await unlock();
  for (const action of [
    { kind: "list", tokenId, priceIpi: "1", expiresHeight: "600" },
    { kind: "cancel", tokenId },
    { kind: "transfer", tokenId, recipient: other },
  ]) {
    state.listingId = "8";
    await expect(review(action)).rejects.toThrow("Listing changed");
    await expect(review({ ...action, listingId: null })).rejects.toThrow("Listing changed");
    const r = await review({ ...action, listingId: "8" });
    expect(r.details).toContainEqual({ label: "Current expiry block", value: "500" });
    state.listingId = "9";
    await expect(execute(r)).rejects.toThrow("Listing changed");
  }
  state.listingId = "";
  const send = { kind: "transfer", tokenId, recipient: other };
  await expect(review({ kind: "cancel", tokenId, listingId: null })).rejects.toThrow("Listing changed");
  const unlisted = await review({ ...send, listingId: null });
  state.listingId = "10";
  await expect(execute(unlisted)).rejects.toThrow("Listing changed");
  expect(signatures).toHaveLength(0);
  expect(state.posts).toHaveLength(0);
  await execute(await review({ ...send, listingId: "10" }));
  const call = MsgExecuteContract.decode(state.posts[0].messages[0].value);
  expect(JSON.parse(Buffer.from(call.msg).toString())).toEqual({
    transfer_nft: { token_id: tokenId, recipient: other, expected_listing_id: "10" },
  });
});

it("checks membership for each page, handles expired listing cursors and never labels a migration as a buy", async () => {
  const { card, state, status, review, unlock, execute, invoke } = await setup();
  await status();
  await expect(invoke("shared:page", card, vault, "personal")).resolves.toMatchObject({ items: [{ tokenId: "old", purchase: null }] });
  await expect(invoke("shared:page", card, vault, "market")).resolves.toEqual({ items: [], next: "expired" });
  await expect(review({ kind: "migrate", tokenIds: ["old", "old"] })).rejects.toThrow();
  await expect(review({ kind: "migrate", tokenIds: ["art:12"] })).rejects.toThrow("owner");
  await expect(review({ kind: "arbitraryContract", contract: seller })).rejects.toThrow("Unknown");
  const r = await review({ kind: "migrate", tokenIds: ["old"] });
  await unlock();
  await execute(r);
  const guard = MsgExecuteContract.decode(state.posts[0].messages[0].value);
  expect(guard.contract).toBe(vault);
  expect(JSON.parse(Buffer.from(guard.msg).toString())).toEqual({ assert_member: {} });
  const call = MsgExecuteContract.decode(state.posts[0].messages[1].value);
  expect(call.contract).toBe(digital);
  expect(JSON.parse(Buffer.from(call.msg).toString())).toEqual({ transfer_nft: { token_id: "old", recipient: vault } });
  state.owners.set("old", vault);
  await expect(invoke("shared:page", card, vault, "digital")).resolves.toMatchObject({ items: [{ tokenId: "old", purchase: null }] });
  await expect(invoke("shared:history", card, vault)).resolves.toMatchObject({ entries: [{ id: "2", controller: card, tokenId: "old" }] });
});

it("rejects a wrong chain, modified Wasm and an admin before querying the card, and distinguishes pending invites", async () => {
  const { card, status, review, state, fetch, invoke } = await setup();
  state.network = "other";
  await expect(status()).rejects.toThrow("chain mismatch");
  state.network = chainId;
  state.code = Buffer.from("wrong");
  await expect(status()).rejects.toThrow("code mismatch");
  state.code = code;
  state.admin = other;
  await expect(status()).rejects.toThrow("upgradeable");
  expect(fetch.mock.calls.some(([url]) => url.includes(card))).toBe(false);
  state.admin = "";
  state.members = [other];
  state.invitations = [card];
  await expect(status()).resolves.toMatchObject({ role: "invited", vault });
  await expect(review(buy)).rejects.toThrow("access");
  await expect(review({ kind: "accept" })).resolves.toMatchObject({ action: "accept" });
  await expect(invoke("shared:status", other)).rejects.toThrow("changed");
});

it("reconciles an outstanding hash across sessions before allowing a new signature", async () => {
  const { card, store, state, status, review } = await setup();
  const hash = "A".repeat(64);
  store.write(card, { vault, pending: { hash, vault, timeout: "500" } });
  await expect(status()).resolves.toMatchObject({ pendingHash: hash });
  await expect(review(buy)).rejects.toThrow("previous transaction");
  state.hash = hash;
  await expect(status()).resolves.toMatchObject({ notice: expect.stringContaining(hash) });
  expect(store.read(card)).toEqual({ vault });
  expect(state.posts).toHaveLength(0);
});

it("only archives an expired submission after an explicit acknowledgement of a missing receipt", async () => {
  const { card, store, state, status, invoke, review } = await setup();
  const hash = "B".repeat(64);
  store.write(card, { vault, pending: { hash, vault, timeout: "104" } });
  await expect(status()).resolves.toMatchObject({ canAcknowledge: false, pendingHash: hash });
  await expect(invoke("shared:acknowledge", card, hash)).rejects.toThrow("unavailable");
  state.missing = true;
  await expect(status()).resolves.toMatchObject({ canAcknowledge: true, pendingHash: hash });
  await expect(review(buy)).rejects.toThrow("previous transaction");
  await expect(invoke("shared:acknowledge", card, "X")).rejects.toThrow();
  await invoke("shared:acknowledge", card, hash);
  expect(store.read(card)).toEqual({ vault });
  expect(JSON.parse(readFileSync(join(store.folder, hash + ".json"), "utf8"))).toMatchObject({ vault, hash });
  expect(state.posts).toHaveLength(0);
});

it("checks the selected vault for indexed proceeds and guards a direct deposit before moving card funds", async () => {
  const { card, status, invoke, review, unlock, execute, state } = await setup();
  await status();
  await expect(invoke("shared:incoming", card, vault, 1)).resolves.toMatchObject({
    payments: [{ sender: digital, recipient: vault, amount: "500" }],
  });
  await expect(invoke("shared:incoming", card, digital, 1)).rejects.toThrow("linked");
  const deposit = await review({ kind: "deposit", amount: "1" });
  await unlock();
  await execute(deposit);
  const [guard, bank] = state.posts[0].messages;
  const call = MsgExecuteContract.decode(guard.value);
  expect(call.contract).toBe(vault);
  expect(JSON.parse(Buffer.from(call.msg).toString())).toEqual({ assert_member: {} });
  expect(bank.typeUrl).toBe("/cosmos.bank.v1beta1.MsgSend");
});

it("checks the linked vault and never treats an on-chain failure as a completed purchase", async () => {
  const { card, status, review, unlock, execute, state, store } = await setup();
  await status();
  await expect(review(buy, digital)).rejects.toThrow("linked");
  await expect(review({ kind: "remove", address: card })).rejects.toThrow("last");
  const r = await review(buy);
  state.codeResult = 5;
  await unlock();
  await expect(execute(r)).rejects.toThrow("failed with code 5");
  expect(store.read(card)).toEqual({ vault });
  expect(state.posts.length).toBe(1);
});

it("shows a verified earlier purchase separately from the transfer into shared ownership", async () => {
  const { card, invoke, status } = await setup();
  await status();
  await expect(invoke("shared:item-history", card, vault, "old", 1)).resolves.toMatchObject({ entries: [
    { price: null, sender: card, recipient: vault, height: "93" },
    { price: "75", sender: seller, recipient: card, height: "90" },
  ], more: false });
  await expect(invoke("shared:item-history", card, vault, "id' OR true", 1)).rejects.toThrow("token ID");
});

it("requires a real V2 code ID and refuses a V1 binary even if the manifest declares it trusted", async () => {
  const { profile } = cardFixture();
  const file = join(profile, "shared.json");
  const template = JSON.parse(readFileSync(new URL("../protocol/shared-deployment.example.json", import.meta.url), "utf8"));
  const { readSharedProfile } = await import("./shared-network.js");
  writeFileSync(file, JSON.stringify(template));
  await expect(readSharedProfile(file)).rejects.toThrow();
  template.vaultCodeId = "77";
  writeFileSync(file, JSON.stringify(template));
  await expect(readSharedProfile(file)).resolves.toMatchObject({ codeId: "77", digital: { codeId: "2" }, physical: { codeId: "1" } });
  template.vaultWasmSha256 = "fcb5a4653163ca4e3613390bb93c009da1fc49541db21bb11fdea5f64bfec454";
  writeFileSync(file, JSON.stringify(template));
  await expect(readSharedProfile(file)).rejects.toThrow("deployment");
});
