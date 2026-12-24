import { sha256 } from "@noble/hashes/sha2.js";
import { base58, bech32, createBase58check } from "@scure/base";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COSMOS_NETWORKS } from "./cosmos-networks.js";
import { fetchJson, fetchText } from "./network.js";
import { WATCH_NETWORKS, WATCH_ORIGINS, watchAddress, watchBalance } from "./watch-networks.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn(), fetchText: vi.fn() }));
const json = vi.mocked(fetchJson);
const text = vi.mocked(fetchText);
beforeEach(() => { vi.resetAllMocks(); });

const sol = base58.encode(Buffer.alloc(32, 7));
const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const classic = "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh";
const legacy = (prefix: number) => createBase58check(sha256).encode(Uint8Array.of(prefix, ...Buffer.alloc(20, 2)));
const tron = legacy(0x41);
const xlm = "G" + "A".repeat(52) + "WHF";
const algo = "A".repeat(52) + "Y5HFKQ";
const ada = (header: number, size = 56) => bech32.encode("addr", bech32.toWords(Uint8Array.of(header, ...Buffer.alloc(size, 1))), 128);
const account = (prefix: string, length = 20) => bech32.encode(prefix, bech32.toWords(Buffer.alloc(length, 1)));
const request = (init?: RequestInit) => JSON.parse(String(init?.body));
const large = "9007199254740993";
const mutate = (address: string) => address.slice(0, -1) + (address.endsWith("a") ? "b" : "a");

describe("watch-only public account input", () => {
  it("only exposes network labels to IPC and unique HTTPS origins to the main process", () => {
    expect(new Set(WATCH_NETWORKS.map(network => network.id)).size).toBe(WATCH_NETWORKS.length);
    for (const network of WATCH_NETWORKS) {
      expect(Object.keys(network)).toEqual(["id", "name", "symbol", "decimals", "exampleHint"]);
    }
    for (const url of WATCH_ORIGINS) {
      expect(new URL(url).origin).toBe(url);
      expect(url.startsWith("https://")).toBe(true);
    }
    expect(new Set(WATCH_ORIGINS).size).toEqual(WATCH_ORIGINS.length);
  });

  it("rejects malformed, wrong-network and secret-sized inputs before any request", async () => {
    for (const [id, input] of [
      ["solana", base58.encode(Buffer.alloc(64))], ["solana", sol + "0"], ["solana", "a".repeat(129)],
      ["xrp", mutate(classic)], ["xrp", tron], ["tron", mutate(tron)], ["dogecoin", legacy(48)],
      ["litecoin", legacy(5)], ["dash", mutate(legacy(76))], ["cosmos", account("osmo")],
      ["osmosis", account("osmo", 32)], ["cosmos", account("cosmos") + "/.."],
      ["stellar", xlm.slice(0, -1) + "E"], ["stellar", "S" + xlm.slice(1)], ["stellar", xlm.toLowerCase()],
      ["algorand", algo.slice(0, -2) + "LQ"], ["algorand", algo.toLowerCase()],
      ["cardano", ada(0)], ["cardano", ada(0x61)], ["cardano", ada(0xe1, 28)], ["cardano", mutate(ada(1))],
      ["__proto__", sol], [undefined, sol], ["https://example.com", sol], ["solana", [sol]],
    ]) await expect(watchBalance(id, input)).rejects.toThrow();
    expect(json).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
  });

  it("accepts Litecoin SegWit v0 and distinct mainnet P2SH prefixes", () => {
    const ltc = bech32.encode("ltc", [0, ...bech32.toWords(Buffer.alloc(20, 1))]);
    expect(watchAddress("litecoin", ltc.toUpperCase())).toBe(ltc);
    expect(() => watchAddress("litecoin", mutate(ltc))).toThrow();
    for (const [id, prefix] of [["litecoin", 50], ["dogecoin", 22], ["dash", 16]] as const) {
      expect(watchAddress(id, legacy(prefix))).toBe(legacy(prefix));
    }
  });
});

describe("shared Cosmos SDK mainnets", () => {
  it("pins a unique immutable native asset and a positive decimal gas price per mainnet", () => {
    expect(Object.isFrozen(COSMOS_NETWORKS)).toBe(true);
    for (const key of ["id", "chainId", "prefix"] as const) {
      expect(new Set(COSMOS_NETWORKS.map(network => network[key])).size).toBe(COSMOS_NETWORKS.length);
    }
    for (const network of COSMOS_NETWORKS) {
      expect(Object.isFrozen(network)).toBe(true);
      expect(network.id).toMatch(/^[a-z0-9-]+$/);
      expect(network.prefix).toMatch(/^[a-z0-9]+$/);
      expect(network.denom).toMatch(/^[a-zA-Z][a-zA-Z0-9]{2,127}$/);
      expect(network.decimals).toBeGreaterThan(0);
      expect(network.decimals).toBeLessThanOrEqual(18);
      expect(network.gasPrice).toMatch(/^(?:0|[1-9]\d{0,19})(?:\.\d{1,18})?$/);
      expect(BigInt(network.gasPrice.replace(".", ""))).toBeGreaterThan(0n);
      expect(new URL(network.origin).origin).toBe(network.origin);
      expect(WATCH_ORIGINS).toContain(network.origin);
    }
    for (const id of ["atomone", "injective", "terra-classic", "xpla", "dymension", "haqq", "sei"]) {
      expect(WATCH_NETWORKS.some(row => row.id === id)).toBe(true);
      expect(COSMOS_NETWORKS.some(row => row.id === id)).toBe(false);
    }
  });

  it.each(COSMOS_NETWORKS)("uses the same network and exact native units for $id", async network => {
    const { id, name, symbol, decimals, prefix, chainId, origin, denom } = network;
    const address = account(prefix);
    expect(WATCH_NETWORKS.find(row => row.id === id)).toEqual({ id, name, symbol, decimals, exampleHint: prefix + "1…" });
    expect(() => watchAddress(id, account(prefix, 32))).toThrow();
    expect(() => watchAddress(id, mutate(address))).toThrow();
    json.mockResolvedValueOnce({ default_node_info: { network: chainId + "-test" } });
    await expect(watchBalance(id, address)).rejects.toThrow(/network/);
    const info = origin + "/cosmos/base/tendermint/v1beta1/node_info";
    expect(json.mock.calls.map(([url]) => url)).toEqual([info]);

    const max = ((1n << 256n) - 1n).toString();
    json.mockResolvedValueOnce({ default_node_info: { network: chainId } })
      .mockResolvedValueOnce({ balance: { denom, amount: max } });
    await expect(watchBalance(id, address.toUpperCase())).resolves.toBe(max);
    expect(json.mock.calls.map(([url]) => url)).toEqual([
      info, info, origin + "/cosmos/bank/v1beta1/balances/" + address + "/by_denom?denom=" + denom,
    ]);
  });
});

describe("read-only balance requests", () => {
  it("checks Solana genesis before sending an address and reads finalized uint64 lamports exactly", async () => {
    json.mockImplementation(async (_url, init) => ({ id: request(init).id, jsonrpc: "2.0", result: genesis }));
    text.mockImplementation(async (_url, init) =>
      `{"jsonrpc":"2.0","id":${request(init).id},"result":{"context":{"slot":123},"value":${large}}}`);
    expect(await watchBalance("solana", " " + sol)).toBe(large);
    expect(request(json.mock.calls[0][1])).toMatchObject({ method: "getGenesisHash", params: [] });
    expect(request(text.mock.calls[0][1])).toMatchObject({ method: "getBalance", params: [sol, { commitment: "finalized" }] });
    for (const bad of ["-1", "1.5", "1e2", "18446744073709551616", '"1"', "null"]) {
      text.mockImplementationOnce(async (_url, init) =>
        `{"jsonrpc":"2.0","id":${request(init).id},"result":{"context":{"slot":1},"value":${bad}}}`);
      await expect(watchBalance("solana", sol)).rejects.toThrow();
    }
  });

  it("rejects wrong genesis, mismatched RPC IDs, errors and unvalidated ledgers", async () => {
    json.mockImplementationOnce(async (_url, init) => ({ id: request(init).id, jsonrpc: "2.0", result: "testnet" }))
      .mockResolvedValueOnce({ id: -1, jsonrpc: "2.0", result: genesis })
      .mockImplementationOnce(async (_url, init) => ({ id: request(init).id, jsonrpc: "2.0", result: genesis, error: {} }));
    for (let i = 0; i < 3; i++) await expect(watchBalance("solana", sol)).rejects.toThrow();
    expect(text).not.toHaveBeenCalled();
    json.mockResolvedValueOnce({ result: { status: "success", info: { network_id: 1 } } });
    await expect(watchBalance("xrp", classic)).rejects.toThrow(/network/);
    expect(json).toHaveBeenCalledTimes(4);
  });

  it("matches the classic XRPL account and validated ledger before displaying drops", async () => {
    for (const [address, validated] of [[classic, false], ["another", true], [classic, true]] as const) {
      json.mockResolvedValueOnce({ result: { status: "success", info: { network_id: 0 } } })
        .mockResolvedValueOnce({ result: { status: "success", validated, account_data: { Account: address, Balance: large } } });
      const result = watchBalance("xrp", classic);
      if (address === classic && validated) expect(await result).toBe(large);
      else await expect(result).rejects.toThrow();
    }
    expect(request(json.mock.calls[1][1])).toMatchObject({ method: "account_info",
      params: [{ account: classic, ledger_index: "validated" }] });
  });

  it("distinguishes an inactive XRP address from provider errors without returning a balance", async () => {
    const mainnet = { result: { status: "success", info: { network_id: 0 } } };
    const missing = { status: "error", error: "actNotFound", error_message: "untrusted diagnostic" };
    for (const result of [missing, { ...missing, validated: true }]) {
      json.mockResolvedValueOnce(mainnet).mockResolvedValueOnce({ result });
      await expect(watchBalance("xrp", classic)).rejects.toThrow(/^XRP address is not activated on the ledger yet$/);
    }
    json.mockResolvedValueOnce({ result: missing });
    await expect(watchBalance("xrp", classic)).rejects.toThrow("Invalid balance response");
    for (const reply of [
      { result: { ...missing, error: "lgrNotFound" } }, { result: { ...missing, validated: false } },
      { result: { ...missing, status: "success" } }, { error: "unavailable", result: missing },
    ]) {
      json.mockResolvedValueOnce(mainnet).mockResolvedValueOnce(reply);
      await expect(watchBalance("xrp", classic)).rejects.toThrow("Invalid balance response");
    }
  });

  it("converts a checked TRON address to the 20-byte JSON-RPC account and keeps sun", async () => {
    json.mockImplementation(async (_url, init) => {
      const { id, method } = request(init);
      return { jsonrpc: "2.0", id, result: method === "eth_chainId" ? "0x2b6653dc" : "0x20000000000001" };
    });
    expect(await watchBalance("tron", tron)).toBe(large);
    expect(request(json.mock.calls[1][1])).toMatchObject({ method: "eth_getBalance", params: ["0x" + "02".repeat(20), "latest"] });
  });

  it("uses only the queried Cardano address on the mainnet genesis", async () => {
    const genesis = [{ networkid: "Mainnet", networkmagic: "764824073" }];
    const address = ada(1);
    expect(watchAddress("cardano", ada(0x61, 28))).toEqual(ada(0x61, 28));
    json.mockResolvedValueOnce(genesis).mockResolvedValueOnce([{ address, balance: large }])
      .mockResolvedValueOnce(genesis).mockResolvedValueOnce([{ address: ada(0x31), balance: large }])
      .mockResolvedValueOnce([{ networkid: "Mainnet", networkmagic: "1" }]);
    expect(await watchBalance("cardano", address.toUpperCase())).toBe(large);
    expect(request(json.mock.calls[1][1])).toEqual({ _addresses: [address] });
    await expect(watchBalance("cardano", address)).rejects.toThrow();
    await expect(watchBalance("cardano", address)).rejects.toThrow(/network/);
    expect(json).toHaveBeenCalledTimes(5);
  });

  it("checks the Stellar passphrase and converts only native XLM to integral stroops", async () => {
    const root = { network_passphrase: "Public Global Stellar Network ; September 2015" };
    const native = { asset_type: "native", balance: "900719925.4740993" };
    const other = { asset_type: "credit_alphanum4", balance: "0.001" };
    json.mockResolvedValueOnce(root).mockResolvedValueOnce({ account_id: xlm, balances: [other, native] });
    expect(await watchBalance("stellar", xlm)).toEqual(large);
    for (const balances of [[other], [native, native], [{ ...native, balance: "1.00000001" }], [{ ...native, balance: "922337203685.4775808" }]]) {
      json.mockResolvedValueOnce(root).mockResolvedValueOnce({ account_id: xlm, balances });
      await expect(watchBalance("stellar", xlm)).rejects.toThrow();
    }
    json.mockResolvedValueOnce({ network_passphrase: "Test SDF Network ; September 2015" });
    await expect(watchBalance("stellar", xlm)).rejects.toThrow(/network/);
  });

  it("matches the Algorand account and checks both genesis fields before querying microAlgos", async () => {
    const params = { "genesis-id": "mainnet-v1.0", "genesis-hash": "wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=" };
    json.mockResolvedValueOnce(params).mockResolvedValueOnce({ ...params, "genesis-hash": "other" })
      .mockResolvedValueOnce({ ...params, "genesis-id": "testnet-v1.0" });
    text.mockResolvedValueOnce(`{"address":"${algo}","amount":${large}}`);
    expect(await watchBalance("algorand", algo)).toBe(large);
    await expect(watchBalance("algorand", algo)).rejects.toThrow(/network/);
    await expect(watchBalance("algorand", algo)).rejects.toThrow(/network/);
    expect(text).toHaveBeenCalledTimes(1);
  });

  it.each([["dogecoin", "DOGE", 30], ["litecoin", "LTC", 48], ["dash", "DASH", 76]] as const)(
    "matches %s chain and address and ignores unconfirmed value", async (id, symbol, prefix) => {
      const address = legacy(prefix);
      const url = "https://api.blockcypher.com/v1/" + symbol.toLowerCase() + "/main";
      json.mockResolvedValue({ name: symbol + ".main" });
      text.mockResolvedValueOnce(`{"address":"${address}","balance":${large},"final_balance":5}`)
        .mockResolvedValueOnce('{"address":"wrong","balance":1}');
      expect(await watchBalance(id, address)).toBe(large);
      expect(text.mock.calls[0][0]).toBe(url + "/addrs/" + address + "/balance");
      await expect(watchBalance(id, address)).rejects.toThrow();
    },
  );

  it.each([
    ["cosmos", "cosmoshub-4", "cosmos", "uatom", 6],
    ["osmosis", "osmosis-1", "osmo", "uosmo", 6],
    ["akash", "akashnet-2", "akash", "uakt", 6],
    ["atomone", "atomone-1", "atone", "uatone", 6],
    ["axelar", "axelar-dojo-1", "axelar", "uaxl", 6],
    ["babylon", "bbn-1", "bbn", "ubbn", 6],
    ["celestia", "celestia", "celestia", "utia", 6],
    ["cheqd", "cheqd-mainnet-1", "cheqd", "ncheq", 9],
    ["chihuahua", "chihuahua-1", "chihuahua", "uhuahua", 6],
    ["xpla", "dimension_37-1", "xpla", "axpla", 18],
    ["cro-chain", "crypto-org-chain-mainnet-1", "cro", "basecro", 8],
    ["dora", "vota-ash", "dora", "peaka", 18],
    ["dydx", "dydx-mainnet-1", "dydx", "adydx", 18],
    ["dymension", "dymension_1100-1", "dym", "adym", 18],
    ["fetch", "fetchhub-4", "fetch", "afet", 18],
    ["haqq", "haqq_11235-1", "haqq", "aISLM", 18],
    ["injective", "injective-1", "inj", "inj", 18],
    ["juno", "juno-1", "juno", "ujuno", 6],
    ["kava", "kava_2222-10", "kava", "ukava", 6],
    ["nibiru", "cataclysm-1", "nibi", "unibi", 6],
    ["oraichain", "Oraichain", "orai", "orai", 6],
    ["persistence", "core-1", "persistence", "uxprt", 6],
    ["saga", "ssc-1", "saga", "usaga", 6],
    ["sei", "pacific-1", "sei", "usei", 6],
    ["sentinel", "sentinelhub-2", "sent", "udvpn", 6],
    ["shentu", "shentu-2.2", "shentu", "uctk", 6],
    ["terra", "phoenix-1", "terra", "uluna", 6],
    ["terra-classic", "columbus-5", "terra", "uluna", 6],
    ["coreum", "coreum-mainnet-1", "core", "ucore", 6],
  ] as const)("checks %s by chain ID and base denomination", async (id, chain, prefix, denom, decimals) => {
    const address = account(prefix);
    const entry = WATCH_NETWORKS.find(network => network.id === id);
    expect(entry?.decimals).toBe(decimals);
    json.mockResolvedValueOnce({ default_node_info: { network: chain } })
      .mockResolvedValueOnce({ balance: { denom, amount: large } });
    expect(await watchBalance(id, address)).toBe(large);
    const url = new URL(json.mock.calls[0][0]);
    expect(WATCH_ORIGINS).toContain(url.origin);
    expect(json.mock.calls[1][0]).toBe(url.origin + "/cosmos/bank/v1beta1/balances/" + address + "/by_denom?denom=" + denom);
  });

  it("requires the matching Cosmos chain and exact denomination, including shared Terra prefixes", async () => {
    const address = account("cosmos");
    json.mockResolvedValueOnce({ default_node_info: { network: "cosmoshub-4" } })
      .mockResolvedValueOnce({ balance: { denom: "uatom", amount: large } });
    expect(await watchBalance("cosmos", address.toUpperCase())).toBe(large);
    expect(json.mock.calls.map(([url]) => url)).toEqual([
      "https://cosmos-rest.publicnode.com/cosmos/base/tendermint/v1beta1/node_info",
      "https://cosmos-rest.publicnode.com/cosmos/bank/v1beta1/balances/" + address + "/by_denom?denom=uatom",
    ]);
    json.mockResolvedValueOnce({ default_node_info: { network: "phoenix-1" } });
    await expect(watchBalance("terra-classic", account("terra"))).rejects.toThrow(/network/);
    expect(json).toHaveBeenCalledTimes(3);
    for (const bad of [{ denom: "uatom", amount: "1" }, { denom: "uosmo", amount: 1 }, { denom: "uosmo", amount: "-1" }]) {
      json.mockResolvedValueOnce({ default_node_info: { network: "osmosis-1" } }).mockResolvedValueOnce({ balance: bad });
      await expect(watchBalance("osmosis", account("osmo"))).rejects.toThrow();
    }
  });
});
