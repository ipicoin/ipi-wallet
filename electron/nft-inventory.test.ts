import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bech32 } from "@scure/base";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { nftPage, readNftDeployment } from "./nft-inventory.js";

const owner = bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, 1)));
const wasm = Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]);
const d = {
  chainId: "ipi-r1-finance-37905100-1", rest: "http://127.0.0.1:11317",
  collection: bech32.encode("ipi", bech32.toWords(Buffer.alloc(32, 2))),
  codeId: "2", wasmSha256: createHash("sha256").update(wasm).digest("hex"),
};

afterEach(() => vi.unstubAllGlobals());

it("requires a trusted local manifest and limits REST to HTTPS or the specific loopback port", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wallet-nft-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, "deployment.json");
  const write = (overrides = {}) => writeFileSync(path, JSON.stringify({ ...d, ...overrides }));
  expect(await readNftDeployment(undefined, null)).toBeNull();
  expect(await readNftDeployment(undefined, path)).toBeNull();
  await expect(readNftDeployment(path, null)).rejects.toThrow();
  await expect(readNftDeployment("deployment.json", path)).rejects.toThrow();
  write();
  expect(await readNftDeployment(undefined, path)).toEqual(d);
  symlinkSync(path, path + ".link");
  await expect(readNftDeployment(path + ".link", null)).rejects.toThrow();
  write({ rest: "https://finance.example/" });
  expect(await readNftDeployment(path, null)).toEqual({ ...d, rest: "https://finance.example" });
  for (const invalid of [
    { chainId: "other" }, { collection: owner }, { collection: d.collection.toUpperCase() },
    { codeId: "0" }, { codeId: "01" }, { codeId: 2 }, { codeId: "18446744073709551616" },
    { wasmSha256: "0" }, { rest: "http://127.0.0.1:1317" }, { rest: "http://finance.example" },
    { rest: "https://user@finance.example" }, { rest: "https://finance.example?url" },
    { rest: "https://finance.example/#data" }, { rest: "https://finance.example/contract" },
    { padding: "x".repeat(8192) },
  ]) {
    write(invalid);
    await expect(readNftDeployment(path, null)).rejects.toThrow();
  }
});

function node() {
  const queries: Record<string, unknown>[] = [];
  const contract = `/cosmwasm/wasm/v1/contract/${d.collection}`;
  const state = {
    node: { default_node_info: { network: d.chainId } },
    info: { address: d.collection, contract_info: { code_id: d.codeId, admin: "" } },
    code: { code_info: { code_id: d.codeId, data_hash: d.wasmSha256.toUpperCase() }, data: wasm.toString("base64") },
    identity: { name: "IPI Digital", symbol: "IPID" },
    tokens: ["A:1", "B.2"], owner,
  };
  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    expect(options).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store" });
    expect(options.method ?? "GET").toBe("GET");
    expect(options.signal).toBeInstanceOf(AbortSignal);
    expect(new URL(url).origin).toBe(d.rest);
    const path = new URL(url).pathname;
    if (path === "/cosmos/base/tendermint/v1beta1/node_info") return Response.json(state.node);
    if (path === contract) return Response.json(state.info);
    if (path === "/cosmwasm/wasm/v1/code/" + d.codeId) return Response.json(state.code);
    if (!path.startsWith(contract + "/smart/")) throw new Error("Unexpected request");
    const query = JSON.parse(Buffer.from(decodeURIComponent(path.split("/").at(-1)!), "base64").toString("utf8"));
    queries.push(query);
    if (query.contract_info) return Response.json({ data: state.identity });
    if (query.tokens) return Response.json({ data: { tokens: state.tokens } });
    if (query.owner_of) return Response.json({ data: Buffer.from(JSON.stringify({ owner: state.owner })).toString("base64") });
    throw new Error("Untrusted NFT metadata request");
  });
  vi.stubGlobal("fetch", fetch);
  return { state, queries, fetch };
}

it("returns only rechecked IDs, uses lookahead pagination, and refreshes ownership on every request", async () => {
  const { state, queries } = node();
  state.tokens = Array.from({ length: 9 }, (_, i) => `ticket:${i + 1}`);
  const page = await nftPage(d, owner, undefined, vi.fn());
  expect(page).toEqual({ owner, collection: d.collection, chainId: d.chainId, tokens: state.tokens.slice(0, 8), next: "ticket:8" });
  expect(queries).toEqual([
    { contract_info: {} }, { tokens: { owner, limit: 9 } },
    ...page.tokens.map(id => ({ owner_of: { token_id: id } })),
  ]);
  state.code.code_info.data_hash = Buffer.from(d.wasmSha256, "hex").toString("base64");
  state.tokens = ["ticket:9"];
  expect(await nftPage(d, owner, page.next, vi.fn())).toMatchObject({ tokens: ["ticket:9"], next: null });
  expect(queries.at(-2)).toEqual({ tokens: { owner, start_after: page.next, limit: 9 } });
  state.tokens = [];
  expect(await nftPage(d, owner, undefined, vi.fn())).toMatchObject({ tokens: [], next: null });
  state.tokens = ["ticket:1"];
  state.owner = d.collection;
  await expect(nftPage(d, owner, undefined, vi.fn())).rejects.toThrow("ownership changed");
});

it("checks chain identity, contract immutability and actual code before disclosing the owner", async () => {
  for (const change of [
    (s: State) => { s.node.default_node_info.network = "other"; },
    (s: State) => { s.info.address = owner; },
    (s: State) => { s.info.contract_info.code_id = "1"; },
    (s: State) => { s.info.contract_info.admin = owner; },
    (s: State) => { Reflect.deleteProperty(s.info.contract_info, "admin"); },
    (s: State) => { s.code.code_info.code_id = "1"; },
    (s: State) => { s.code.code_info.data_hash = "00".repeat(32); },
    (s: State) => { s.code.data = Buffer.from("changed").toString("base64"); },
    (s: State) => { s.code.data += "="; },
    (s: State) => { s.identity.symbol = "OTHER"; },
    (s: State) => { s.identity.name = "Other"; },
  ]) {
    const { state, queries } = node();
    change(state);
    await expect(nftPage(d, owner, undefined, vi.fn())).rejects.toThrow();
    expect(queries).toEqual([{ contract_info: {} }]);
  }
});
type State = ReturnType<typeof node>["state"];

it("rejects malformed, oversized, duplicate and nonadvancing pages or cursors", async () => {
  const { state, fetch } = node();
  for (const invalid of [null, 1, "", "<img>", "x".repeat(129), { owner }]) {
    await expect(nftPage(d, owner, invalid, vi.fn())).rejects.toThrow("token ID");
  }
  expect(fetch).not.toHaveBeenCalled();
  for (const ids of [["1"], ["2", "2"], ["3", "2"], ["<script>"], ["x".repeat(129)], Array(10).fill("a")]) {
    state.tokens = ids;
    await expect(nftPage(d, owner, "1", vi.fn())).rejects.toThrow();
  }
  state.tokens = ["x".repeat(132 * 1024)];
  await expect(nftPage(d, owner, undefined, vi.fn())).rejects.toThrow("too large");
});

it("stops requests and drops stale results on a card change", async () => {
  for (const boundary of [1, 2, 3]) {
    const { queries } = node();
    let calls = 0;
    const requireSession = () => { if (++calls === boundary) throw new Error("Session changed"); };
    await expect(nftPage(d, owner, undefined, requireSession)).rejects.toThrow("Session changed");
    expect(queries.some(q => q.tokens)).toBe(boundary > 1);
    expect(queries.some(q => q.owner_of)).toBe(boundary > 2);
  }
});
