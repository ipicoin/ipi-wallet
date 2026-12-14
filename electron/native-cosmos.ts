import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bech32 } from "@scure/base";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { PubKey } from "cosmjs-types/cosmos/crypto/secp256k1/keys";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { AuthInfo, SignDoc, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { COSMOS_NETWORKS, type CosmosId } from "./cosmos-networks.js";
import type { MainnetPlan } from "./mainnet.js";
import { validMemo } from "./native-coins.js";
import { fetchJson } from "./network.js";
import { watchAddress } from "./watch-networks.js";

type Network = (typeof COSMOS_NETWORKS)[number];
const keyType = "/cosmos.crypto.secp256k1.PubKey";
const tendermint = "/cosmos/base/tendermint/v1beta1";
const txPath = "/cosmos/tx/v1beta1";
const maxGas = 400_000n;
const minGas = 100_000n;
const blockWindow = 60n;

function check(ok: unknown, reason = "Invalid Cosmos SDK response"): asserts ok {
  if (!ok) throw new Error(reason);
}

function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function uint(value: unknown, bits = 64) {
  check(typeof value === "string" && /^(0|[1-9][0-9]{0,77})$/.test(value) && BigInt(value) < (1n << BigInt(bits)));
  return BigInt(value);
}

function networkFor(id: CosmosId): Network {
  const net = COSMOS_NETWORKS.find(row => row.id === id);
  check(net, "Unsupported Cosmos SDK network");
  return net;
}

export function cosmosAddress(id: CosmosId, key: Uint8Array): string {
  const { prefix } = networkFor(id);
  check(key.length === 33 && secp256k1.utils.isValidPublicKey(key), "Invalid Cosmos card key");
  return bech32.encode(prefix, bech32.toWords(ripemd160(sha256(key))));
}

// Local, per-network price in base units. Never sign a fee or transaction
// supplied by the REST node. Round fractional base units up exactly once.
function feeFor(net: Network, gas: bigint) {
  check(gas >= minGas && gas <= maxGas, "Simulation exceeds the wallet gas limit");
  check(/^\d{1,20}(?:\.\d{1,18})?$/.test(net.gasPrice), "Invalid Cosmos fee policy");
  const [whole, fraction = ""] = net.gasPrice.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const price = BigInt(whole + fraction);
  check(price > 0n, "Missing Cosmos fee policy");
  return (price * gas + scale - 1n) / scale;
}

async function liveHeight(net: Network) {
  const url = net.origin + tendermint;
  const node = object(await fetchJson(url + "/node_info"));
  check(object(node.default_node_info).network === net.chainId, "Unexpected Cosmos network");
  const [sync, set] = await Promise.all([
    fetchJson(url + "/syncing"), fetchJson(url + "/validatorsets/latest?pagination.limit=1"),
  ]);
  check(object(sync).syncing === false, "Network node is still syncing");
  const height = uint(object(set).block_height);
  check(height > 0n && height + blockWindow < (1n << 63n), "Invalid Cosmos block height");
  return height;
}

async function state(net: Network, sender: string, key: Uint8Array) {
  // Verify public network metadata before disclosing the sender.
  const height = await liveHeight(net);
  const [auth, bank] = await Promise.all([
    fetchJson(net.origin + "/cosmos/auth/v1beta1/accounts/" + sender),
    fetchJson(net.origin + "/cosmos/bank/v1beta1/balances/" + sender + "/by_denom?denom=" + net.denom),
  ]).catch((err: unknown) => {
    if (err instanceof Error && err.message === "HTTP 404") throw new Error("Account unavailable. Check the network and funding.");
    throw err;
  });
  const account = object(object(auth).account);
  // Exclude vesting/module accounts, multisig and Ethermint account types.
  check(account["@type"] === "/cosmos.auth.v1beta1.BaseAccount" && account.address === sender,
    "Expected the card's ordinary Cosmos account");
  const sequence = uint(account.sequence);
  const accountNumber = uint(account.account_number);
  if (account.pub_key === null) {
    check(sequence === 0n, "Missing Cosmos account key");
  } else {
    const pub = object(account.pub_key);
    check(pub["@type"] === keyType && pub.key === Buffer.from(key).toString("base64"), "Unexpected Cosmos account key");
  }
  const coin = object(object(bank).balance);
  check(coin.denom === net.denom, "Unexpected Cosmos balance denomination");
  return { height, sequence, accountNumber, balance: uint(coin.amount, 256) };
}

function post(bytes: Uint8Array, broadcast = false): RequestInit {
  return {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ tx_bytes: Buffer.from(bytes).toString("base64"),
      ...(broadcast ? { mode: "BROADCAST_MODE_SYNC" } : {}) }),
  };
}

async function simulate(net: Network, bytes: Uint8Array) {
  const reply = object(await fetchJson(net.origin + txPath + "/simulate", post(bytes)));
  const gas = uint(object(reply.gas_info).gas_used);
  check(gas > 0n && gas <= maxGas && !("code" in reply) && !("error" in reply),
    "Cannot simulate this Cosmos transfer within the wallet gas limit");
  return gas;
}

export async function prepareCosmos(
  id: CosmosId, sender: string, key: Uint8Array, destination: unknown, amount: bigint, memo = "",
): Promise<MainnetPlan> {
  const net = networkFor(id);
  const publicKey = Uint8Array.from(key);
  check(sender === cosmosAddress(id, publicKey), "Cosmos sender does not match the card");
  const recipient = watchAddress(id, destination);
  check(recipient === destination && recipient !== sender &&
    recipient !== bech32.encode(net.prefix, bech32.toWords(new Uint8Array(20))), "Invalid Cosmos recipient");
  check(typeof amount === "bigint" && amount > 0n && amount < (1n << 128n), "Invalid Cosmos amount");
  check(memo === "" || validMemo(memo), "Invalid public memo");
  const account = await state(net, sender, publicKey);
  const { sequence, accountNumber } = account;
  const timeoutHeight = account.height + blockWindow;
  const message = MsgSend.encode({
    fromAddress: sender, toAddress: recipient, amount: [{ denom: net.denom, amount: String(amount) }],
  }).finish();
  const bodyBytes = TxBody.encode(TxBody.fromPartial({
    messages: [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: message }], memo, timeoutHeight,
  })).finish();
  const authBytes = (gasLimit: bigint, fee: bigint) => AuthInfo.encode(AuthInfo.fromPartial({
    signerInfos: [{
      publicKey: { typeUrl: keyType, value: PubKey.encode({ key: publicKey }).finish() },
      modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } }, sequence,
    }],
    fee: { amount: [{ denom: net.denom, amount: String(fee) }], gasLimit },
  })).finish();
  const encode = (authInfoBytes: Uint8Array, signature = new Uint8Array(64)) =>
    TxRaw.encode({ bodyBytes, authInfoBytes, signatures: [signature] }).finish();
  const enough = (fee: bigint, balance: bigint) => check(balance >= amount + fee, "Insufficient balance for amount and fee");
  const floor = feeFor(net, minGas);
  enough(floor, account.balance);
  const used = await simulate(net, encode(authBytes(minGas, floor)));
  const adjusted = (used * 14n + 9n) / 10n;
  const gasLimit = adjusted < minGas ? minGas : adjusted;
  const fee = feeFor(net, gasLimit);
  enough(fee, account.balance);
  const authInfoBytes = authBytes(gasLimit, fee);
  const signBytes = SignDoc.encode({ bodyBytes, authInfoBytes, chainId: net.chainId, accountNumber }).finish();
  const digest = sha256(signBytes);
  return {
    recipient, fee, digest: Uint8Array.from(digest), spendKey: `cosmos:${net.chainId}:${sender}:${sequence}`,
    details: [
      `Chain ID · ${net.chainId} · Sequence ${sequence} · Last block ${timeoutHeight}`,
      `Gas limit · ${gasLimit} · Price ${net.gasPrice} ${net.denom} per gas`,
    ],
    async revalidate() {
      const current = await state(net, sender, publicKey);
      check(current.sequence === sequence && current.accountNumber === accountNumber &&
        current.height >= account.height && current.height + 2n <= timeoutHeight,
      "Cosmos account or block changed. Review again.");
      enough(fee, current.balance);
      check(await simulate(net, encode(authInfoBytes)) <= gasLimit, "Gas estimate changed. Review again.");
    },
    finalize(signature) {
      check(signature.length === 64 && secp256k1.verify(signature, digest, publicKey,
        { prehash: false, lowS: true, format: "compact" }), "Invalid Cosmos card signature");
      const bytes = encode(authInfoBytes, Uint8Array.from(signature));
      const txHash = Buffer.from(sha256(bytes)).toString("hex");
      return {
        txHash,
        async submit() {
          const result = object(await fetchJson(net.origin + txPath + "/txs", post(bytes, true)));
          const tx = object(result.tx_response);
          check((tx.code === 0 || tx.code === "0") && tx.height === "0" &&
            typeof tx.txhash === "string" && tx.txhash.toLowerCase() === txHash &&
            !("error" in result), "Uncertain Cosmos submission");
          return txHash;
        },
      };
    },
  };
}
