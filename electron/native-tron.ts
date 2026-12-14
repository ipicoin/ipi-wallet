import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { createBase58check } from "@scure/base";
import { BinaryWriter, WireType } from "cosmjs-types/binary";
import type { MainnetPlan } from "./mainnet.js";
import { fetchJson } from "./network.js";

const origin = "https://tron-rpc.publicnode.com";
const genesis = "00000000000000001ebf88508a03865c71d452e25f4d51194196a1d22b6653dc";
const base58check = createBase58check(sha256);
const maxFee = 300_000n; // 0.3 TRX at review and revalidation, before any free bandwidth.
const byte = WireType.Bytes;
const integer = WireType.Varint;
const bytes = (data: Uint8Array) => Buffer.from(data).toString("hex");

export function tronAddress(key: Uint8Array): string {
  if (key.length !== 33) throw new Error("Expected a compressed TRON public key");
  const coordinates = secp256k1.Point.fromBytes(key).toBytes(false).subarray(1);
  return base58check.encode(Uint8Array.of(0x41, ...keccak_256(coordinates).subarray(12)));
}

function accountBytes(value: unknown): Uint8Array {
  if (typeof value === "string" && /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(value)) {
    try {
      const account = base58check.decode(value);
      if (account.length === 21 && account[0] === 0x41 && account.slice(1, 19).some(b => b !== 0)) return account;
    } catch { /* Do not reflect rejected input in the error. */ }
  }
  throw new Error("Invalid or reserved TRON account address");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value) || "Error" in value || "error" in value) {
    throw new Error("Invalid response from the TRON provider");
  }
  return value as Record<string, unknown>;
}

function positive(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) throw new Error("Invalid TRON integer");
  return value;
}

async function post(path: string, body: object) {
  return record(await fetchJson(origin + path, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}

function blob(value: unknown, length: number): Buffer {
  if (typeof value !== "string" || value.length !== length * 2 || !/^[0-9a-f]+$/i.test(value)) {
    throw new Error("Malformed TRON block header");
  }
  return Buffer.from(value, "hex");
}

type Block = { id: Buffer; height: number; timestamp: number };

// java-tron hashes BlockHeader.raw, then replaces bytes [0,8) by the height.
// Only these header fields are supported. Any encoding drift fails the ID check.
function block(row: Record<string, unknown>): Block {
  const id = blob(row.blockID, 32);
  const header = record(record(row.block_header).raw_data);
  const height = positive(header.number);
  const timestamp = positive(header.timestamp);
  const parent = blob(header.parentHash, 32);
  const witness = blob(header.witness_address, 21);
  const version = positive(header.version);
  if (parent.readBigUInt64BE() !== BigInt(height - 1) || witness[0] !== 0x41 || version > 0x7fffffff) {
    throw new Error("Unexpected TRON block metadata");
  }
  const raw = BinaryWriter.create().tag(1, integer).int64(timestamp);
  if (header.txTrieRoot !== undefined) raw.tag(2, byte).bytes(blob(header.txTrieRoot, 32));
  raw.tag(3, byte).bytes(parent).tag(7, integer).int64(height);
  if (header.witness_id !== undefined) raw.tag(8, integer).int64(positive(header.witness_id));
  raw.tag(9, byte).bytes(witness).tag(10, integer).int32(version);
  if (header.accountStateRoot !== undefined) raw.tag(11, byte).bytes(blob(header.accountStateRoot, 32));
  const computed = Buffer.from(sha256(raw.finish()));
  computed.writeBigUInt64BE(BigInt(height));
  if (!computed.equals(id)) throw new Error("TRON block ID does not match the header");
  return { id, height, timestamp };
}

function checkPermission(value: unknown, address: string, owner: boolean) {
  const p = record(value);
  if ((owner && ((p.id !== undefined && p.id !== 0) || (p.type !== undefined && p.type !== "Owner"))) ||
      (!owner && (p.id !== 2 || p.type !== "Active")) ||
      p.threshold !== 1 || !Array.isArray(p.keys) || p.keys.length !== 1) {
    throw new Error("Unsupported TRON account permissions");
  }
  const key = record(p.keys[0]);
  if (key.address !== address || key.weight !== 1) throw new Error("TRON permission does not match the card");
}

async function account(address: string, solid: boolean, owner: boolean) {
  const result = await post(solid ? "/walletsolidity/getaccount" : "/wallet/getaccount", { address, visible: true });
  if (result.address !== address || (result.type !== undefined && result.type !== "Normal")) {
    throw new Error("Only existing, activated ordinary TRON accounts are supported");
  }
  if (!owner) return 0n;
  checkPermission(result.owner_permission, address, true);
  if (!Array.isArray(result.active_permission) || result.active_permission.length !== 1 || result.witness_permission !== undefined) {
    throw new Error("Unsupported TRON account permissions");
  }
  checkPermission(result.active_permission[0], address, false);
  return BigInt(positive(result.balance));
}

async function state(sender: string, recipient: string, reference?: Block) {
  // The full genesis hash is checked before either account leaves the wallet.
  const network = await post("/wallet/getblock", { id_or_num: "0", detail: false });
  if (network.blockID !== genesis) throw new Error("Unexpected TRON network");
  const [head, anchor, costs] = await Promise.all([
    post("/wallet/getblock", { detail: false }).then(block),
    post("/walletsolidity/getblock", { id_or_num: reference?.height.toString(), detail: false }).then(block),
    post("/wallet/getchainparameters", {}),
  ]);
  const age = Date.now() - head.timestamp;
  if (age < -10_000 || age > 30_000 || anchor.timestamp >= head.timestamp ||
      head.timestamp - anchor.timestamp > (reference ? 240_000 : 120_000) ||
      anchor.height >= head.height || head.height - anchor.height > 100 ||
      (reference && !reference.id.equals(anchor.id))) throw new Error("Stale or changed TRON reference block");
  const params = costs.chainParameter;
  if (!Array.isArray(params)) throw new Error("Missing TRON chain parameters");
  const fees = params.map(record).filter(p => p.key === "getTransactionFee");
  if (fees.length !== 1) throw new Error("Ambiguous TRON bandwidth fee");
  const price = BigInt(positive(fees[0].value));
  const [available, confirmed] = await Promise.all([
    account(sender, false, true), account(sender, true, true),
    account(recipient, false, false), account(recipient, true, false),
  ]);
  return { anchor, head, price, balance: available < confirmed ? available : confirmed };
}

// Build the only allowed contract and all protobuf envelopes locally. No node
// or renderer supplies an unsigned transaction, permission ID, memo or data.
function transfer(from: Uint8Array, to: Uint8Array, amount: bigint, anchor: Block, timestamp: number, expiration: number) {
  const payload = BinaryWriter.create().tag(1, byte).bytes(from).tag(2, byte).bytes(to).tag(3, integer).int64(amount).finish();
  const parameter = BinaryWriter.create().tag(1, byte).string("type.googleapis.com/protocol.TransferContract")
    .tag(2, byte).bytes(payload).finish();
  const contract = BinaryWriter.create().tag(1, integer).int32(1).tag(2, byte).bytes(parameter).finish();
  return BinaryWriter.create().tag(1, byte).bytes(anchor.id.subarray(6, 8))
    .tag(4, byte).bytes(anchor.id.subarray(8, 16)).tag(8, integer).int64(expiration)
    .tag(11, byte).bytes(contract).tag(14, integer).int64(timestamp).finish();
}

function envelope(raw: Uint8Array, signature: Uint8Array) {
  return BinaryWriter.create().tag(1, byte).bytes(raw).tag(2, byte).bytes(signature).finish();
}

function recoverSignature(compact: Uint8Array, digest: Uint8Array, key: Uint8Array) {
  if (compact.length !== 64 || !secp256k1.verify(compact, digest, key, { prehash: false, lowS: true, format: "compact" })) {
    throw new Error("Invalid TRON card signature");
  }
  const signature = secp256k1.Signature.fromBytes(compact, "compact");
  const signer = secp256k1.Point.fromBytes(key);
  for (const parity of [0, 1]) {
    if (signature.addRecoveryBit(parity).recoverPublicKey(digest).equals(signer)) return Uint8Array.of(...compact, parity);
  }
  throw new Error("Cannot recover the TRON sender");
}

export async function prepareTron(
  sender: string, key: Uint8Array, recipient: unknown, amount: bigint,
): Promise<MainnetPlan> {
  const publicKey = Uint8Array.from(key);
  if (sender !== tronAddress(publicKey)) throw new Error("TRON sender does not match the card");
  const from = accountBytes(sender);
  const to = accountBytes(recipient);
  if (typeof recipient !== "string" || recipient === sender) throw new Error("Unsupported TRON recipient");
  if (typeof amount !== "bigint" || amount < 1n || amount > 0x7fffffffffffffffn) throw new Error("Invalid TRX amount");
  const { anchor, head, balance, price } = await state(sender, recipient);
  const expiration = head.timestamp + 120_000;
  const expiresAtMs = expiration - 30_000;
  const raw = transfer(from, to, amount, anchor, head.timestamp, expiration);
  const digest = sha256(raw);
  const txHash = bytes(digest);
  const bandwidth = envelope(raw, new Uint8Array(65)).length + 64;
  const fee = BigInt(bandwidth) * price;
  if (fee > maxFee) throw new Error("TRON bandwidth cost exceeds the wallet limit");
  if (balance < amount + fee) throw new Error("Insufficient TRX for the amount and estimated bandwidth cost");
  function checkTime() {
    if (Date.now() >= expiresAtMs) throw new Error("TRON transfer review expired");
  }
  checkTime();
  return {
    recipient, fee, expiresAtMs, digest: Uint8Array.from(digest),
    // Native TRX has no account nonce. A fresh TAPOS reference would produce
    // a different transaction ID even if the previous payment already landed.
    spendKey: `tron:${sender}:${recipient}:${amount}`,
    details: [
      `TRON Mainnet · TRX · Reference block ${anchor.height} · One owner signature`,
      `Estimated ${bandwidth} Bandwidth × ${price} sun. Free resources can reduce the cost. The protocol does not cap this fee.`,
      "Existing accounts only. No memo. Identical payments are blocked for this session after submission.",
    ],
    async revalidate() {
      checkTime();
      const current = await state(sender, recipient, anchor);
      checkTime();
      if (current.head.height < head.height || current.head.timestamp < head.timestamp ||
          current.price !== price || current.balance < amount + fee) throw new Error("TRON state changed. Review again.");
    },
    finalize(signature) {
      checkTime();
      const transaction = bytes(envelope(raw, recoverSignature(signature, digest, publicKey)));
      return {
        txHash,
        async submit() {
          checkTime();
          const response = await post("/wallet/broadcasthex", { transaction });
          if (response.result !== true || response.code !== "SUCCESS" || response.txid !== txHash) {
            throw new Error("Unconfirmed TRON submission");
          }
          return txHash;
        },
      };
    },
  };
}
