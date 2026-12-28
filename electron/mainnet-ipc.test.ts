import { cardFixture } from "./fixtures/card-ipc.js";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { base58, bech32 } from "@scure/base";
import { computeAddress, hexlify, keccak256, Transaction } from "ethers";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import type { MainnetReview } from "./mainnet-types.js";
import { evmNetwork } from "./evm-networks.js";
import type { AssetCatalog } from "./evm-types.js";
import { NATIVE_COINS } from "./native-coins.js";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("combines Bitcoin chain and mempool amounts exactly and rejects either negative balance", async () => {
  const { invoke } = cardFixture();
  const address = bech32.encode("bc", [0, ...bech32.toWords(Buffer.alloc(20, 1))]);
  const chain_stats = { funded_txo_sum: "9007199254740993", spent_txo_sum: "9007199254740990" };
  const mempool_stats = { funded_txo_sum: 2, spent_txo_sum: 4 };
  vi.doMock("./network.js", () => ({ fetchJson: async () => ({ chain_stats, mempool_stats }), fetchText: vi.fn() }));
  await import("./main.js");
  const balance = () => invoke("chains:balance", "bitcoin", address);
  await expect(balance()).resolves.toMatchObject({ amount: "1" });
  mempool_stats.spent_txo_sum = 6;
  await expect(balance()).rejects.toThrow("Malformed Bitcoin balance");
  mempool_stats.spent_txo_sum = 0;
  chain_stats.funded_txo_sum = "9007199254740989";
  await expect(balance()).rejects.toThrow("Malformed Bitcoin balance");
});

it("keeps the NFT inventory scoped to the current card and drops results after logout", async () => {
  const { invoke, signatures } = cardFixture();
  const pinned = { collection: "test" };
  const readNftDeployment = vi.fn(async () => null);
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const nftPage = vi.fn(async (_config, _owner, _cursor, requireSession) => {
    started.resolve();
    await release.promise;
    requireSession();
  });
  vi.stubEnv("IPI_WALLET_NFT_DEPLOYMENT", undefined);
  vi.doMock("./nft-inventory.js", () => ({ readNftDeployment, nftPage, financeDigital: pinned }));
  onTestFinished(() => { vi.doUnmock("./nft-inventory.js"); });
  await import("./main.js");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  await expect(invoke("assets:nfts", "other-card")).rejects.toThrow("changed");
  expect(readNftDeployment).not.toHaveBeenCalled();
  const pending = invoke("assets:nfts", owner, "token-8", "https://ignored.example");
  await started.promise;
  expect(readNftDeployment).toHaveBeenCalledWith(undefined, null);
  expect(nftPage).toHaveBeenCalledWith(pinned, owner, "token-8", expect.any(Function));
  await invoke("wallet:logout");
  release.resolve();
  await expect(pending).rejects.toThrow("session changed");
  expect(signatures).toEqual([]);
});

it.each([
  [1, false, false], [1, true, false], [137, false, true], [137, true, false], [137, true, true],
] as const)("gates chain %s with mainnet=%s and multichain=%s", async (chainId, mainnet, multi) => {
  vi.stubEnv("IPI_WALLET_MAINNET_SEND", mainnet ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_MULTICHAIN_SEND", multi ? "1" : undefined);
  const target = chainId === 1 ? undefined : { chainId, contract: null };
  const enabled = mainnet && (chainId === 1 || multi);
  const { invoke, ethereum, recipient, credential, salt, signatures } = cardFixture();
  const submitted: string[] = [];
  const rpc = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "https://api.mainnet.solana.com") {
      const { id, method } = JSON.parse(String(init?.body));
      expect(method).toBe("getGenesisHash");
      return { jsonrpc: "2.0", id, result: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d" };
    }
    if (url !== evmNetwork(chainId).rpc || init?.method !== "POST") throw new Error("Unexpected request");
    const { id, method, params } = JSON.parse(String(init.body));
    const replies: Record<string, unknown> = {
      eth_chainId: "0x" + chainId.toString(16), eth_estimateGas: "0x5208", eth_getBalance: "0xde0b6b3a7640000", eth_getCode: "0x", eth_getTransactionCount: "0x3",
      eth_maxPriorityFeePerGas: "0x3b9aca00", eth_feeHistory: { baseFeePerGas: ["0x3b9aca00", "0x3b9aca00"] },
    };
    if (method === "eth_sendRawTransaction") {
      submitted.push(params[0]);
      return { jsonrpc: "2.0", id, result: keccak256(params[0]) };
    }
    return { jsonrpc: "2.0", id, result: replies[method] };
  });
  const fetchText = vi.fn(async (_url: string, init: RequestInit) => {
    const { id, method, params } = JSON.parse(String(init.body));
    expect(method).toBe("getBalance");
    expect(params[0]).toBe("1".repeat(32));
    return JSON.stringify({ jsonrpc: "2.0", id, result: { context: { slot: 1 }, value: 12345 } });
  });
  vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText }));
  await import("./main.js");

  const catalog = await invoke("assets:catalog") as AssetCatalog;
  expect(catalog.evm.find(row => row.chainId === 137)).toEqual({ name: "Polygon PoS", chainId: 137, symbol: "POL", transfers: true });
  expect(catalog.watch.some(row => row.id === "solana")).toBe(true);
  expect(JSON.stringify(catalog)).not.toContain("https:");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  const address = computeAddress(hexlify(ethereum.publicKey));
  const asset = { chainId, contract: null };
  await expect(invoke("assets:evm-balance", owner, recipient, asset)).rejects.toThrow("matching");
  await expect(invoke("assets:evm-balance", "other-card", address, asset)).rejects.toThrow("changed");
  await expect(invoke("assets:evm-balance", owner, address, { ...asset, url: "https://example.com" })).rejects.toThrow();
  await expect(invoke("assets:watch-balance", owner, "solana", "invalid address")).rejects.toThrow("Invalid Solana");
  await expect(invoke("assets:watch-balance", "other-card", "solana", "1".repeat(32))).rejects.toThrow("changed");
  await expect(invoke("mainnet:review", "bitcoin", recipient, "1", asset)).rejects.toThrow("Bitcoin");
  await expect(invoke("mainnet:review", "ethereum", recipient, "1", { chainId: 8453, contract: null })).rejects.toThrow("only");
  await expect(invoke("mainnet:review", "ethereum", recipient, "1", { chainId, contract: recipient })).rejects.toThrow("Custom");
  expect(rpc).not.toHaveBeenCalled();
  expect(await invoke("assets:watch-balance", owner, "solana", "1".repeat(32))).toEqual({
    id: "solana", address: "1".repeat(32), balance: "12345",
  });
  expect(await invoke("assets:evm-balance", owner, address, asset)).toMatchObject({
    ...asset, address, balance: "1000000000000000000", symbol: evmNetwork(chainId).symbol,
  });
  expect(await invoke("mainnet:enabled")).toBe(mainnet);
  expect(await invoke("mainnet:enabled", target)).toBe(enabled);
  const { contract } = catalog.tokens.find(t => t.chainId === 1)!;
  expect(await invoke("mainnet:enabled", { chainId: 1, contract })).toBe(mainnet && multi);
  const review = await invoke("mainnet:review", "ethereum", recipient, "0.125", target) as MainnetReview;
  expect(review.asset).toMatchObject(asset);
  const execute = () => invoke("mainnet:execute", "ethereum", review.reviewId, credential, salt, target);
  if (!enabled) {
    const before = rpc.mock.calls.length;
    await expect(execute()).rejects.toThrow("disabled");
    expect(rpc).toHaveBeenCalledTimes(before);
    if (mainnet) {
      // Omitting the Polygon target must not fall through to the older ETH permission.
      await expect(invoke("mainnet:execute", "ethereum", review.reviewId, credential, salt)).rejects.toThrow("changed");
    }
    expect(signatures).toHaveLength(0);
    expect(submitted).toHaveLength(0);
    return;
  }
  const result = await execute();
  await expect(execute()).rejects.toThrow("already used");
  expect(submitted).toHaveLength(1);
  const signed = Transaction.from(submitted[0]);
  expect(signed).toMatchObject({
    type: 2, chainId: BigInt(chainId), nonce: 3, from: computeAddress(hexlify(ethereum.publicKey)), to: recipient,
    value: 125000000000000000n, data: "0x", gasLimit: 21000n,
  });
  expect(signatures).toEqual([["ethereum", credential, signed.unsignedHash.slice(2), salt]]);
  expect(result).toEqual({ ...review, state: "submitted", txHash: signed.hash });
  expect(await invoke("mainnet:history", "ethereum", target)).toEqual([result]);
  expect(await invoke("mainnet:history", "ethereum", { chainId: chainId === 1 ? 137 : 1, contract: null })).toEqual([]);
  expect(await invoke("mainnet:history", "bitcoin")).toEqual([]);
  const pending = invoke("assets:evm-balance", owner, address, asset);
  await invoke("wallet:logout");
  await expect(pending).rejects.toThrow("session changed");
});

function nativeFlags(mainnet: boolean, native: boolean, multi: boolean, token?: string) {
  vi.stubEnv("IPI_WALLET_MAINNET_SEND", mainnet ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_NATIVE_SEND", native ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_MULTICHAIN_SEND", multi ? "1" : undefined);
  vi.stubEnv("IPI_WALLET_BLOCKCYPHER_TOKEN", token);
}

const providerToken = "a".repeat(32);
const profiles = { xrp: "ethereum", tron: "ethereum", litecoin: "ethereum", dogecoin: "bitcoin", dash: "ethereum" };

it.each([
  [false, false, false, undefined],
  [false, true, true, providerToken],
  [true, false, true, providerToken],
  [true, true, false, undefined],
  [true, true, true, "invalid"],
  [true, true, false, providerToken],
] as const)("gates native IPC separately with mainnet=%s native=%s multi=%s token=%s",
  async (mainnet, native, multi, token) => {
    nativeFlags(mainnet, native, multi, token);
    const { invoke, signatures, credential, salt } = cardFixture();
    const rpc = vi.fn();
    vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: rpc }));
    await import("./main.js");
    for (const [id, profile] of Object.entries(profiles)) {
      const expected = mainnet && native && (id === "xrp" || id === "tron" || token === providerToken);
      const target = { native: id };
      expect(await invoke("mainnet:enabled", target)).toBe(expected);
      if (!expected) {
        await expect(invoke("mainnet:execute", profile, "unused", credential, salt, target)).rejects.toThrow("disabled");
      }
      const wrong = profile === "ethereum" ? "bitcoin" : "ethereum";
      await expect(invoke("mainnet:review", wrong, "invalid", "1", target)).rejects.toThrow("profile");
    }
    await expect(invoke("mainnet:enabled", { native: "solana" })).rejects.toThrow("Unsupported");
    await expect(invoke("mainnet:enabled", { native: "tron", tag: 0 })).rejects.toThrow("tag");
    expect(rpc).not.toHaveBeenCalled();
    expect(signatures).toHaveLength(0);
  });

function sampleKey(n: number) {
  const secretKey = Uint8Array.from([...new Uint8Array(31), n]);
  return { secretKey, publicKey: secp256k1.getPublicKey(secretKey) };
}

const xrpSender = "rBgGZ9tc4him9KBzD8fKFiQz3fSZpaSwMH";

it("derives only requested native addresses after validating the whole list and session", async () => {
  const { invoke, signatures } = cardFixture(sampleKey(1), sampleKey(2));
  const derive = vi.spyOn(await import("./native-assets.js"), "nativeAddress");
  onTestFinished(() => { derive.mockRestore(); });
  await import("./main.js");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  await expect(invoke("assets:native-addresses", "other-card", ["xrp"])).rejects.toThrow("changed");
  for (const invalid of ["xrp", null, {}, ["xrp", "solana"], ["xrp", 1], ["__proto__"], new Array(NATIVE_COINS.length + 1).fill("xrp")]) {
    await expect(invoke("assets:native-addresses", owner, invalid)).rejects.toThrow("native");
  }
  expect(await invoke("assets:native-addresses", owner, [])).toEqual({});
  expect(derive).not.toHaveBeenCalled();
  expect(await invoke("assets:native-addresses", owner, ["xrp", "dogecoin", "xrp"])).toEqual({
    xrp: xrpSender, dogecoin: "D5kTEGxmas71USKAcAaJptKjq8NJc6EK8C",
  });
  expect(derive.mock.calls.map(([id]) => id)).toEqual(["xrp", "dogecoin"]);
  derive.mockClear();
  await invoke("assets:copy-native", owner, "xrp", xrpSender);
  await invoke("mainnet:history", "ethereum", { native: "tron" });
  expect(derive.mock.calls.map(([id]) => id)).toEqual(["xrp", "tron"]);
  expect(signatures).toEqual([]);
});

it("returns public addresses for the matching card profiles and binds Solana reads to the active session", async () => {
  const { invoke, signatures, writeText } = cardFixture(sampleKey(1), sampleKey(2));
  const ownerAddress = base58.encode(Buffer.alloc(32, 3));
  const mint = base58.encode(Buffer.alloc(32, 4));
  const spl = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
  const rpc = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://api.mainnet.solana.com");
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => ({ id, jsonrpc: "2.0", result });
    if (method === "getGenesisHash") return reply("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d");
    expect(method).toBe("getTokenAccountsByOwner");
    expect(params[0]).toBe(ownerAddress);
    const token = {
      pubkey: base58.encode(Buffer.alloc(32, 5)),
      account: { owner: spl, executable: false, data: { parsed: { type: "account", info: {
        mint, owner: ownerAddress, state: "initialized", tokenAmount: { amount: "123456789", decimals: 8 },
      } } } },
    };
    return reply({ context: { slot: 1 }, value: params[1].programId === spl ? [token] : [] });
  });
  vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: vi.fn() }));
  await import("./main.js");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  await expect(invoke("assets:native-addresses", "other-card")).rejects.toThrow("changed");
  await expect(invoke("assets:solana-tokens", "other-card", ownerAddress)).rejects.toThrow("changed");
  await expect(invoke("assets:solana-tokens", owner, "bad key")).rejects.toThrow("address");
  expect(await invoke("assets:native-addresses", owner)).toMatchObject({
    cosmos: "cosmos1w508d6qejxtdg4y5r3zarvary0c5xw7k6ah60c",
    xrp: xrpSender, tron: "TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC",
    litecoin: "ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9", dogecoin: "D5kTEGxmas71USKAcAaJptKjq8NJc6EK8C",
  });
  expect(rpc).not.toHaveBeenCalled();
  await expect(invoke("assets:copy-native", "other-card", "xrp", xrpSender)).rejects.toThrow("changed");
  await expect(invoke("assets:copy-native", owner, "tron", xrpSender)).rejects.toThrow("changed");
  await expect(invoke("assets:copy-native", owner, "solana", ownerAddress)).rejects.toThrow("Unsupported");
  expect(writeText).not.toHaveBeenCalled();
  await invoke("assets:copy-native", owner, "xrp", xrpSender);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(xrpSender);
  expect(await invoke("assets:solana-tokens", owner, ownerAddress)).toEqual([
    { program: "SPL", mint, balance: "123456789", decimals: 8 },
  ]);
  expect(rpc).toHaveBeenCalledTimes(3);
  const pending = invoke("assets:solana-tokens", owner, ownerAddress);
  await invoke("wallet:logout");
  await expect(pending).rejects.toThrow("session changed");
  expect(signatures).toHaveLength(0);
});

it("binds XRP tag zero to the reviewed payment, signed bytes, nonce and per-network history", async () => {
  nativeFlags(true, true, false);
  const { invoke, signatures, credential, salt } = cardFixture(sampleKey(1), sampleKey(2));
  // Match the independent XRPL vector in native-xrp.test.ts through the full IPC path.
  const recipient = "rcM6pp3HTU5AS3Z122kH3w3AzerJRnZ1P";
  const digest = "f6995d72516290f0ce60876d19c84502f8d95aa4dcd3c4de3016e4223a394030";
  const txHash = "0887a1fc2a9ea7711b2121eb56a494f7c0ff43b4a3f1a9e5e60954313db03084";
  const ledger = {
    seq: 108900000, hash: "AB".repeat(32), close_time: Math.floor(Date.now() / 1000) - 946_684_800,
    reserve_base: 1_000_000, reserve_inc: 200_000, base_fee: 10,
  };
  const open = ledger.seq + 2;
  const submitted: string[] = [];
  const rpc = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe("https://s1.ripple.com:51234");
    const { method, params: [arg] } = JSON.parse(String(init.body));
    const reply = (data: object) => ({ result: { status: "success", ...data } });
    switch (method) {
      case "server_state":
        return reply({ state: { server_state: "full", network_id: 0, validated_ledger: ledger } });
      case "fee":
        return reply({ ledger_current_index: open, drops: { base_fee: "10", minimum_fee: "10", open_ledger_fee: "10" } });
      case "account_info":
        expect([xrpSender, recipient]).toContain(arg.account);
        return reply({
          ...(arg.queue ? { ledger_current_index: open, queue_data: { txn_count: 0 } } :
            { ledger_hash: ledger.hash, ledger_index: ledger.seq, validated: true }),
          account_data: {
            Account: arg.account, LedgerEntryType: "AccountRoot", Flags: arg.account === recipient ? 0x20000 : 0,
            Sequence: 12345, OwnerCount: 2, Balance: "3000000",
          },
        });
      case "submit":
        submitted.push(arg.tx_blob);
        return reply({
          engine_result: "tesSUCCESS", engine_result_code: 0, accepted: true, applied: true, broadcast: true, queued: false,
          tx_blob: arg.tx_blob, tx_json: { hash: txHash.toUpperCase() },
        });
      default: throw new Error("Unexpected RPC call");
    }
  });
  vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: vi.fn() }));
  await import("./main.js");
  const target = { native: "xrp", tag: 0 };
  const review = (asset: object) => invoke("mainnet:review", "ethereum", recipient, "1.234567", asset) as Promise<MainnetReview>;
  const execute = (id: string, asset?: object) => invoke("mainnet:execute", "ethereum", id, credential, salt, asset);
  await expect(review({ native: "xrp" })).rejects.toThrow("tag");
  for (const wrong of [undefined, { native: "xrp" }, { ...target, tag: 1 }, { native: "tron" }]) {
    const plan = await review(target);
    const before = rpc.mock.calls.length;
    await expect(execute(plan.reviewId, wrong)).rejects.toThrow("changed");
    expect(rpc).toHaveBeenCalledTimes(before);
  }
  expect(signatures).toHaveLength(0);
  expect(submitted).toHaveLength(0);
  const plan = await review(target);
  expect(plan).toMatchObject({
    coin: { native: "xrp", tag: 0 }, chain: "ethereum", sender: xrpSender, recipient,
    amount: "1234567", fee: "10", total: "1234577",
  });
  expect(plan.asset).toBeUndefined();
  const result = await execute(plan.reviewId, target);
  expect(result).toEqual({ ...plan, state: "submitted", txHash });
  expect(submitted[0]).toMatch(/^120000228000000024000030392E00000000201B/);
  await expect(execute(plan.reviewId, target)).rejects.toThrow("already used");
  await expect(review({ ...target, tag: 1 })).rejects.toThrow("already submitted");
  expect(signatures).toEqual([["ethereum", credential, digest, salt]]);
  expect(submitted).toHaveLength(1);
  expect(await invoke("mainnet:history", "ethereum", { native: "xrp" })).toEqual([result]);
  for (const asset of [undefined, { native: "tron" }, { native: "litecoin" }, { chainId: 137, contract: null }]) {
    expect(await invoke("mainnet:history", "ethereum", asset)).toEqual([]);
  }
  expect(await invoke("mainnet:history", "bitcoin", { native: "dogecoin" })).toEqual([]);
  await invoke("wallet:logout");
  expect(await invoke("mainnet:history", "ethereum", target)).toEqual([]);
});

it.each([[false, false], [true, false], [false, true], [true, true]])(
  "binds the selected Cosmos chain and memo to the card, mainnet=%s cosmos=%s", async (mainnet, cosmos) => {
    nativeFlags(mainnet, true, true);
    vi.stubEnv("IPI_WALLET_COSMOS_SEND", cosmos ? "1" : undefined);
    const { invoke, credential, salt, signatures, writeText } = cardFixture(sampleKey(1));
    const target = { native: "cosmos", memo: "001  425" };
    const calls: string[] = [];
    const submissions: Buffer[] = [];
    const rpc = vi.fn(async (url: string, init?: RequestInit) => {
      const net = COSMOS_NETWORKS.find(n => n.id === "cosmos")!;
      expect(url.startsWith(net.origin + "/cosmos/")).toBe(true);
      calls.push(url);
      if (url.endsWith("/node_info")) return { default_node_info: { network: net.chainId } };
      if (url.endsWith("/syncing")) return { syncing: false };
      if (url.includes("/validatorsets/")) return { block_height: "3500" };
      if (url.endsWith("/accounts/" + sender)) return { account: {
        "@type": "/cosmos.auth.v1beta1.BaseAccount", address: sender, pub_key: null, sequence: "0", account_number: "15",
      } };
      if (url.endsWith(sender + "/by_denom?denom=uatom")) return { balance: { denom: "uatom", amount: "9999999" } };
      if (url.endsWith("/simulate")) return { gas_info: { gas_used: "72500" } };
      if (!url.endsWith("/txs")) throw new Error("Unexpected Cosmos route");
      const bytes = Buffer.from(JSON.parse(String(init?.body)).tx_bytes, "base64");
      submissions.push(bytes);
      return { tx_response: { txhash: createHash("sha256").update(bytes).digest("hex"), code: 0, height: "0" } };
    });
    vi.doMock("./network.js", () => ({ fetchJson: rpc, fetchText: vi.fn() }));
    const { cosmosAddress } = await import("./native-cosmos.js");
    const { COSMOS_NETWORKS } = await import("./cosmos-networks.js");
    const { createHash } = await import("node:crypto");
    const { TxRaw, TxBody } = await import("cosmjs-types/cosmos/tx/v1beta1/tx");
    const sender = cosmosAddress("cosmos", sampleKey(1).publicKey);
    const recipient = cosmosAddress("cosmos", sampleKey(2).publicKey);
    await import("./main.js");
    const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
    const addresses = await invoke("assets:native-addresses", owner) as Record<string, string>;
    for (const net of COSMOS_NETWORKS) {
      expect(addresses[net.id]).toBe(cosmosAddress(net.id, sampleKey(1).publicKey));
      expect(await invoke("mainnet:enabled", { native: net.id })).toBe(mainnet && cosmos);
    }
    await invoke("assets:copy-native", owner, "cosmos", sender);
    expect(writeText).toHaveBeenCalledWith(sender);
    expect(calls).toHaveLength(0);
    const review = () => invoke("mainnet:review", "ethereum", recipient, "1.25", target) as Promise<MainnetReview>;
    const execute = (r: MainnetReview, choice = target) =>
      invoke("mainnet:execute", "ethereum", r.reviewId, credential, salt, choice);
    const first = await review();
    expect(first).toMatchObject({ coin: target, sender, recipient, amount: "1250000", fee: "2538" });
    if (!mainnet || !cosmos) {
      await expect(execute(first)).rejects.toThrow("disabled");
      expect(signatures).toHaveLength(0);
      expect(submissions).toHaveLength(0);
      return;
    }
    await expect(execute(first, { ...target, memo: "001 425" })).rejects.toThrow("changed");
    await expect(execute(await review(), { ...target, native: "osmosis" })).rejects.toThrow("changed");
    expect(signatures).toHaveLength(0);
    const receipt = await execute(await review());
    expect(receipt).toMatchObject({ state: "submitted", coin: target });
    expect(signatures).toHaveLength(1);
    expect(signatures[0][0]).toBe("ethereum");
    expect(submissions).toHaveLength(1);
    expect(TxBody.decode(TxRaw.decode(submissions[0]).bodyBytes).memo).toBe(target.memo);
    expect(await invoke("mainnet:history", "ethereum", { native: "cosmos" })).toEqual([receipt]);
    expect(await invoke("mainnet:history", "ethereum", { native: "osmosis" })).toEqual([]);
  },
);

it("reviews portfolio changes only for the open card and never accepts a renderer catalogue", async () => {
  const { invoke, signatures, ethereum } = cardFixture();
  const address = computeAddress(hexlify(ethereum.publicKey));
  const contract = "0x" + "34".repeat(20);
  const response = {
    address, contract, chainId: 137, name: "Polygon", nativeSymbol: "POL", known: false, symbol: "DEMO", decimals: 8, balance: "1",
  };
  const earlier = Promise.withResolvers<typeof response>();
  const balance = vi.spyOn(await import("./evm-assets.js"), "evmBalance")
    .mockReturnValueOnce(earlier.promise).mockResolvedValue(response);
  onTestFinished(() => { balance.mockRestore(); });
  await import("./main.js");
  const { account: { address: owner } } = await invoke("wallet:status") as { account: { address: string } };
  const token = { operation: "add", entry: { networkKey: "evm-137", contract }, checked: "evm-137:" + contract };
  await expect(invoke("assets:portfolio", owner, null, token)).rejects.toThrow("Check");
  expect(balance).not.toHaveBeenCalled();
  const other = "0x" + "56".repeat(20);
  const pending = invoke("assets:evm-balance", owner, address, { chainId: 137, contract: other });
  await invoke("assets:evm-balance", owner, address, { chainId: 137, contract });
  earlier.resolve({ ...response, contract: other });
  await pending;
  await expect(invoke("assets:portfolio", owner, null, token)).resolves.toMatchObject({ accounts: [{ custom: true }] });
  await expect(invoke("assets:portfolio", owner, null, {
    operation: "add", entry: { networkKey: "evm-137", contract: other },
  })).rejects.toThrow("Check");
  const request = { operation: "add", entry: { networkKey: "xrp" } };
  await expect(invoke("assets:portfolio", "other-card", null, request)).rejects.toThrow("changed");
  await expect(invoke("assets:portfolio", owner, null, request)).resolves.toMatchObject({ entries: [request.entry] });
  const unknown = { operation: "add", entry: { networkKey: "evm-123456789" } };
  await expect(invoke("assets:portfolio", owner, null, unknown, { evm: [{ chainId: 123456789 }] })).rejects.toThrow("unavailable");
  await invoke("wallet:logout");
  await expect(invoke("assets:portfolio", owner, null, request)).rejects.toThrow("changed");
  await invoke("wallet:status");
  await expect(invoke("assets:portfolio", owner, null, token)).rejects.toThrow("Check");
  expect(signatures).toEqual([]);
});
