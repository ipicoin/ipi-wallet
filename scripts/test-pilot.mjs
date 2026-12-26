// Standalone offline checks against the real sibling Wasm artifacts.
// Every request is intercepted before importing the built Wallet network code.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { bech32 } from "@scure/base";
import { pilotPreflight } from "./verify-pilot.mjs";

const file = path => readFileSync(new URL(path, import.meta.url));
const pins = JSON.parse(file("../protocol/shared-deployment.example.json"));
const wasm = {
  1: file("../../ipi-nft/artifacts/ipi_nft.wasm").toString("base64"),
  2: file("../../ipi-nft/digital/artifacts/ipi_digital.wasm").toString("base64"),
  97: file("../../ipi-wallet-multicards/vault-v2/artifacts/ipi_vault_v2.wasm").toString("base64"),
};
const candidate = { ...pins, vaultCodeId: "97" };
const vault = bech32.encode("ipi", bech32.toWords(Buffer.alloc(32, 15)));
const cursor = Buffer.from([255, 251]).toString("base64");
const codes = "/cosmwasm/wasm/v1/code";
const contracts = "/cosmwasm/wasm/v1/contract/";
const info = (code_id, data_hash) => ({ code_id, data_hash, instantiate_permission: { permission: "Everybody", addresses: [] } });
const digital = info("2", pins.wasmSha256.toUpperCase());
const physical = info("1", pins.physical.wasmSha256);
const match = info("97", Buffer.from(pins.vaultWasmSha256, "hex").toString("base64"));

async function fixture(t, changes = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ipi-pilot-"));
  const old = process.env;
  process.env = { IPI_REST_ENDPOINT: changes.endpoint ?? pins.rest };
  const existing = new Map();
  for (const [key, profile] of [["IPI_WALLET_SHARED_DEPLOYMENT", changes.profile], ["IPI_WALLET_NFT_DEPLOYMENT", changes.nft]]) {
    if (!profile) continue;
    const path = join(dir, key);
    process.env[key] = path;
    existing.set(path, JSON.stringify(profile));
    writeFileSync(path, existing.get(path), { mode: 0o400 });
  }
  t.after(() => {
    process.env = old;
    rmSync(dir, { recursive: true, force: true });
  });
  const calls = [];
  t.mock.method(globalThis, "fetch", async (input, options) => {
    const url = new URL(input);
    const path = url.pathname;
    calls.push({ url, options });
    if (changes.unavailable) throw new Error("Untrusted server text");
    const ok = Response.json;
    if (path.endsWith("/node_info")) return ok({ default_node_info: { network: changes.chain ?? pins.chainId } });
    if (path.endsWith("/syncing")) return ok({ syncing: changes.syncing ?? false });
    if (path.endsWith("/blocks/latest")) return ok({ sdk_block: { header: { chain_id: changes.header ?? pins.chainId, height: "105" } } });
    if (path === codes) {
      if (changes.oversized) return new Response(" ".repeat(262145));
      if (!url.searchParams.has("pagination.key")) return ok({
        code_infos: [physical, digital], pagination: { next_key: cursor },
      });
      if (url.searchParams.get("pagination.key") === cursor) return ok({
        code_infos: changes.rows ?? [match],
        pagination: { next_key: changes.next ?? null },
      });
    }
    if (path.startsWith(codes + "/")) {
      const id = path.slice(codes.length + 1);
      const entry = id === "1" ? physical : id === "2" ? digital : changes.detail ?? match;
      return ok({ code_info: entry, data: id === changes.corrupt ? "AAAA" : wasm[id] });
    }
    if (path.startsWith(contracts)) {
      const [address, , payload] = path.slice(contracts.length).split("/");
      const id = address === vault ? "97" : address === pins.collection ? "2" : address === pins.physical.collection ? "1" : null;
      if (!payload) return ok({ address, contract_info: { code_id: id, admin: changes.mutable === id ? "admin" : "" } });
      const query = JSON.parse(Buffer.from(decodeURIComponent(payload), "base64").toString());
      if (id === "1" && query.protocol) return ok({ data: {
        chain_id: pins.chainId, proof_protocol: changes.protocol ?? "ipi-nft-chip-v2", version: "0.2.0", contract: "crates.io:ipi-nft",
      } });
      if (id === "2" && query.contract_info) return ok({ data: { name: "IPI Digital", symbol: changes.symbol ?? "IPID" } });
      if (id === "97" && query.config) return ok({ data: {
        version: "2", chain_id: pins.chainId, denom: "aipi", digital: pins.collection, member_count: changes.members ?? 2,
        physical: changes.profile.physical?.collection ?? null,
      } });
    }
    throw new Error("Unrecognized fixture request");
  });
  const result = await pilotPreflight();
  for (const [path, contents] of existing) assert.equal(readFileSync(path, "utf8"), contents);
  for (const { url, options } of calls) {
    assert.equal(url.origin, "http://127.0.0.1:11317");
    assert.equal(url.username + url.password, "");
    assert.equal(options.method ?? "GET", "GET");
    assert.equal(options.body, undefined);
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.ok(options.signal instanceof AbortSignal);
    if (url.pathname === codes) assert.equal(url.searchParams.get("pagination.limit"), "100");
  }
  assert.ok(calls.length <= 48);
  if (changes.noCalls) assert.equal(calls.length, 0);
  assert.ok(!JSON.stringify(result).includes(dir));
  assert.ok(!JSON.stringify(result).includes("Untrusted server text"));
  return result;
}

test("discovers a single upload on the second page and returns the verified public candidate", async t => {
  const report = await fixture(t, { detail: { ...match, instantiate_permission: { permission: "ACCESS_TYPE_EVERYBODY" } } });
  assert.equal(report.ok, true);
  assert.deepEqual(report.candidate, candidate);
  assert.deepEqual(report.evidence.matchingCodeIds, ["97"]);
  assert.equal(report.evidence.height, 105);
  assert.equal(report.evidence.pages, 2);
  assert.equal(report.evidence.codes, 3);
  assert.equal(report.evidence.instantiatePermission, "Everybody");
});

for (const physical of [pins.physical, null]) {
  test("verifies the existing immutable profile and preserves physical=" + Boolean(physical), async t => {
    const profile = { ...candidate, physical, vault };
    const report = await fixture(t, { profile, nft: pins });
    assert.equal(report.ok, true);
    assert.equal(report.evidence.members, 2);
    assert.equal(report.evidence.sharedProfile, "verified");
    assert.deepEqual(report.candidate, profile);
  });
}

const denied = { ...match, instantiate_permission: { permission: "Nobody" } };
for (const [reason, changes, message] of [
  ["alternate endpoint", { endpoint: "https://example.invalid", noCalls: true }, /loopback/],
  ["external shared origin", { profile: { ...candidate, rest: "https://example.invalid" }, noCalls: true }, /shared profile/],
  ["different NFT override", { nft: { ...pins, collection: vault }, noCalls: true }, /NFT deployment/],
  ["placeholder", { profile: pins, noCalls: true }, /shared profile/],
  ["unavailable tunnel", { unavailable: true }, /tunnel/],
  ["wrong chain", { chain: "ipi-testnet-1" }, /network/],
  ["wrong block", { header: "ipi-testnet-1" }, /block/],
  ["syncing", { syncing: true }, /syncing/],
  ["mutable Digital", { mutable: "2" }, /IPI Digital/],
  ["wrong Digital", { symbol: "IPI" }, /IPI Digital/],
  ["corrupt Digital binary", { corrupt: "2" }, /IPI Digital/],
  ["mutable Objects", { mutable: "1" }, /IPI Objects/],
  ["wrong Objects proof", { protocol: "v1" }, /IPI Objects/],
  ["corrupt Objects binary", { corrupt: "1" }, /IPI Objects/],
  ["no upload", { rows: [] }, /No uploaded code/],
  ["two uploads even with profile", { profile: candidate, rows: [match, { ...match, code_id: "99" }] }, /Multiple/],
  ["stale profile", { profile: { ...candidate, vaultCodeId: "98" } }, /differs/],
  ["repeated page key", { next: cursor }, /scan/],
  ["duplicate code ID", { rows: [match, match] }, /scan/],
  ["untrusted cursor", { next: "http://invalid" }, /scan/],
  ["oversized response", { oversized: true }, /scan/],
  ["changed Vault bytes", { corrupt: "97" }, /checksum/],
  ["wrong stored hash", { detail: { ...match, data_hash: pins.wasmSha256 } }, /checksum/],
  ["ambiguous code metadata", { detail: { ...match, codeId: "123" } }, /checksum/],
  ["private on index", { rows: [denied] }, /permission/],
  ["private on details", { detail: denied }, /permission/],
  ["missing permission", { detail: { ...match, instantiate_permission: undefined } }, /permission/],
  ["contradictory grant", { detail: { ...match, instantiate_permission: { permission: "Everybody", addresses: [vault] } } }, /permission/],
  ["mutable configured vault", { profile: { ...candidate, vault }, mutable: "97" }, /instance/],
  ["empty configured vault", { profile: { ...candidate, vault }, members: 0 }, /instance/],
]) {
  test("blocks " + reason, async t => {
    const result = await fixture(t, changes);
    assert.equal(result.ok, false);
    assert.equal(result.candidate, null);
    assert.match(result.blockers[0], message);
  });
}
