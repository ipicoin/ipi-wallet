import { secp256k1 } from "@noble/curves/secp256k1.js";
import { AbiCoder, computeAddress, hexlify, keccak256, toBeHex, toQuantity, Transaction } from "ethers";
import { beforeEach, expect, it, vi } from "vitest";
import { TOKEN_PRESETS } from "./erc20.js";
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
const sign = vi.fn(async (digest: Uint8Array) =>
  secp256k1.sign(digest, secretKey, { prehash: false, lowS: true, format: "compact" }));
const request = vi.mocked(fetchJson);
const word = (value: number | bigint) => toBeHex(value, 32);
const gwei = 1_000_000_000n;
const gasLimit = 62_502n; // 50,001 estimated gas plus 25%, rounded up
let transfers: MainnetTransfers;

beforeEach(() => {
  transfers = new MainnetTransfers();
  sign.mockClear();
  request.mockReset();
});

function fixture(chainId = 1, symbol = "USDC") {
  const token = TOKEN_PRESETS.find(row => row.chainId === chainId && row.symbol === symbol);
  if (!token) throw new Error("Missing test token");
  const { contract, decimals } = token;
  const account = { ...profile, target: { chainId, contract } };
  const simulations: unknown[] = [];
  const estimates: unknown[] = [];
  const submitted: string[] = [];
  const state = {
    decimals, code: "0x6000", balance: 10n ** 25n, latest: 10n ** 18n, pending: 10n ** 18n,
    result: word(1), gas: 50_001n,
  };
  request.mockImplementation(async (url, init) => {
    if (url !== evmNetwork(chainId).rpc || init?.method !== "POST") throw new Error("Unexpected RPC endpoint");
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    const [arg, block] = params;
    switch (method) {
      case "eth_chainId": return reply(toQuantity(chainId));
      case "eth_getTransactionCount": return reply("0x4");
      case "kaia_getAccountKey": return reply({ keyType: 1, key: {} });
      case "eth_getBalance": return reply(toQuantity(block === "latest" ? state.latest : state.pending));
      case "eth_getCode": return reply(arg === contract ? state.code : "0x");
      case "eth_gasPrice": return reply(toQuantity(gwei));
      case "eth_feeHistory": return reply({ baseFeePerGas: [toQuantity(gwei), toQuantity(gwei)] });
      case "eth_maxPriorityFeePerGas": return reply(toQuantity(gwei));
      case "linea_estimateGas":
        estimates.push(arg);
        return reply({ baseFeePerGas: toQuantity(gwei), priorityFeePerGas: toQuantity(gwei), gasLimit: toQuantity(state.gas) });
      case "eth_estimateGas":
        estimates.push(arg);
        return reply(toQuantity(state.gas));
      case "eth_call":
        if (arg.to !== contract) throw new Error("Unexpected token contract");
        if (block === "latest" && arg.data === "0x313ce567") return reply(word(state.decimals));
        if (block === "latest" && arg.data === "0x70a08231" + word(BigInt(sender)).slice(2)) return reply(word(state.balance));
        if (block !== "pending" || !arg.data.startsWith("0xa9059cbb")) throw new Error("Unexpected token call");
        simulations.push(arg);
        if (state.result === "revert") return { jsonrpc: "2.0", id, error: { code: 3, message: "reverted" } };
        return reply(state.result);
      case "eth_sendRawTransaction":
        submitted.push(arg);
        return reply(keccak256(arg));
      default: throw new Error("Unexpected RPC method");
    }
  });
  return { token, account, state, simulations, estimates, submitted };
}

it.each([
  { id: 1, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 3n },
  { id: 1, symbol: "USDT", display: "0.000001", units: 1n, price: 3n },
  { id: 137, symbol: "EURS", display: "12.34", units: 1234n, price: 27n },
  { id: 43114, symbol: "WBTC.e", display: "1.00000001", units: 100_000_001n, price: 3n },
  { id: 100, symbol: "WXDAI", display: "0.000000000000000001", units: 1n, price: 3n },
  { id: 25, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 2n },
  { id: 143, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 3n },
  { id: 146, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 3n },
  { id: 1116, symbol: "LINK", display: "1", units: 10n ** 18n, price: 1n },
  { id: 1329, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 3n },
  { id: 80094, symbol: "LINK", display: "1", units: 10n ** 18n, price: 3n },
  { id: 2222, symbol: "USDT", display: "1.000001", units: 1_000_001n, price: 1n },
  { id: 8217, symbol: "USDT", display: "1.000001", units: 1_000_001n, price: 1n },
  { id: 42161, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 1n },
  { id: 42793, symbol: "LINK", display: "1", units: 10n ** 18n, price: 1n },
  { id: 59144, symbol: "USDC", display: "1.000001", units: 1_000_001n, price: 3n },
  { id: 56, symbol: "CAKE", display: "2.000000000000000001", units: 2_000_000_000_000_000_001n, price: 1n },
])("signs exactly the simulated $symbol transfer on chain $id", async ({ id, symbol, display, units, price }) => {
  const { token, account, state, simulations, estimates, submitted } = fixture(id, symbol);
  if (id === 1 && symbol === "USDT") state.result = "0x";
  const fee = gasLimit * price * gwei;
  state.balance = units;
  state.pending = fee;
  const review = await transfers.review(account, recipient, display);
  expect(review).toMatchObject({
    sender, recipient, amount: units.toString(), fee: fee.toString(), total: fee.toString(),
    asset: { ...token, nativeSymbol: evmNetwork(id).symbol },
  });
  expect(submitted).toHaveLength(0);
  expect(sign).not.toHaveBeenCalled();
  // The returned review is a display copy, including its nested asset.
  const original = structuredClone(review);
  Object.assign(review.asset!, { contract: recipient, decimals: 0 });
  review.amount = "0";
  const result = await transfers.execute(review.reviewId, account, sign);
  expect(submitted).toHaveLength(1);
  expect(result).toMatchObject({ ...original, state: "submitted", txHash: keccak256(submitted[0]) });
  const tx = Transaction.from(submitted[0]);
  expect(tx).toMatchObject({
    from: sender, to: token.contract, chainId: BigInt(id), nonce: 4, type: [56, 1116, 2222, 8217, 42161, 42793].includes(id) ? 0 : 2, value: 0n, gasLimit,
  });
  expect(tx.gasLimit * (tx.maxFeePerGas ?? tx.gasPrice!)).toBe(fee);
  expect(sign).toHaveBeenCalledOnce();
  expect(hexlify(sign.mock.calls[0][0])).toBe(tx.unsignedHash);
  expect(tx.data.slice(0, 10)).toBe("0xa9059cbb");
  expect(tx.data).toHaveLength(138);
  const args = AbiCoder.defaultAbiCoder().decode(["address", "uint256"], "0x" + tx.data.slice(10));
  expect([...args]).toEqual([recipient, units]);
  const call = { from: sender, to: token.contract, value: "0x0", data: tx.data };
  expect(simulations).toEqual([call, call]);
  expect(estimates).toEqual([call, call]);
});

it("consumes the same nonce for token and native transfers", async () => {
  const { account, submitted } = fixture();
  const { reviewId } = await transfers.review(account, recipient, "2");
  await transfers.execute(reviewId, account, sign);
  await expect(transfers.review(profile, recipient, "0.1")).rejects.toThrow(/already submitted/);
  expect(sign).toHaveBeenCalledOnce();
  expect(submitted).toHaveLength(1);
});

it.each([
  { id: 1, symbol: "USDC", result: "0x" },
  { id: 43114, symbol: "USDT", result: "0x" },
  { id: 2222, symbol: "USDT", result: "0x" },
  { id: 8217, symbol: "USDT", result: "0x" },
  { id: 1, symbol: "USDT", result: word(0) },
  { id: 1, symbol: "USDT", result: "revert" },
  { id: 1, symbol: "USDC", result: "0x01" },
  { id: 1, symbol: "USDC", result: word(2) },
])("rejects $symbol simulation result $result on $id", async ({ id, symbol, result }) => {
  const { state, account, submitted } = fixture(id, symbol);
  state.result = result;
  await expect(transfers.review(account, recipient, "1")).rejects.toThrow(/simulation failed|Invalid RPC response/);
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toHaveLength(0);
});

it.each([
  { change: { decimals: 18 }, error: /decimals/ },
  { change: { code: "0x" }, error: /contract/ },
  { change: { balance: 999_999n }, error: /balance/ },
  { change: { pending: 0n }, error: /balance/ },
  { change: { result: word(0) }, error: /simulation/ },
  { change: { gas: 50_002n }, error: /fees changed/ },
  { change: { gas: 120_001n }, error: /gas estimate/ },
  { change: { gas: 20_999n }, error: /gas estimate/ },
])("refuses to sign when token state changes after review ($change)", async ({ change, error }) => {
  const { account, state, submitted } = fixture();
  const { reviewId } = await transfers.review(account, recipient, "1");
  Object.assign(state, change);
  await expect(transfers.execute(reviewId, account, sign)).rejects.toThrow(error);
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toHaveLength(0);
});

it.each(["pending", "latest"] as const)("requires sufficient ETH at %s even with enough USDC", async block => {
  const { account, state } = fixture();
  state[block] = gasLimit * 3n * gwei - 1n;
  await expect(transfers.review(account, recipient, "1")).rejects.toThrow(/Insufficient ETH/);
  expect(sign).not.toHaveBeenCalled();
});

it("refuses to replace a reviewed token with another preset on the same chain", async () => {
  const { account, submitted } = fixture();
  const { reviewId } = await transfers.review(account, recipient, "1");
  account.target.contract = TOKEN_PRESETS.find(row => row.chainId === 1 && row.symbol === "USDT")!.contract;
  request.mockClear();
  await expect(transfers.execute(reviewId, account, sign)).rejects.toThrow(/changed after review/);
  expect(request).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
  expect(submitted).toHaveLength(0);
});

it("rejects overprecision, the token contract as recipient and unlisted tokens before RPC", async () => {
  const { account } = fixture();
  await expect(transfers.review(account, recipient, "1.0000001")).rejects.toThrow(/at most 6 decimals/);
  await expect(transfers.review(account, account.target.contract, "1")).rejects.toThrow(/recipient/);
  account.target.contract = "0x" + "12".repeat(20);
  await expect(transfers.review(account, recipient, "1")).rejects.toThrow(/balance checks only/);
  expect(request).not.toHaveBeenCalled();
  expect(sign).not.toHaveBeenCalled();
});
