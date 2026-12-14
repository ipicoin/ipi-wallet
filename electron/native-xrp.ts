import { secp256k1 } from "@noble/curves/secp256k1.js";
import { ripemd160 } from "@noble/hashes/legacy.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { base58xrp } from "@scure/base";
import type { MainnetPlan } from "./mainnet.js";
import { fetchJson } from "./network.js";
import { watchAddress } from "./watch-networks.js";

const endpoint = "https://s1.ripple.com:51234";
const maxDrops = 100_000_000_000_000_000n;
const maxFee = 1_000n;
const ledgerWindow = 30;
const rippleEpoch = 946_684_800;
const requireTag = 0x00020000;
const disallowXrp = 0x00080000;
const disableMaster = 0x00100000;
const depositAuth = 0x01000000;
// The two protocol placeholders, genesis account and two published sink addresses.
const specialAccounts = new Set([
  "rrrrrrrrrrrrrrrrrrrrrhoLvTp", "rrrrrrrrrrrrrrrrrrrrBZbvji",
  "rHb9CJAWyB4rj91VRWn96DkukG4bwdtyTh", "rrrrrrrrrrrrrrrrrNAMEtxvNvQ", "rrrrrrrrrrrrrrrrrrrn5RM1rHd",
]);

export function xrpAddress(key: Uint8Array): string {
  if (key.length !== 33 || !secp256k1.utils.isValidPublicKey(key)) throw new Error("Invalid XRP card key");
  const payload = Buffer.concat([Buffer.of(0), ripemd160(sha256(key))]);
  return base58xrp.encode(Buffer.concat([payload, sha256(sha256(payload)).subarray(0, 4)]));
}

function check(ok: unknown, message = "Invalid XRP Ledger response"): asserts ok {
  if (!ok) throw new Error(message);
}

function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function uint32(value: unknown, min = 0) {
  check(typeof value === "number" && Number.isInteger(value) && value >= min && value <= 0xffffffff);
  return value;
}

function drops(value: unknown) {
  check(typeof value === "string" && /^(0|[1-9]\d{0,17})$/.test(value) && BigInt(value) <= maxDrops);
  return BigInt(value);
}

async function rpc(method: "server_state" | "fee" | "account_info" | "submit", params: object = {}) {
  const reply = object(await fetchJson(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, params: [params] }),
  }));
  const result = object(reply.result);
  if (method === "account_info" && result.error === "actNotFound") {
    throw new Error("Both XRP accounts must already be activated");
  }
  check(!("error" in reply) && !("error" in result) && result.status === "success", "XRP Ledger request failed");
  return result;
}

async function validatedLedger() {
  const state = object((await rpc("server_state")).state);
  check(state.network_id === 0 && state.server_state === "full" && !state.amendment_blocked,
    "Expected a synchronized XRP Ledger mainnet server");
  const ledger = object(state.validated_ledger);
  const index = uint32(ledger.seq, 1);
  const hash = ledger.hash;
  const age = Date.now() / 1000 - rippleEpoch - uint32(ledger.close_time, 1);
  check(typeof hash === "string" && /^[A-Fa-f0-9]{64}$/.test(hash) && age >= -15 && age <= 60 &&
    index + ledgerWindow <= 0xffffffff, "Invalid or stale XRP Ledger checkpoint");
  return {
    index, hash,
    baseFee: BigInt(uint32(ledger.base_fee, 1)),
    base: BigInt(uint32(ledger.reserve_base, 1)),
    increment: BigInt(uint32(ledger.reserve_inc, 1)),
  };
}

type Ledger = Awaited<ReturnType<typeof validatedLedger>>;

function openIndex(index: unknown, ledger: Ledger) {
  const open = uint32(index, ledger.index + 1);
  check(open <= ledger.index + 5, "XRP Ledger state changed. Review again.");
  return open;
}

async function accountInfo(account: string, ledger: Ledger, current = false) {
  const selected = current ? { ledger_index: "current", queue: true } : { ledger_hash: ledger.hash };
  const result = await rpc("account_info", { account, strict: true, ...selected });
  if (current) {
    openIndex(result.ledger_current_index, ledger);
    const queue = object(result.queue_data);
    check(queue.txn_count === 0 && !queue.auth_change_queued && !queue.transactions, "Pending XRP transfer");
  } else {
    check(result.validated === true && result.ledger_hash === ledger.hash && result.ledger_index === ledger.index,
      "XRP accounts must belong to the same validated ledger");
  }
  const data = object(result.account_data);
  check(data.Account === account && data.LedgerEntryType === "AccountRoot" &&
    !("AMMID" in data || "VaultID" in data || "LoanBrokerID" in data), "Unexpected XRP account");
  if ("Sponsor" in data || "SponsoredOwnerCount" in data ||
      "SponsoringAccountCount" in data || "SponsoringOwnerCount" in data) {
    throw new Error("Sponsored XRP reserves are unsupported");
  }
  return {
    flags: uint32(data.Flags), sequence: uint32(data.Sequence, 1),
    balance: drops(data.Balance), owners: uint32(data.OwnerCount),
  };
}

async function spendState(sender: string, recipient: string, amount: bigint, tag?: number) {
  // Check chain and fee limits before disclosing either account to the server.
  const ledger = await validatedLedger();
  const quote = await rpc("fee");
  const open = openIndex(quote.ledger_current_index, ledger);
  const costs = object(quote.drops);
  const fee = drops(costs.open_ledger_fee);
  check(drops(costs.base_fee) === ledger.baseFee && fee >= ledger.baseFee &&
    fee >= drops(costs.minimum_fee) && fee <= maxFee, "XRP fee quote outside wallet limits");
  const [from, pending, to] = await Promise.all([
    accountInfo(sender, ledger), accountInfo(sender, ledger, true), accountInfo(recipient, ledger),
  ]);
  check(from.sequence === pending.sequence && from.flags === pending.flags && from.owners === pending.owners,
    "Pending XRP account changes. Review again.");
  check(!(from.flags & disableMaster), "XRP master key is disabled");
  check(!(to.flags & (depositAuth | disallowXrp)), "XRP destination restricts deposits");
  check(tag !== undefined || !(to.flags & requireTag), "This XRP account requires a destination tag");
  const reserve = ledger.base + BigInt(from.owners) * ledger.increment;
  const required = amount + fee + reserve;
  check(from.balance >= required && pending.balance >= required, "Insufficient XRP after account reserve and fee");
  return { fee, sequence: from.sequence, reserve, index: ledger.index, hash: ledger.hash, open };
}

function integer(value: number) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

function positiveXrp(value: bigint) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(value | (1n << 62n));
  return bytes;
}

function hash(prefix: "STX" | "TXN", blob: Buffer) {
  return Buffer.from(sha512(Buffer.concat([Buffer.from(prefix + "\0"), blob])).subarray(0, 32));
}

export async function prepareXrp(
  sender: string, key: Uint8Array, rawRecipient: unknown, amount: bigint, tag?: number,
): Promise<MainnetPlan> {
  const publicKey = Buffer.from(key);
  check(sender === xrpAddress(publicKey), "XRP sender does not match the card");
  const recipient = watchAddress("xrp", rawRecipient);
  check(sender !== recipient && !specialAccounts.has(recipient), "Unsupported XRP destination");
  check(typeof amount === "bigint" && amount > 0n && amount <= maxDrops, "Invalid XRP amount");
  check(tag === undefined || (Number.isInteger(tag) && tag >= 0 && tag <= 0xffffffff), "Invalid XRP destination tag");
  const review = await spendState(sender, recipient, amount, tag);
  const { fee, sequence, reserve } = review;
  const last = review.index + ledgerWindow;

  // Fixed canonical order for native single-signed Payment only. The ID
  // fields contain 20 bytes, excluding Base58 version and checksum.
  const payment = (der?: Uint8Array) => Buffer.concat([
    Buffer.from("1200002280000000", "hex"), // Payment, tfFullyCanonicalSig
    Buffer.of(0x24), integer(sequence),
    ...(tag === undefined ? [] : [Buffer.of(0x2e), integer(tag)]),
    Buffer.of(0x20, 0x1b), integer(last),
    Buffer.of(0x61), positiveXrp(amount),
    Buffer.of(0x68), positiveXrp(fee),
    Buffer.of(0x73, 33), publicKey,
    ...(der ? [Buffer.of(0x74, der.length), der] : []),
    Buffer.of(0x81, 20), base58xrp.decode(sender).subarray(1, 21),
    Buffer.of(0x83, 20), base58xrp.decode(recipient).subarray(1, 21),
  ]);
  const digest = hash("STX", payment());
  return {
    recipient, fee, digest: Uint8Array.from(digest), spendKey: `xrpl:0:${sender}:${sequence}`,
    details: [
      `Destination tag · ${tag ?? "None"}`,
      `Account reserve · ${reserve} drops · Sequence ${sequence} · Last ledger ${last}`,
    ],
    async revalidate() {
      const current = await spendState(sender, recipient, amount, tag);
      check(current.sequence === sequence && current.fee === fee && current.reserve === reserve &&
        current.index >= review.index && (current.index !== review.index || current.hash === review.hash) &&
        current.open + 1 <= last, "XRP sequence, fee, reserve or ledger changed. Review again.");
    },
    finalize(signature) {
      check(signature.length === 64 && secp256k1.verify(signature, digest, publicKey,
        { prehash: false, lowS: true, format: "compact" }), "Invalid XRP card signature");
      const der = secp256k1.Signature.fromBytes(signature, "compact").toBytes("der");
      const blob = payment(der);
      const txHash = hash("TXN", blob).toString("hex");
      const tx_blob = blob.toString("hex").toUpperCase();
      return {
        txHash,
        async submit() {
          const result = await rpc("submit", { tx_blob, fail_hard: true });
          check(result.accepted === true && result.applied === true && result.broadcast === true &&
            result.queued === false && result.engine_result === "tesSUCCESS" && result.engine_result_code === 0 &&
            result.tx_blob === tx_blob && object(result.tx_json).hash === txHash.toUpperCase(),
          "Uncertain XRP submission");
          return txHash;
        },
      };
    },
  };
}
