import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { p2pkh, p2wpkh, Transaction } from "@scure/btc-signer";
import { computeAddress, hexlify } from "ethers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type MainnetIdentity, MainnetTransfers } from "./mainnet.js";
import { prepareUtxo, utxoAddress, utxoBroadcastReady } from "./native-utxo.js";
import { fetchJson } from "./network.js";

vi.mock("node:timers/promises", () => ({ setTimeout: async () => {} }));
vi.mock("./network.js", () => ({ fetchJson: vi.fn(), fetchText: vi.fn() }));

const providers = {
  litecoin: {
    symbol: "LTC", genesis: "12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2",
    minimum: 3000, two: 705, one: 550, version: 2,
    network: { bech32: "ltc", pubKeyHash: 48, scriptHash: 50, wif: 176 },
  },
  dogecoin: {
    symbol: "DOGE", genesis: "1a91e3dace36e2be3bf030a65679fe821aa1d6ef92e7c9902eb318182c355691",
    minimum: 1000000, two: 226000, one: 192000, version: 1,
    network: { bech32: "doge", pubKeyHash: 30, scriptHash: 22, wif: 158 },
  },
  dash: {
    symbol: "DASH", genesis: "00000ffd590b1485b3caadc19b22e6379c733355108f107a430458cdf3407ab6",
    minimum: 3000, two: 1130, one: 960, version: 2,
    network: { bech32: "dash", pubKeyHash: 76, scriptHash: 16, wif: 204 },
  },
};
type Coin = keyof typeof providers;
const fetch = vi.mocked(fetchJson);
const secret = new Uint8Array(32).fill(1);
const key = secp256k1.getPublicKey(secret);
const other = secp256k1.getPublicKey(new Uint8Array(32).fill(2));
const sign = vi.fn(async (digest: Uint8Array) =>
  secp256k1.sign(digest, secret, { prehash: false, lowS: true, format: "compact" }));
const apiToken = "syntheticProviderToken";
const amount = 5_000_000;
const initial = 100_000_000;
const tokenName = "IPI_WALLET_BLOCKCYPHER_TOKEN";

beforeEach(() => {
  vi.stubEnv(tokenName, apiToken);
  sign.mockClear();
  fetch.mockReset();
});
afterEach(() => { vi.unstubAllEnvs(); });

function fixture(id: Coin, value = initial, wrongKey = false, coinbase = false, fundingVersion = 1) {
  const { symbol, genesis, network } = providers[id];
  const base = "https://api.blockcypher.com/v1/" + symbol.toLowerCase() + "/main";
  const sender = utxoAddress(id, key);
  const recipient = utxoAddress(id, other);
  const script = (id === "litecoin" ? p2wpkh : p2pkh)(key).script;
  const funding = new Transaction({ version: fundingVersion });
  funding.addOutput({ amount: 1n, script: p2pkh(other).script });
  funding.addOutput({ amount: BigInt(value), script: wrongKey ? p2pkh(other).script : script });
  funding.addInput({
    txid: (coinbase ? "00" : "11").repeat(32), index: coinbase ? 0xffffffff : 1,
    finalScriptSig: new Uint8Array([1, 1]),
  });
  const row = { tx_hash: funding.id, tx_output_n: 1, tx_input_n: -1, block_height: 80, confirmations: 21,
    spent: false, double_spend: false, value };
  const output = { script: Buffer.from(script).toString("hex"), value };
  const state = {
    genesis: { height: 0, hash: genesis },
    metadata: { name: symbol + ".main", height: 100, medium_fee_per_kb: 4999 },
    address: { address: sender, txrefs: [row] },
    tx: { hash: funding.id, hex: funding.hex, block_height: 80, confirmations: 21,
      double_spend: false, outputs: [output] },
    push: (hash: string): unknown => ({ hash, double_spend: false }),
  };
  const posted: string[] = [];
  fetch.mockImplementation(async (url, init) => {
    if (init?.method === "POST") {
      expect(url).toBe(base + "/txs/push?token=" + apiToken);
      const body = JSON.parse(String(init.body));
      expect(Object.keys(body)).toEqual(["tx"]);
      posted.push(body.tx);
      return state.push(Transaction.fromRaw(Buffer.from(body.tx, "hex")).id);
    }
    if (url === base + "/blocks/0") return state.genesis;
    if (url === base) return state.metadata;
    if (url === base + "/addrs/" + sender + "?unspentOnly=true") return state.address;
    if (url === base + "/txs/" + row.tx_hash + "?includeHex=true&outstart=1&limit=1") return state.tx;
    throw new Error("Unrecognized fixture request");
  });
  const account: MainnetIdentity = {
    chain: id === "dogecoin" ? "bitcoin" : "ethereum",
    address: id === "dogecoin" ? p2wpkh(key).address : computeAddress(hexlify(key)), credentialSalt: "cd".repeat(16),
    publicKey: Buffer.from(key).toString("hex"), target: { native: id },
  };
  const transfers = new MainnetTransfers();
  const review = () => transfers.review(account, recipient, "0.05");
  const execute = (reviewId: string) => transfers.execute(reviewId, account, sign);
  return { review, execute, posted, row, state, output, script, funding, recipient, sender, network, account, transfers };
}

// Independent wire encoder for these one-input fixtures. This covers the
// exact digest the card sees, without importing transaction serialization.
function referenceDigest(id: Coin, prevHash: string, value: number, change: number) {
  const sha = (data: Uint8Array) => createHash("sha256").update(data).digest();
  const hash = (data: Uint8Array) => sha(sha(data));
  const uint = (value: number, length = 4) => {
    const bytes = Buffer.alloc(length);
    if (length === 4) bytes.writeUInt32LE(value);
    else bytes.writeBigUInt64LE(BigInt(value));
    return bytes;
  };
  const pubkeyHash = (publicKey: Uint8Array) => createHash("ripemd160").update(sha(publicKey)).digest("hex");
  const legacy = (point: Uint8Array) => Buffer.from("1976a914" + pubkeyHash(point) + "88ac", "hex");
  const output = (point: Uint8Array, value: number) => Buffer.concat([
    uint(value, 8), id === "litecoin" ? Buffer.from("160014" + pubkeyHash(point), "hex") : legacy(point),
  ]);
  const outputs = [output(other, amount)];
  if (change) outputs.push(output(key, change));
  const outpoint = Buffer.concat([Buffer.from(prevHash, "hex").reverse(), uint(1)]);
  const sequence = uint(0xffffffff);
  if (id !== "litecoin") {
    return hash(Buffer.concat([uint(id === "dash" ? 2 : 1), Buffer.from([1]), outpoint, legacy(key), sequence,
      Buffer.from([outputs.length]), ...outputs, uint(0), uint(1)]));
  }
  return hash(Buffer.concat([uint(2), hash(outpoint), hash(sequence), outpoint, legacy(key),
    uint(value, 8), sequence, hash(Buffer.concat(outputs)), uint(0), uint(1)]));
}

it("derives mainnet addresses from the compressed secp256k1 generator", () => {
  const point = secp256k1.Point.BASE;
  expect(utxoAddress("litecoin", point.toBytes(true))).toBe("ltc1qw508d6qejxtdg4y5r3zarvary0c5xw7kgmn4n9");
  expect(utxoAddress("dogecoin", point.toBytes(true))).toBe("DFpN6QqFfUm3gKNaxN6tNcab1FArL9cZLE");
  expect(utxoAddress("dash", point.toBytes(true))).toBe("XmN7PQYWKn5MJFna5fRYgP6mxT2F7xpekE");
  expect(() => utxoAddress("litecoin", point.toBytes(false))).toThrow("compressed");
  expect(() => utxoAddress("dogecoin", new Uint8Array(33))).toThrow("compressed");
});

for (const id of ["litecoin", "dogecoin", "dash"] as const) {
  const { one, two, minimum, version } = providers[id];

  it.each([initial, amount + one, amount + two + minimum])(
    id + " matches library signing for one input of %i base units", async value => {
      const { review, execute, posted, funding, recipient, sender, script, network } = fixture(id, value);
      const preview = await review();
      const fee = value === amount + one ? one : two;
      expect(preview).toMatchObject({
        sender, recipient, amount: String(amount), fee: String(fee), total: String(amount + fee), coin: { native: id },
      });
      expect(JSON.stringify(preview)).not.toContain(apiToken);
      expect(sign).not.toHaveBeenCalled();
      expect(posted).toHaveLength(0);
      const result = await execute(preview.reviewId);
      const expected = new Transaction({ version });
      expected.addInput({
        txid: funding.id, index: 1, sequence: 0xffffffff,
        ...(id === "litecoin" ? { witnessUtxo: { script, amount: BigInt(value) } }
          : { nonWitnessUtxo: Buffer.from(funding.hex, "hex") }),
      });
      expected.addOutputAddress(recipient, BigInt(amount), network);
      const change = value - amount - fee;
      expect(Buffer.from(sign.mock.calls[0][0])).toEqual(referenceDigest(id, funding.id, value, change));
      if (change) expected.addOutputAddress(sender, BigInt(change), network);
      expected.sign(secret);
      expected.finalize();
      expect(posted).toEqual([expected.hex]);
      expect(result).toMatchObject({ state: "submitted", txHash: expected.id, sender, recipient });
      expect(sign).toHaveBeenCalledOnce();
      await expect(review()).rejects.toThrow("already submitted");
      expect(posted).toHaveLength(1);
    });

  it(id + " rejects the wrong profile, network, type, checksum, dust and own address before RPC", async () => {
    const { sender, recipient, account, transfers } = fixture(id);
    for (const invalid of [sender, null, {}, p2wpkh(other).address, p2pkh(other).address,
      ...(["litecoin", "dogecoin", "dash"] as const).filter(otherId => otherId !== id).map(otherId => utxoAddress(otherId, other)),
      recipient.slice(0, -1) + (recipient.endsWith("1") ? "2" : "1")]) {
      await expect(prepareUtxo(id, sender, key, invalid, BigInt(amount))).rejects.toThrow();
    }
    await expect(prepareUtxo(id, sender, other, recipient, BigInt(amount))).rejects.toThrow("sender");
    await expect(prepareUtxo(id, sender, key, recipient, BigInt(minimum - 1))).rejects.toThrow("between");
    await expect(prepareUtxo(id, sender, key, recipient, 1n << 63n)).rejects.toThrow("between");
    await expect(transfers.review({ ...account, chain: id === "dogecoin" ? "ethereum" : "bitcoin" }, recipient, "1")).rejects.toThrow("profile");
    expect(fetch).not.toHaveBeenCalled();
  });

  it(id + " checks genesis and network before sending the address", async () => {
    const { review, state } = fixture(id);
    state.genesis.hash = "00".repeat(32);
    await expect(review()).rejects.toThrow("genesis");
    expect(fetch).toHaveBeenCalledTimes(1);
    state.genesis.hash = providers[id].genesis;
    state.metadata.name = "BTC.main";
    await expect(review()).rejects.toThrow("network");
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it(id + " verifies raw output ownership, amount, confirmation and spend state", async () => {
    await expect(fixture(id, initial, true).review()).rejects.toThrow("ownership");
    await expect(fixture(id, initial, false, true).review()).rejects.toThrow("funding");
    await expect(fixture(id, amount + two + minimum - 1).review()).rejects.toThrow("dust");
    const { review, state, row, output } = fixture(id);
    row.value = ++output.value;
    await expect(review()).rejects.toThrow("ownership");
    row.value = --output.value;
    state.tx.hex = "02000000" + state.tx.hex.slice(8);
    await expect(review()).rejects.toThrow("funding");
    Object.assign(output, { spent_by: "00".repeat(32) });
    await expect(review()).rejects.toThrow("Spent");
    state.tx.confirmations = 0;
    await expect(review()).rejects.toThrow("unconfirmed");
    state.address.address = "different";
    await expect(review()).rejects.toThrow("address");
    expect(sign).not.toHaveBeenCalled();
  });

  it(id + " rejects unsafe indexer values, unconfirmed rows and duplicates", async () => {
    const { row, review, state } = fixture(id);
    for (const mutation of [{ spent: true }, { confirmations: 0 }, { tx_output_n: -1 }, { tx_input_n: 0 },
      { tx_hash: "../../tx" }, { value: Number.MAX_SAFE_INTEGER + 1 }, { value: 123.5 }, { double_spend: true },
      { block_height: 101 }, { spent_by: "ff".repeat(32) }]) {
      state.address.txrefs = [{ ...row, ...mutation }];
      await expect(review()).rejects.toThrow("spent");
    }
    state.address.txrefs = [row, row];
    await expect(review()).rejects.toThrow("Duplicate");
  });

  it(id + " rechecks the exact outpoint immediately before signing", async () => {
    const { review, execute, posted, row } = fixture(id);
    const preview = await review();
    row.tx_output_n = 3;
    await expect(execute(preview.reviewId)).rejects.toThrow("changed");
    expect(sign).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });

  it(id + " treats contradictory submission responses as unknown and blocks reuse", async () => {
    const { review, execute, state, posted } = fixture(id);
    const preview = await review();
    state.push = hash => ({ hash, double_spend: true });
    expect(await execute(preview.reviewId)).toMatchObject({ state: "unknown" });
    await expect(review()).rejects.toThrow("already submitted");
    expect(posted).toHaveLength(1);
  });
}

it.each(["litecoin", "dash"] as const)("enforces the %s fee cap before address lookup and aborts on a rising rate", async id => {
  const { review, state, execute } = fixture(id);
  state.metadata.medium_fee_per_kb = 100_001;
  await expect(review()).rejects.toThrow("limits");
  expect(fetch).toHaveBeenCalledTimes(2);
  state.metadata.medium_fee_per_kb = 1000;
  const preview = await review();
  state.metadata.medium_fee_per_kb = 1001;
  await expect(execute(preview.reviewId)).rejects.toThrow("fees changed");
  expect(sign).not.toHaveBeenCalled();
});

it.each([1, 2, 3])("accepts normal Dash type-0 funding version %i", async version => {
  const { sender, recipient } = fixture("dash", initial, false, false, version);
  const review = await prepareUtxo("dash", sender, key, recipient, BigInt(amount));
  expect(review.fee).toBe(1130n);
  expect(review.details[0]).toContain("5 duff/B");
});

it.each(["00000000", "04000000", "03000100", "03000500", "03000800", "03000900", "020000000001"])(
  "rejects a special, witness or unknown Dash funding header %s even with matching explorer hashes", async header => {
    const { state, row, recipient, sender, posted } = fixture("dash");
    const raw = Buffer.from(header + state.tx.hex.slice(8), "hex");
    const sha = (x: Buffer) => createHash("sha256").update(x).digest();
    row.tx_hash = sha(sha(raw)).reverse().toString("hex");
    state.tx.hash = row.tx_hash;
    state.tx.hex = raw.toString("hex");
    await expect(prepareUtxo("dash", sender, key, recipient, BigInt(amount))).rejects.toThrow("Unsupported Dash funding");
    expect(sign).not.toHaveBeenCalled();
    expect(posted).toHaveLength(0);
  });

it("previews without a token and hides provider details on a transport error", async () => {
  const { sender, recipient, state, posted } = fixture("dogecoin");
  for (const invalid of [undefined, "", "short", "x".repeat(129), apiToken + "&target=foo"]) {
    vi.stubEnv(tokenName, invalid);
    expect(utxoBroadcastReady()).toBe(false);
  }
  const plan = await prepareUtxo("dogecoin", sender, key, recipient, BigInt(amount));
  const signed = plan.finalize(await sign(plan.digest));
  await expect(signed.submit()).rejects.toThrow("unavailable");
  expect(posted).toHaveLength(0);
  vi.stubEnv(tokenName, apiToken);
  expect(utxoBroadcastReady()).toBe(true);
  state.push = () => { throw new Error("Private endpoint?token=" + apiToken); };
  await expect(signed.submit()).rejects.toThrow(/^UTXO submission uncertain$/);
  expect(posted).toHaveLength(1);
});
