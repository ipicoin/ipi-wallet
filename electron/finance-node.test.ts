import { readFileSync } from "node:fs";
import { bech32 } from "@scure/base";
import { afterEach, expect, it, vi } from "vitest";
import { cardFixture } from "./fixtures/card-ipc.js";

const chain = "ipi-r1-finance-37905100-1";
const retired = "ipi-testnet-1";
const tunnel = "http://127.0.0.1:11317";
const recipient = bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, 7)));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

async function setup() {
  vi.stubEnv("IPI_REST_ENDPOINT", undefined);
  vi.stubEnv("IPI_WALLET_SHARED_DEPLOYMENT", undefined);
  const fixture = cardFixture();
  const state = { chain, blockChain: chain, syncing: false, height: "2275670", denom: "aipi", sequence: "2", owner: "" };
  const fetch = vi.fn(async (raw: URL, init: RequestInit) => {
    const { pathname, origin } = new URL(raw);
    expect(origin).toBe(tunnel);
    expect(init).toMatchObject({ redirect: "error", cache: "no-store", credentials: "omit" });
    expect(init.method ?? "GET").toBe("GET");
    if (pathname.endsWith("/node_info")) return Response.json({ default_node_info: { network: state.chain } });
    if (pathname.endsWith("/syncing")) return Response.json({ syncing: state.syncing });
    if (pathname.endsWith("/blocks/latest")) return Response.json({ sdk_block: {
      header: { chain_id: state.blockChain, height: state.height },
    } });
    if (pathname.endsWith("/by_denom")) return Response.json({ balance: { denom: state.denom, amount: "5000000000000000000" } });
    if (pathname.endsWith("/accounts/" + card)) return Response.json({ account: { base_account: {
      address: state.owner || card, account_number: "17", sequence: state.sequence,
    } } });
    throw new Error("Unexpected request");
  });
  vi.stubGlobal("fetch", fetch);
  await import("./main.js");
  const { account: { address: card } } = await fixture.invoke("wallet:status") as { account: { address: string } };
  const review = () => fixture.invoke("send:review", recipient, "1") as Promise<{ reviewId: string; chainId: string }>;
  return { ...fixture, state, fetch, card, review };
}

it("checks R1 over REST only and declines retired services before any card operation", async () => {
  const { invoke, fetch, signatures, state } = await setup();
  await expect(invoke("vault:configuration")).resolves.toMatchObject({
    available: false, codeId: null, relayAvailable: false, relayCodeId: null, chainId: chain,
  });
  for (const route of ["vault:review-create", "vault:status", "vault:execute", "checkout:review", "checkout:execute"]) {
    await expect(invoke(route)).rejects.toThrow("unavailable on IPI R1 Finance");
  }
  expect(fetch).not.toHaveBeenCalled();
  await expect(invoke("network:status")).resolves.toMatchObject({ cosmos: { online: true, height: 2275670 } });
  expect(fetch).toHaveBeenCalledTimes(3);
  for (const invalid of [{ chain: retired }, { blockChain: retired }, { height: "1x" }, { syncing: true }]) {
    const saved = { ...state };
    Object.assign(state, invalid);
    await expect(invoke("network:status")).resolves.toMatchObject({ cosmos: { online: false, height: null } });
    Object.assign(state, saved);
  }
  expect(signatures).toEqual([]);
});

it("checks the chain before disclosing the address and rejects wrong signing accounts and units", async () => {
  const { state, card, fetch, invoke, review, signatures } = await setup();
  state.chain = retired;
  await expect(invoke("account:balance", card)).rejects.toThrow("network");
  await expect(review()).rejects.toThrow("network");
  state.chain = chain;
  state.syncing = true;
  await expect(review()).rejects.toThrow("synchronized");
  expect(fetch.mock.calls.some(([url]) => url.href.includes(card))).toBe(false);
  state.syncing = false;
  state.denom = "other";
  await expect(invoke("account:balance", card)).rejects.toThrow("balance");
  state.denom = "aipi";
  state.owner = recipient;
  await expect(review()).rejects.toThrow("signing account");
  expect(signatures).toEqual([]);
});

it("refuses a switch back to Testnet or a sequence change between review and signing", async () => {
  const { invoke, state, review, signatures, credential, fetch } = await setup();
  const payment = await review();
  expect(payment.chainId).toBe(chain);
  await invoke("security:unlock", credential, "22".repeat(16));
  state.chain = retired;
  await expect(invoke("send:execute", payment.reviewId)).rejects.toThrow("network");
  state.chain = chain;
  state.sequence = "3";
  await expect(invoke("send:execute", payment.reviewId)).rejects.toThrow("changed");
  expect(signatures).toEqual([]);
  expect(fetch.mock.calls.every(([, init]) => !init.method || init.method === "GET")).toBe(true);
});

it("uses the same Finance IPID release in both modes and confines HTTP to the configured tunnel", async () => {
  const template = JSON.parse(readFileSync(new URL("../protocol/shared-deployment.example.json", import.meta.url), "utf8"));
  for (const origin of [tunnel, "https://finance.invalid"]) {
    vi.stubEnv("IPI_REST_ENDPOINT", origin);
    vi.resetModules();
    const { financeDigital } = await import("./nft-inventory.js");
    expect(financeDigital).toEqual({ chainId: chain, rest: origin,
      collection: template.collection, codeId: template.codeId, wasmSha256: template.wasmSha256 });
    const fetch = vi.fn(async () => Response.json({ ok: true }));
    vi.stubGlobal("fetch", fetch);
    const { fetchJson } = await import("./network.js");
    await expect(fetchJson(origin + "/status")).resolves.toEqual({ ok: true });
    const denied = ["http://127.0.0.1:1317", "http://localhost:11317", "https://rest-testnet.ipi.io", "http://user@127.0.0.1:11317"];
    if (origin !== tunnel) denied.push(tunnel);
    for (const url of denied) await expect(fetchJson(url)).rejects.toThrow("approved");
    expect(fetch).toHaveBeenCalledOnce();
  }
});
