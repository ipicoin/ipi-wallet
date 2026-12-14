import { secp256k1 } from "@noble/curves/secp256k1.js";
import { Address, p2pkh, p2wpkh, SigHash, Transaction } from "@scure/btc-signer";
import { ENDPOINTS } from "./config.js";
import type { MainnetPlan } from "./mainnet.js";
import { fetchJson, fetchText } from "./network.js";

const API = ENDPOINTS.bitcoinMainnet;
const GENESIS = "000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f";
const MAX_MONEY = 21_000_000n * 100_000_000n;
const MIN_OUTPUT = 546n;
const MAX_RATE = 100;
// Upper bounds for one compressed P2WPKH input and one or two P2WPKH outputs.
const ONE_OUTPUT_VBYTES = 110;
const TWO_OUTPUT_VBYTES = 141;

type Utxo = { txid: string; vout: number; value: bigint };

function confirmedUtxos(rows: unknown): Utxo[] {
  if (!Array.isArray(rows)) throw new Error("Invalid Bitcoin UTXO response");
  const result: Utxo[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.txid !== "string" || !/^[0-9a-f]{64}$/.test(row.txid)
        || !Number.isSafeInteger(row.vout) || row.vout < 0 || row.vout >= 0xffffffff
        || !Number.isSafeInteger(row.value) || row.value < 0 || BigInt(row.value) > MAX_MONEY
        || typeof row.status?.confirmed !== "boolean") {
      throw new Error("Malformed Bitcoin UTXO");
    }
    const key = `${row.txid}:${row.vout}`;
    if (seen.has(key)) throw new Error("Duplicate Bitcoin UTXO");
    seen.add(key);
    if (!row.status.confirmed) continue;
    if (!Number.isSafeInteger(row.status.block_height) || row.status.block_height <= 0) {
      throw new Error("Missing Bitcoin confirmation height");
    }
    result.push({ txid: row.txid, vout: row.vout, value: BigInt(row.value) });
  }
  return result;
}

async function bitcoinState(sender: string) {
  if ((await fetchText(`${API}/block-height/0`)).trim() !== GENESIS) throw new Error("Expected Bitcoin Mainnet");
  const [rows, quote] = await Promise.all([
    fetchJson(`${API}/address/${sender}/utxo`),
    fetchJson(`${API}/v1/fees/recommended`),
  ]);
  if (!quote || typeof quote !== "object" || !("halfHourFee" in quote)
      || typeof quote.halfHourFee !== "number" || !Number.isSafeInteger(quote.halfHourFee)
      || quote.halfHourFee < 1 || quote.halfHourFee > MAX_RATE) {
    throw new Error("Bitcoin fee quote outside wallet limits");
  }
  return { utxos: confirmedUtxos(rows), rate: BigInt(quote.halfHourFee) };
}

function selectInput(utxos: Utxo[], amount: bigint, rate: bigint) {
  for (const input of utxos.sort((a, b) => Number(a.value - b.value))) {
    const remaining = input.value - amount;
    const size = remaining === rate * BigInt(ONE_OUTPUT_VBYTES) ? ONE_OUTPUT_VBYTES : TWO_OUTPUT_VBYTES;
    const fee = rate * BigInt(size);
    const change = remaining - fee;
    if (size === ONE_OUTPUT_VBYTES || change >= MIN_OUTPUT) return { input, size, fee, change };
  }
  throw new Error("A single confirmed Bitcoin input must cover the amount and fees without dust change");
}

async function verifyInput(input: Utxo, script: Uint8Array): Promise<void> {
  const url = `${API}/tx/${input.txid}`;
  const [raw, status] = await Promise.all([
    fetchText(`${url}/hex`).then((hex) => hex.trim()),
    fetchJson(`${url}/outspend/${input.vout}`),
  ]);
  if (!status || typeof status !== "object" || !("spent" in status) || status.spent !== false) {
    throw new Error("Bitcoin input is spent or unavailable");
  }
  if (!/^[0-9a-fA-F]+$/.test(raw) || raw.length % 2 !== 0) throw new Error("Invalid Bitcoin funding transaction");
  const funding = Transaction.fromRaw(Buffer.from(raw, "hex"), { allowUnknownOutputs: true });
  if (funding.id !== input.txid || funding.outputsLength <= input.vout || funding.inputsLength === 0
      || funding.getInput(0).index === 0xffffffff) {
    throw new Error("Mismatched or unsupported Bitcoin funding transaction");
  }
  const output = funding.getOutput(input.vout);
  if (output.amount !== input.value || !output.script || !Buffer.from(script).equals(output.script)) {
    throw new Error("Bitcoin input value or ownership does not match the funding transaction");
  }
}

export async function prepareBitcoin(
  sender: string, key: Uint8Array, recipient: unknown, amount: bigint,
): Promise<MainnetPlan> {
  const owner = p2wpkh(key);
  if (owner.address !== sender) throw new Error("Bitcoin sender does not match the card");
  if (typeof recipient !== "string" || !/^bc1q[a-z0-9]{38}$/.test(recipient) || sender === recipient) {
    throw new Error("Expected another native P2WPKH Bitcoin Mainnet address");
  }
  const destination = Address().decode(recipient);
  if (destination.type !== "wpkh" || destination.hash.every(byte => byte === 0)) {
    throw new Error("Unsupported Bitcoin recipient");
  }
  if (amount < MIN_OUTPUT || amount > MAX_MONEY) throw new Error("Bitcoin amount outside wallet limits");
  const { utxos, rate } = await bitcoinState(sender);
  const { input, size, fee, change } = selectInput(utxos, amount, rate);
  await verifyInput(input, owner.script);

  const tx = new Transaction({ version: 2 });
  tx.addInput({
    txid: input.txid, index: input.vout, sequence: 0xffffffff, sighashType: SigHash.ALL,
    witnessUtxo: { script: owner.script, amount: input.value },
  });
  tx.addOutputAddress(recipient, amount);
  if (change) tx.addOutputAddress(sender, change);
  // BIP-143 specifies the corresponding P2PKH scriptCode for a P2WPKH input.
  const digest = tx.preimageWitnessV0(0, p2pkh(key).script, SigHash.ALL, input.value);
  const outpoint = `${input.txid}:${input.vout}`;
  return {
    recipient, fee, digest, spendKey: `bitcoin:${outpoint}`,
    details: [
      `P2WPKH · ${rate} sat/vB · Budget ${size} vB`,
      `Input ${outpoint} · ${input.value} sat`,
      change ? `Change ${change} sat to ${sender}` : "No change",
    ],
    async revalidate() {
      const current = await bitcoinState(sender);
      if (current.rate !== rate || !current.utxos.some((row) =>
        row.txid === input.txid && row.vout === input.vout && row.value === input.value)) {
        throw new Error("Bitcoin input or fees changed. Review again.");
      }
      await verifyInput(input, owner.script);
    },
    finalize(signature) {
      const der = secp256k1.Signature.fromBytes(signature, "compact").toBytes("der");
      const witnessSignature = Uint8Array.from([...der, SigHash.ALL]);
      tx.updateInput(0, { partialSig: [[key, witnessSignature]] });
      tx.finalize();
      if (tx.fee !== fee || tx.vsize > size || tx.inputsLength !== 1) throw new Error("Bitcoin fee or input mismatch");
      const raw = Buffer.from(tx.extract()).toString("hex");
      return {
        txHash: tx.id,
        submit: async () => (await fetchText(`${API}/tx`, {
          method: "POST", headers: { "content-type": "text/plain" }, body: raw,
        })).trim(),
      };
    },
  };
}
