import { secp256k1 } from "@noble/curves/secp256k1.js";
import { p2wpkh, Transaction as BitcoinTx } from "@scure/btc-signer";
import { computeAddress, hexlify, keccak256, Transaction as EthereumTx } from "ethers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ENDPOINTS } from "./config.js";
import { type MainnetIdentity, MainnetTransfers } from "./mainnet.js";
import { fetchJson, fetchText } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn(), fetchText: vi.fn() }));

const json = vi.mocked(fetchJson);
const text = vi.mocked(fetchText);
const fixtureKey = new Uint8Array(32).fill(1);
const key = secp256k1.getPublicKey(fixtureKey);
const other = secp256k1.getPublicKey(new Uint8Array(32).fill(2));
const sign = vi.fn(async (digest: Uint8Array) =>
  secp256k1.sign(digest, fixtureKey, { prehash: false, lowS: true, format: "compact" }));
const profile = { publicKey: hexlify(key).slice(2), credentialSalt: "ab".repeat(16) };
const eth: MainnetIdentity = { chain: "ethereum", address: computeAddress(hexlify(key)), ...profile };
const btc: MainnetIdentity = { chain: "bitcoin", address: p2wpkh(key).address, ...profile };
const ethRecipient = computeAddress(hexlify(other));
const btcRecipient = p2wpkh(other).address;
let transfers: MainnetTransfers;

beforeEach(() => {
  transfers = new MainnetTransfers();
  json.mockReset();
  text.mockReset();
  sign.mockClear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

function ethereumFixture() {
  const submitted: string[] = [];
  const state = {
    chain: "0x1", latest: "0x2", pending: "0x2", balance: "0x4563918244f40000", code: "0x",
    base: "0x3b9aca00", tip: "0x3b9aca00", submit: (raw: string) => keccak256(raw),
  };
  json.mockImplementation(async (url, init) => {
    if (url !== ENDPOINTS.ethereumMainnet || init?.method !== "POST") throw new Error("Unexpected RPC endpoint");
    const { id, method, params } = JSON.parse(String(init.body));
    const reply = (result: unknown) => ({ jsonrpc: "2.0", id, result });
    switch (method) {
      case "eth_chainId": return reply(state.chain);
      case "eth_getTransactionCount": return reply(params[1] === "latest" ? state.latest : state.pending);
      case "eth_getBalance": return reply(state.balance);
      case "eth_getCode": return reply(state.code);
      case "eth_feeHistory": return reply({ baseFeePerGas: [state.base, state.base] });
      case "eth_maxPriorityFeePerGas": return reply(state.tip);
      case "eth_sendRawTransaction":
        submitted.push(params[0]);
        return reply(state.submit(params[0]));
      default: throw new Error("Unexpected RPC method");
    }
  });
  return { state, submitted };
}

describe("Ethereum Mainnet transfers", () => {
  it("binds a single EIP-1559 signature to the reviewed transfer, despite changes to the returned view", async () => {
    const { submitted } = ethereumFixture();
    const review = await transfers.review(eth, ethRecipient.toLowerCase(), "1.000000000000000001");
    expect(review).toMatchObject({
      recipient: ethRecipient, amount: "1000000000000000001", fee: "63000000000000", total: "1000063000000000001",
    });
    expect(JSON.stringify(review)).not.toContain(profile.credentialSalt);
    review.recipient = eth.address;
    review.details[0] = "forged";
    const pending = transfers.execute(review.reviewId, eth, sign);
    await expect(transfers.execute(review.reviewId, eth, sign)).rejects.toThrow("already used");
    const result = await pending;
    expect(result).toMatchObject({ state: "submitted", recipient: ethRecipient, txHash: keccak256(submitted[0]) });
    expect(result.details).not.toContain("forged");
    expect(submitted).toHaveLength(1);
    const tx = EthereumTx.from(submitted[0]);
    expect(tx).toMatchObject({
      type: 2, chainId: 1n, nonce: 2, to: ethRecipient, from: eth.address, value: 1000000000000000001n,
      data: "0x", gasLimit: 21000n, maxFeePerGas: 3000000000n, maxPriorityFeePerGas: 1000000000n,
    });
    expect(sign).toHaveBeenCalledOnce();
    expect(hexlify(sign.mock.calls[0][0])).toBe(tx.unsignedHash);
  });

  it.each([
    { latest: "0x3", pending: "0x3" }, { pending: "0x3" }, { code: "0x1234" }, { balance: "0x1" },
    { chain: "0x5" }, { chain: "0x01" }, { base: "0xffffffff" }, { tip: "0xffffffffff" },
  ])("rejects unsafe Ethereum state before signing %o", async (changes) => {
    const { state, submitted } = ethereumFixture();
    const review = await transfers.review(eth, ethRecipient, "1");
    Object.assign(state, changes);
    await expect(transfers.execute(review.reviewId, eth, sign)).rejects.toThrow();
    expect(sign).not.toHaveBeenCalled();
    expect(submitted).toHaveLength(0);
  });

  it("does not accept RPC errors, wrong response IDs or excessive fees", async () => {
    const { state } = ethereumFixture();
    json.mockResolvedValueOnce({ jsonrpc: "2.0", id: -1, result: "0x1" });
    await expect(transfers.review(eth, ethRecipient, "1")).rejects.toThrow("response");
    json.mockImplementationOnce(async (_, init) => ({ ...JSON.parse(String(init?.body)), error: {}, result: "0x1" }));
    await expect(transfers.review(eth, ethRecipient, "1")).rejects.toThrow("response");
    state.base = "0xdf8475800";
    await expect(transfers.review(eth, ethRecipient, "1")).rejects.toThrow("maximum fee");
  });

  it("retains the local hash after an ambiguous submit and blocks reuse even after locking", async () => {
    const { state, submitted } = ethereumFixture();
    state.submit = () => { transfers.invalidateReview(); throw new Error("timeout"); };
    const review = await transfers.review(eth, ethRecipient, "1");
    const result = await transfers.execute(review.reviewId, eth, sign);
    expect(result).toMatchObject({ state: "unknown", txHash: keccak256(submitted[0]) });
    await expect(transfers.execute(review.reviewId, eth, sign)).rejects.toThrow("already used");
    await expect(transfers.review(eth, ethRecipient, "2")).rejects.toThrow("already submitted");
    expect(submitted).toHaveLength(1);
    expect(sign).toHaveBeenCalledOnce();
  });
});

const api = ENDPOINTS.bitcoinMainnet;
const genesis = "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";

function bitcoinFixture(value = 100000, owner = key) {
  const funding = new BitcoinTx();
  funding.addOutputAddress(p2wpkh(owner).address, BigInt(value));
  funding.addInput({ txid: "11".repeat(32), index: 1, finalScriptSig: new Uint8Array([1, 1]) });
  const input = { txid: funding.id, vout: 0, value, status: { confirmed: true, block_height: 800000 } };
  const state = {
    utxos: [input], fee: 5, spent: false, raw: funding.hex, genesis,
    submit: (raw: string) => BitcoinTx.fromRaw(Buffer.from(raw, "hex")).id,
  };
  const submitted: string[] = [];
  json.mockImplementation(async (url) => {
    if (url === `${api}/address/${btc.address}/utxo`) return state.utxos;
    if (url === `${api}/v1/fees/recommended`) return { halfHourFee: state.fee };
    if (url === `${api}/tx/${funding.id}/outspend/0`) return { spent: state.spent };
    throw new Error("Unexpected Bitcoin API request");
  });
  text.mockImplementation(async (url, init) => {
    if (url === `${api}/block-height/0`) return state.genesis;
    if (url === `${api}/tx/${funding.id}/hex`) return state.raw;
    if (url === `${api}/tx` && init?.method === "POST") {
      submitted.push(String(init.body));
      return state.submit(String(init.body));
    }
    throw new Error("Unexpected Bitcoin API request");
  });
  return { state, input, submitted };
}

describe("Bitcoin Mainnet transfers", () => {
  it.each([100000, 50550])("matches independent library signing for a P2WPKH input of %i sat", async (value) => {
    const { input, submitted } = bitcoinFixture(value);
    const review = await transfers.review(btc, btcRecipient, "0.0005");
    expect(review.fee).toBe(value === 100000 ? "705" : "550");
    const result = await transfers.execute(review.reviewId, btc, sign);
    expect(sign).toHaveBeenCalledOnce();
    expect(submitted).toHaveLength(1);
    const expected = new BitcoinTx({ version: 2 });
    expected.addInput({
      txid: input.txid, index: 0, sequence: 0xffffffff, witnessUtxo: { script: p2wpkh(key).script, amount: BigInt(value) },
    });
    expected.addOutputAddress(btcRecipient, 50000n);
    if (value === 100000) expected.addOutputAddress(btc.address, 49295n);
    expected.sign(fixtureKey);
    expected.finalize();
    expect(submitted[0]).toBe(expected.hex);
    expect(result).toMatchObject({ state: "submitted", txHash: expected.id });
  });

  it("checks raw funding txid, script and satoshis instead of trusting an indexer", async () => {
    const prepare = () => transfers.review(btc, btcRecipient, "0.0005");
    const { state, input } = bitcoinFixture();
    input.value++;
    await expect(prepare()).rejects.toThrow("value or ownership");
    state.raw = "01000000" + state.raw.slice(8);
    await expect(prepare()).rejects.toThrow("funding transaction");
    bitcoinFixture(100000, other);
    await expect(prepare()).rejects.toThrow("value or ownership");
  });

  it("excludes unconfirmed inputs, combining inputs, dust change and duplicates", async () => {
    const prepare = () => transfers.review(btc, btcRecipient, "0.0005");
    const { input, state } = bitcoinFixture(50710);
    await expect(prepare()).rejects.toThrow("dust");
    input.value = 30000;
    state.utxos.push({ ...input, txid: "33".repeat(32) });
    await expect(prepare()).rejects.toThrow("single confirmed");
    input.value = 100000;
    input.status.confirmed = false;
    await expect(prepare()).rejects.toThrow("single confirmed");
    state.utxos.push(input);
    await expect(prepare()).rejects.toThrow("Duplicate");
  });

  it.each([{ spent: true }, { utxos: [] }, { genesis: "wrong" }, { fee: 6 }, { fee: 0 }, { fee: 101 }, { fee: 1.5 }])(
    "checks the network, input and fee again before signing %o", async (changes) => {
      const { state, submitted } = bitcoinFixture();
      const review = await transfers.review(btc, btcRecipient, "0.0005");
      Object.assign(state, changes);
      await expect(transfers.execute(review.reviewId, btc, sign)).rejects.toThrow();
      expect(sign).not.toHaveBeenCalled();
      expect(submitted).toHaveLength(0);
    },
  );

  it("treats a different txid as unknown without retrying", async () => {
    const { state, submitted } = bitcoinFixture();
    state.submit = () => "aa".repeat(32);
    const review = await transfers.review(btc, btcRecipient, "0.0005");
    const result = await transfers.execute(review.reviewId, btc, sign);
    expect(result).toMatchObject({ state: "unknown", txHash: BitcoinTx.fromRaw(Buffer.from(submitted[0], "hex")).id });
    await expect(transfers.review(btc, btcRecipient, "0.0005")).rejects.toThrow("already submitted");
    expect(submitted).toHaveLength(1);
  });
});

describe("Mainnet review lifetime", () => {
  it("rejects unsupported addresses, invalid profiles and malformed amounts before any request", async () => {
    await expect(transfers.review(eth, eth.address, "1")).rejects.toThrow();
    await expect(transfers.review(eth, "0x" + "00".repeat(20), "1")).rejects.toThrow();
    await expect(transfers.review(eth, btcRecipient, "1")).rejects.toThrow();
    await expect(transfers.review(eth, ethRecipient, "1e18")).rejects.toThrow();
    await expect(transfers.review({ ...eth, address: ethRecipient }, ethRecipient, "1")).rejects.toThrow();
    await expect(transfers.review({ ...eth, credentialSalt: "" }, ethRecipient, "1")).rejects.toThrow();
    await expect(transfers.review(btc, btc.address, "1")).rejects.toThrow();
    await expect(transfers.review(btc, btcRecipient.toUpperCase(), "1")).rejects.toThrow();
    await expect(transfers.review(btc, ethRecipient, "1")).rejects.toThrow();
    await expect(transfers.review(btc, btcRecipient, "0.00000001")).rejects.toThrow();
    await expect(transfers.review(btc, btcRecipient, "1.000000001")).rejects.toThrow();
    expect(json).not.toHaveBeenCalled();
    expect(text).not.toHaveBeenCalled();
  });

  it("rejects expired, stale and changed-card plans", async () => {
    ethereumFixture();
    const prepare = () => transfers.review(eth, ethRecipient, "1");
    const start = prepare();
    transfers.reset();
    await expect(start).rejects.toThrow("session changed");
    const first = await prepare();
    const second = await prepare();
    await expect(transfers.execute(first.reviewId, eth, sign)).rejects.toThrow("unavailable");
    vi.setSystemTime(new Date(second.expiresAt));
    await expect(transfers.execute(second.reviewId, eth, sign)).rejects.toThrow("expired");
    const third = await prepare();
    await expect(transfers.execute(third.reviewId, { ...eth, credentialSalt: "00".repeat(16) }, sign))
      .rejects.toThrow("card changed");
    const fourth = await prepare();
    transfers.invalidateReview();
    await expect(transfers.execute(fourth.reviewId, eth, sign)).rejects.toThrow("unavailable");
    expect(sign).not.toHaveBeenCalled();
  });

  it("stops a reset during revalidation or signing before submission", async () => {
    const { submitted } = ethereumFixture();
    const first = await transfers.review(eth, ethRecipient, "1");
    const execution = transfers.execute(first.reviewId, eth, sign);
    transfers.reset();
    await expect(execution).rejects.toThrow("session changed");
    expect(sign).not.toHaveBeenCalled();
    const second = await transfers.review(eth, ethRecipient, "1");
    await expect(transfers.execute(second.reviewId, eth, async (digest) => {
      transfers.invalidateReview();
      return sign(digest);
    })).rejects.toThrow("session changed");
    expect(submitted).toHaveLength(0);
  });

  it("verifies the exact digest and low-S form before assembling a transaction", async () => {
    const { submitted } = ethereumFixture();
    for (const tamper of [
      async (digest: Uint8Array) => sign(digest.fill(42)),
      async (digest: Uint8Array) => {
        const { r, s } = secp256k1.Signature.fromBytes(await sign(digest));
        return new secp256k1.Signature(r, secp256k1.Point.Fn.ORDER - s).toBytes("compact");
      },
    ]) {
      const review = await transfers.review(eth, ethRecipient, "1");
      await expect(transfers.execute(review.reviewId, eth, tamper)).rejects.toThrow("signature");
    }
    expect(submitted).toHaveLength(0);
  });

  it("ignores a late broadcast response after a full session reset", async () => {
    const { state, submitted } = ethereumFixture();
    const review = await transfers.review(eth, ethRecipient, "1");
    state.submit = (raw) => { transfers.reset(); return keccak256(raw); };
    await expect(transfers.execute(review.reviewId, eth, sign)).rejects.toThrow("session changed");
    expect(submitted).toHaveLength(1);
  });
});
