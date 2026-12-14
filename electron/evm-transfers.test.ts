import { secp256k1 } from "@noble/curves/secp256k1.js";
import { computeAddress, hexlify, keccak256, toQuantity, Transaction } from "ethers";
import { beforeEach, expect, it, vi } from "vitest";
import { evmNetwork } from "./evm-networks.js";
import { type MainnetIdentity, MainnetTransfers } from "./mainnet.js";
import { fetchJson } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn(), fetchText: vi.fn() }));

const { secretKey, publicKey } = secp256k1.keygen();
const sender = computeAddress(hexlify(publicKey));
const recipient = computeAddress(hexlify(secp256k1.keygen().publicKey));
const profile: MainnetIdentity = {
  chain: "ethereum", address: sender, publicKey: hexlify(publicKey).slice(2), credentialSalt: "cd".repeat(16),
};
const account = (chainId: number, contract: string | null = null) => ({ ...profile, target: { chainId, contract } });
const sign = vi.fn(async (digest: Uint8Array) =>
  secp256k1.sign(digest, secretKey, { prehash: false, lowS: true, format: "compact" }));
const request = vi.mocked(fetchJson);
const gwei = 1_000_000_000n;
const units = 1_000_000_000_000_000_001n;
let transfers: MainnetTransfers;

beforeEach(() => {
  transfers = new MainnetTransfers();
  sign.mockClear();
  request.mockReset();
});

function fixture(chainId: number) {
  const submitted: string[] = [];
  const methods: string[] = [];
  const estimates: unknown[] = [];
  const state = { chainId, gas: 21_000n, price: gwei, base: gwei, priority: gwei, pendingKeyType: 1 };
  request.mockImplementation(async (url, init) => {
    if (url !== evmNetwork(chainId).rpc || init?.method !== "POST") throw new Error("Unexpected RPC endpoint");
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    methods.push(method);
    switch (method) {
      case "eth_chainId": return reply(toQuantity(state.chainId));
      case "eth_getTransactionCount": return reply("0x7");
      case "kaia_getAccountKey":
        if (params[0] !== sender || chainId !== 8217) throw new Error("Unexpected Kaia key request");
        return reply({ keyType: params[1] === "pending" ? state.pendingKeyType : 1, key: {} });
      case "eth_getBalance": return reply(toQuantity(2n * units));
      case "eth_getCode": return reply("0x");
      case "linea_estimateGas":
        estimates.push(params[0]);
        return reply({ baseFeePerGas: toQuantity(state.base), priorityFeePerGas: toQuantity(state.priority), gasLimit: toQuantity(state.gas) });
      case "eth_estimateGas":
        estimates.push(params[0]);
        return reply(toQuantity(state.gas));
      case "eth_gasPrice": return reply(toQuantity(state.price));
      case "eth_feeHistory": return reply({ baseFeePerGas: [toQuantity(state.base), toQuantity(state.base)] });
      case "eth_maxPriorityFeePerGas": return reply(toQuantity(gwei));
      case "eth_sendRawTransaction":
        submitted.push(params[0]);
        return reply(keccak256(params[0]));
      default: throw new Error("Unexpected RPC method");
    }
  });
  return { submitted, methods, estimates, state };
}

it.each([1, 137, 43114, 100, 56, 14, 25, 143, 146, 1030, 1116, 1329, 2222, 8217, 80094])("binds the signed native payment and its gas quote to chain %i", async chainId => {
  const { submitted, methods, estimates } = fixture(chainId);
  const identity = chainId === 1 ? profile : account(chainId);
  const priority = chainId === 137 ? 25n * gwei : gwei;
  const legacy = [56, 1116, 2222, 8217].includes(chainId);
  const price = legacy ? gwei : (chainId === 25 ? 1n : 2n) * gwei + priority;
  const fee = 21_000n * price;
  const { name, symbol } = evmNetwork(chainId);
  const review = await transfers.review(identity, recipient, "1.000000000000000001");
  expect(review).toMatchObject({
    asset: { chainId, name, symbol, nativeSymbol: symbol, decimals: 18, contract: null },
    sender, recipient, amount: units.toString(), fee: fee.toString(), total: (units + fee).toString(),
  });
  expect(review.details).toContainEqual(expect.stringContaining(`Chain ID ${chainId} ·`));
  expect(review.asset).not.toHaveProperty("rpc");
  expect(submitted).toHaveLength(0);
  expect(sign).not.toHaveBeenCalled();
  const result = await transfers.execute(review.reviewId, identity, sign);
  expect(submitted).toHaveLength(1);
  expect(result).toMatchObject({ state: "submitted", txHash: keccak256(submitted[0]) });
  const tx = Transaction.from(submitted[0]);
  expect(tx).toMatchObject({
    type: legacy ? 0 : 2, chainId: BigInt(chainId), from: sender, to: recipient,
    nonce: 7, data: "0x", value: units, gasLimit: 21_000n,
  });
  expect(sign).toHaveBeenCalledOnce();
  expect(hexlify(sign.mock.calls[0][0])).toBe(tx.unsignedHash);
  expect(methods.filter(method => method === "eth_chainId")).toHaveLength(2);
  if (chainId !== 1) {
    expect(estimates).toHaveLength(2);
    for (const estimate of estimates) expect(estimate).toMatchObject({ from: sender, to: recipient, value: toQuantity(units) });
  }
  if (legacy) {
    expect(tx.gasPrice).toBe(price);
    expect(tx.signature?.networkV).toBe(35n + 2n * BigInt(chainId) + BigInt(tx.signature!.yParity));
    expect(methods).not.toContain("eth_feeHistory");
    expect(methods).not.toContain("eth_maxPriorityFeePerGas");
  } else {
    expect(tx).toMatchObject({ maxFeePerGas: price, maxPriorityFeePerGas: priority });
    expect(methods).not.toContain("eth_gasPrice");
  }
});

it("allows the same nonce on different chains and blocks reuse on each chain", async () => {
  const hashes = new Set<string>();
  for (const id of [137, 43114]) {
    const { submitted } = fixture(id);
    const identity = account(id);
    const review = await transfers.review(identity, recipient, "1");
    hashes.add((await transfers.execute(review.reviewId, identity, sign)).txHash);
    await expect(transfers.review(identity, recipient, "0.5")).rejects.toThrow(/already submitted/);
    expect(submitted).toHaveLength(1);
  }
  expect(hashes.size).toBe(2);
  expect(sign).toHaveBeenCalledTimes(2);
});

it("rejects a changed chain or asset even when the caller edits the original target object", async () => {
  const { submitted } = fixture(137);
  for (const change of [{ chainId: 43114 }, { contract: recipient }]) {
    const identity = account(137);
    const review = await transfers.review(identity, recipient, "1");
    Object.assign(identity.target, change);
    await expect(transfers.execute(review.reviewId, identity, sign)).rejects.toThrow(/changed after review/);
  }
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toHaveLength(0);
});

it("stops a wrong-chain RPC before exposing an address", async () => {
  const { methods, state } = fixture(137);
  state.chainId = 1;
  await expect(transfers.review(account(137), recipient, "1")).rejects.toThrow(/137/);
  expect(methods).toEqual(["eth_chainId"]);
  expect(sign).not.toHaveBeenCalled();
});

it.each([
  { id: 100, change: { chainId: 1 } },
  { id: 43114, change: { gas: 21_001n } },
  { id: 137, change: { base: 3n * gwei } },
  { id: 56, change: { price: 2n * gwei } },
])("rejects changed execution requirements before signing on $id", async ({ id, change }) => {
  const { state, submitted } = fixture(id);
  const identity = account(id);
  const review = await transfers.review(identity, recipient, "1");
  Object.assign(state, change);
  await expect(transfers.execute(review.reviewId, identity, sign)).rejects.toThrow();
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toHaveLength(0);
});

it("refuses a balance-only network or unlisted contract before attempting a transfer", async () => {
  await expect(transfers.review(account(8453), recipient, "1")).rejects.toThrow(/balance checks only/i);
  await expect(transfers.review(account(137, "0x" + "12".repeat(20)), recipient, "1")).rejects.toThrow(/balance checks only/i);
  expect(request).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});

it("limits Polygon fee headroom and refuses to sign when the required fee exceeds the cap", async () => {
  const { state, submitted } = fixture(137);
  state.base = 250n * gwei;
  const review = await transfers.review(account(137), recipient, "0.01");
  expect(review.fee).toBe((21_000n * 500n * gwei).toString());
  state.base = 475n * gwei + 1n;
  await expect(transfers.execute(review.reviewId, account(137), sign)).rejects.toThrow("wallet limit");
  await expect(transfers.review(account(137), recipient, "0.01")).rejects.toThrow("wallet limit");
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toHaveLength(0);
});

it("rejects Coreth precompile ranges before disclosing the sender", async () => {
  for (const prefix of ["01", "02", "03"]) {
    for (const suffix of ["00", "01", "ff"]) {
      const reserved = "0x" + prefix + "00".repeat(18) + suffix;
      await expect(transfers.review(account(43114), reserved, "1")).rejects.toThrow("Unsupported EVM recipient");
    }
  }
  expect(request).not.toHaveBeenCalled();
});

it.each([
  [14, "1" + "0".repeat(36) + "001"],
  [146, "fc00face" + "0".repeat(32)],
  [1030, "0888" + "0".repeat(35) + "6"],
] as const)("blocks system recipients even when bytecode is empty on %i", async (id, suffix) => {
  await expect(transfers.review(account(id), "0x" + suffix, "1")).rejects.toThrow("Unsupported EVM recipient");
  expect(request).not.toHaveBeenCalled();
});

it.each([
  { id: 42161, gas: 22_647n, limit: 28_309n },
  { id: 42793, gas: 623_766n, limit: 779_708n },
  { id: 59144, gas: 21_000n, limit: 21_000n },
])("includes publication in the signed native debit on rollup $id", async ({ id, gas, limit }) => {
  const { submitted, methods, estimates, state } = fixture(id);
  state.gas = gas;
  const identity = account(id);
  const review = await transfers.review(identity, recipient, "1");
  const price = (id === 59144 ? 3n : 1n) * gwei;
  expect(review.fee).toBe(String(limit * price));
  expect(review.total).toBe(String(limit * price + 10n ** 18n));
  if (id !== 59144) state.gas += 10n; // data prices can move inside the reviewed buffer
  await transfers.execute(review.reviewId, identity, sign);
  expect(submitted).toHaveLength(1);
  const tx = Transaction.from(submitted[0]);
  expect(tx).toMatchObject({ chainId: BigInt(id), gasLimit: limit, value: 10n ** 18n, from: sender, to: recipient });
  expect(tx.maxFeePerGas ?? tx.gasPrice).toBe(price);
  const call = { from: sender, to: recipient, data: "0x", value: toQuantity(10n ** 18n) };
  expect(estimates).toEqual([call, call]);
  expect(methods).toContain(id === 59144 ? "linea_estimateGas" : "eth_estimateGas");
});

it.each([
  { id: 42161, gas: 22_647n, change: { gas: 28_310n } },
  { id: 42793, gas: 623_766n, change: { gas: 800_001n } },
  { id: 59144, gas: 21_000n, change: { priority: gwei + 1n } },
])("refuses higher publication costs beyond the signed limits on $id", async ({ id, gas, change }) => {
  const { state, submitted } = fixture(id);
  state.gas = gas;
  const identity = account(id);
  const review = await transfers.review(identity, recipient, "1");
  Object.assign(state, change);
  await expect(transfers.execute(review.reviewId, identity, sign)).rejects.toThrow(/fees changed|gas estimate/);
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toEqual([]);
});

it.each([42161, 42793])("requires a gas estimate including data costs on %i", async id => {
  fixture(id);
  await expect(transfers.review(account(id), recipient, "1")).rejects.toThrow(/Rollup gas estimate/);
  expect(sign).not.toHaveBeenCalled();
});

it("checks for a pending Kaia key rotation again before signing", async () => {
  const { state, submitted } = fixture(8217);
  const identity = account(8217);
  const { reviewId } = await transfers.review(identity, recipient, "1");
  state.pendingKeyType = 2;
  await expect(transfers.execute(reviewId, identity, sign)).rejects.toThrow(/AccountKeyLegacy/);
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toEqual([]);
});
