import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32 } from "@scure/base";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys";
import { AuthInfo, SignDoc, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { afterEach, expect, it, vi } from "vitest";
import { MainnetTransfers, type MainnetIdentity } from "./mainnet.js";
import { nativeAddress } from "./native-assets.js";
import { nativeTarget } from "./native-coins.js";
import { cosmosAddress, prepareCosmos } from "./native-cosmos.js";
import { COSMOS_NETWORKS } from "./cosmos-networks.js";
import { watchAddress } from "./watch-networks.js";

afterEach(() => vi.unstubAllGlobals());
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest();
const keys = secp256k1.keygen();
const other = secp256k1.keygen();
const net = COSMOS_NETWORKS.find(n => n.id === "cosmos")!;
const sender = cosmosAddress(net.id, keys.publicKey);
const destination = cosmosAddress(net.id, other.publicKey);
const memo = "000425";
const identity: MainnetIdentity = {
  chain: "ethereum", publicKey: Buffer.from(keys.publicKey).toString("hex"),
  address: "0x" + "11".repeat(20), credentialSalt: "cd".repeat(16), target: { native: net.id, memo },
};
const sign = async (digest: Uint8Array) => secp256k1.sign(digest, keys.secretKey, { prehash: false, lowS: true });

function node(n: (typeof COSMOS_NETWORKS)[number] = net) {
  const address = cosmosAddress(n.id, keys.publicKey);
  const state = {
    chain: String(n.chainId), syncing: false, height: "46500", balance: "1" + "0".repeat(33),
    denom: String(n.denom), gas: "101234", status: "accepted", submitted: [] as Buffer[], simulations: [] as Buffer[],
    account: {
      "@type": "/cosmos.auth.v1beta1.BaseAccount", address, account_number: "9007199254740993", sequence: "26",
      pub_key: { "@type": "/cosmos.crypto.secp256k1.PubKey", key: Buffer.from(keys.publicKey).toString("base64") } as unknown,
    },
  };
  vi.stubGlobal("fetch", vi.fn(async (url: URL, init: RequestInit) => {
    const path = url.pathname + url.search;
    expect(url.origin).toBe(n.origin);
    expect(init.redirect).toBe("error");
    if (path === "/cosmos/base/tendermint/v1beta1/node_info") return Response.json({ default_node_info: { network: state.chain } });
    if (path === "/cosmos/base/tendermint/v1beta1/syncing") return Response.json({ syncing: state.syncing });
    if (path === "/cosmos/base/tendermint/v1beta1/validatorsets/latest?pagination.limit=1") {
      return Response.json({ block_height: state.height });
    }
    if (path === "/cosmos/auth/v1beta1/accounts/" + address) return Response.json({ account: state.account });
    if (path === "/cosmos/bank/v1beta1/balances/" + address + "/by_denom?denom=" + n.denom) {
      return Response.json({ balance: { denom: state.denom, amount: state.balance } });
    }
    expect(init.method).toBe("POST");
    const payload = JSON.parse(String(init.body));
    const bytes = Buffer.from(payload.tx_bytes, "base64");
    if (path === "/cosmos/tx/v1beta1/simulate") {
      state.simulations.push(bytes);
      expect(payload.mode).toBeUndefined();
      expect(TxRaw.decode(bytes).signatures[0]).toEqual(new Uint8Array(64));
      return Response.json({ gas_info: { gas_used: state.gas } });
    }
    expect(path).toBe("/cosmos/tx/v1beta1/txs");
    expect(payload.mode).toBe("BROADCAST_MODE_SYNC");
    state.submitted.push(bytes);
    if (state.status === "lost") throw new Error("Lost reply");
    return Response.json({ tx_response: {
      txhash: state.status === "mismatch" ? "F".repeat(64) : hash(bytes).toString("hex").toUpperCase(),
      code: state.status === "rejected" ? 11 : 0, height: "0",
    } });
  }));
  return state;
}

it.each(COSMOS_NETWORKS)("derives, simulates and signs a single $symbol bank send for $chainId", async n => {
  const state = node(n);
  const from = nativeAddress(n.id, "ethereum", keys.publicKey);
  const expected = createHash("ripemd160").update(hash(keys.publicKey)).digest();
  expect(from).toBe(bech32.encode(n.prefix, bech32.toWords(expected)));
  expect(watchAddress(n.id, from)).toBe(from);
  const to = cosmosAddress(n.id, other.publicKey);
  const account: MainnetIdentity = { ...identity, target: { native: n.id, memo } };
  const flow = new MainnetTransfers();
  const review = await flow.review(account, to, "1");
  expect(state.submitted).toHaveLength(0);
  expect(review).toMatchObject({ sender: from, recipient: to, amount: String(10n ** BigInt(n.decimals)), coin: account.target });
  expect(review.details.join(" ")).toContain(n.chainId);
  const result = await flow.execute(review.reviewId, account, sign);
  expect(state.submitted).toHaveLength(1);
  expect(state.simulations).toHaveLength(2);
  const bytes = state.submitted[0];
  expect(result).toMatchObject({ state: "submitted", txHash: hash(bytes).toString("hex") });
  const { bodyBytes, authInfoBytes, signatures } = TxRaw.decode(bytes);
  expect(signatures).toHaveLength(1);
  const unsigned = TxRaw.decode(state.simulations[1]);
  expect(unsigned.bodyBytes).toEqual(bodyBytes);
  expect(unsigned.authInfoBytes).toEqual(authInfoBytes);
  const body = TxBody.decode(bodyBytes);
  expect(body.memo).toBe(memo);
  expect(body.timeoutHeight).toBe(46560n);
  expect(body.messages).toHaveLength(1);
  expect(body.messages[0].typeUrl).toBe("/cosmos.bank.v1beta1.MsgSend");
  expect(MsgSend.decode(body.messages[0].value)).toEqual({
    fromAddress: from, toAddress: to, amount: [{ amount: review.amount, denom: n.denom }],
  });
  const auth = AuthInfo.decode(authInfoBytes);
  expect(auth.signerInfos).toHaveLength(1);
  expect(auth.signerInfos[0]).toMatchObject({
    sequence: 26n, publicKey: { typeUrl: "/cosmos.crypto.secp256k1.PubKey" }, modeInfo: { single: { mode: 1 } },
  });
  expect(PubKey.decode(auth.signerInfos[0].publicKey!.value).key).toEqual(keys.publicKey);
  expect(auth.fee).toMatchObject({ gasLimit: 141728n, amount: [{ amount: review.fee, denom: n.denom }], payer: "", granter: "" });
  if (n.id === "cosmos") expect(review.fee).toBe("3544");
  const document = (chainId: string) => SignDoc.encode({
    bodyBytes, authInfoBytes, chainId, accountNumber: 9007199254740993n,
  }).finish();
  expect(secp256k1.verify(signatures[0], document(n.chainId), keys.publicKey)).toBe(true);
  expect(secp256k1.verify(signatures[0], document(n.chainId + "-other"), keys.publicKey)).toBe(false);
  await expect(flow.review(account, to, "2")).rejects.toThrow("already submitted");
});

it("checks a new base account and the local gas floor without converting fees to floats", async () => {
  const state = node();
  state.account.pub_key = null;
  state.account.sequence = "0";
  state.gas = "51732";
  const review = await new MainnetTransfers().review(identity, destination, "0.000001");
  expect(review).toMatchObject({ amount: "1", fee: "2500", total: "2501" });
});

it("does not share addresses with a different chain", async () => {
  node().chain = "cosmoshub-3";
  await expect(new MainnetTransfers().review(identity, destination, "1")).rejects.toThrow("network");
  expect(fetch).toHaveBeenCalledOnce();
  expect(String(vi.mocked(fetch).mock.calls[0][0])).not.toContain(sender);
});

it("rejects foreign, self and empty destinations, wrong keys and ambiguous memos before I/O", async () => {
  node();
  for (const address of [sender, "cosmos1bad", destination.toUpperCase(), cosmosAddress("osmosis", other.publicKey),
    bech32.encode("cosmos", bech32.toWords(new Uint8Array(20)))]) {
    await expect(prepareCosmos(net.id, sender, keys.publicKey, address, 1n)).rejects.toThrow();
  }
  expect(() => nativeAddress(net.id, "bitcoin", keys.publicKey)).toThrow("profile");
  await expect(prepareCosmos(net.id, sender, other.publicKey, destination, 1n)).rejects.toThrow("sender");
  for (const text of [null, 8, "", " 4", "4 ", "123\n", "42\u202e", "x".repeat(129)]) {
    expect(() => nativeTarget({ native: net.id, memo: text })).toThrow("memo");
  }
  for (const target of [{ native: net.id, memo, tag: 1 }, { native: "xrp", memo }, { native: net.id, chainId: 1 }]) {
    expect(() => nativeTarget(target)).toThrow();
  }
  expect(fetch).not.toHaveBeenCalled();
});

it.each(["memo", "chain", "sequence", "number", "height", "reorg", "balance", "price", "key", "sync", "type", "denom"])(
  "blocks an altered %s before calling the signer", async change => {
    const state = node();
    const flow = new MainnetTransfers();
    const review = await flow.review(identity, destination, "1");
    const current = structuredClone(identity);
    if (change === "memo") current.target = { native: net.id, memo: "425" };
    if (change === "chain") current.target = { native: "osmosis", memo };
    if (change === "sequence") state.account.sequence = "27";
    if (change === "number") state.account.account_number = "9007199254740994";
    if (change === "height") state.height = "46559";
    if (change === "reorg") state.height = "46499";
    if (change === "balance") state.balance = "1000001";
    if (change === "price") state.gas = "141729";
    if (change === "key") state.account.pub_key = null;
    if (change === "sync") state.syncing = true;
    if (change === "type") state.account["@type"] = "/ethermint.types.v1.EthAccount";
    if (change === "denom") state.denom = "uosmo";
    const signer = vi.fn(sign);
    await expect(flow.execute(review.reviewId, current, signer)).rejects.toThrow();
    expect(signer).not.toHaveBeenCalled();
    expect(state.submitted).toHaveLength(0);
  },
);

it.each(["mismatch", "rejected", "lost"])("never retries a %s response or trusts a foreign transaction ID", async status => {
  const state = node();
  state.status = status;
  const flow = new MainnetTransfers();
  const review = await flow.review(identity, destination, "1");
  const result = await flow.execute(review.reviewId, identity, sign);
  expect(result).toMatchObject({ state: "unknown", txHash: hash(state.submitted[0]).toString("hex") });
  await expect(flow.execute(review.reviewId, identity, sign)).rejects.toThrow("already used");
  expect(state.submitted).toHaveLength(1);
});
