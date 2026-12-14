import { setTimeout as pause } from "node:timers/promises";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Address, p2pkh, p2wpkh, RawTx, SigHash, Transaction } from "@scure/btc-signer";
import type { MainnetPlan } from "./mainnet.js";
import { fetchJson } from "./network.js";

const chains = {
  litecoin: {
    symbol: "LTC", unit: "litoshi", api: "https://api.blockcypher.com/v1/ltc/main",
    genesis: "12a765e31ffd4059bada1e25190f6e98c99d9714d334efa41a195a7e7e04bfe2",
    network: { bech32: "ltc", pubKeyHash: 48, scriptHash: 50, wif: 176 },
    minimum: 3_000n, maximum: 84_000_000n * 100_000_000n,
    oneOutput: 110, twoOutputs: 141, type: "wpkh", version: 2,
    recipient: /^ltc1q[a-z0-9]{38}$/, expected: "Expected an ltc1q Litecoin P2WPKH address",
  },
  dogecoin: {
    symbol: "DOGE", unit: "koinu", api: "https://api.blockcypher.com/v1/doge/main",
    genesis: "1a91e3dace36e2be3bf030a65679fe821aa1d6ef92e7c9902eb318182c355691",
    network: { bech32: "doge", pubKeyHash: 30, scriptHash: 22, wif: 158 },
    minimum: 1_000_000n, maximum: BigInt(Number.MAX_SAFE_INTEGER),
    oneOutput: 192, twoOutputs: 226, type: "pkh", version: 1,
    recipient: /^D[1-9A-HJ-NP-Za-km-z]{33}$/, expected: "Expected a Dogecoin P2PKH address beginning with D",
  },
  dash: {
    symbol: "DASH", unit: "duff", api: "https://api.blockcypher.com/v1/dash/main",
    genesis: "00000ffd590b1485b3caadc19b22e6379c733355108f107a430458cdf3407ab6",
    network: { bech32: "dash", pubKeyHash: 76, scriptHash: 16, wif: 204 },
    minimum: 3_000n, maximum: 21_000_000n * 100_000_000n,
    oneOutput: 192, twoOutputs: 226, type: "pkh", version: 2,
    recipient: /^X[1-9A-HJ-NP-Za-km-z]{33}$/, expected: "Expected a Dash P2PKH address beginning with X",
  },
} as const;
type ChainId = keyof typeof chains;
type Chain = typeof chains[ChainId];
type Coin = { txid: string; vout: number; height: number; value: bigint };
const validHash = /^[a-f0-9]{64}$/;
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

function check(ok: unknown, reason: string): asserts ok {
  if (!ok) throw new Error(reason);
}

function record(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value) &&
    !("error" in value) && !("errors" in value), "Unavailable or malformed UTXO response");
  return value as Record<string, unknown>;
}

function whole(value: unknown, minimum = 0): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= minimum;
}

function account(id: ChainId, key: Uint8Array) {
  check(typeof id === "string" && Object.hasOwn(chains, id), "Unsupported UTXO network");
  check(key.length === 33 && secp256k1.utils.isValidPublicKey(key), "Invalid compressed card key");
  return id === "litecoin" ? p2wpkh(key, chains[id].network) : p2pkh(key, chains[id].network);
}

export function utxoAddress(id: ChainId, key: Uint8Array): string {
  return account(id, key).address;
}

export function utxoBroadcastReady(): boolean {
  return /^[a-zA-Z0-9]{16,128}$/.test(process.env.IPI_WALLET_BLOCKCYPHER_TOKEN ?? "");
}

// Space requests in a review or recheck for the provider's 3 calls/s public tier.
// These are separate GETs to avoid disclosing a card address on the wrong chain.
async function read(url: string) {
  await pause(350);
  return record(await fetchJson(url));
}

async function state(chain: Chain, sender: string) {
  const genesis = await read(chain.api + "/blocks/0");
  check(genesis.height === 0 && genesis.hash === chain.genesis, "Unexpected UTXO genesis block");
  const metadata = await read(chain.api);
  const height = metadata.height;
  check(metadata.name === chain.symbol + ".main" && whole(height, 1), "Unexpected UTXO network");
  let rate: bigint;
  if (chain === chains.dogecoin) {
    // Dogecoin Core recommends 0.01 DOGE per 1000 bytes, prorated by byte.
    rate = 1_000n;
  } else {
    const quote = metadata.medium_fee_per_kb;
    check(whole(quote, 1) && quote <= 100_000, chain.symbol + " fee quote outside wallet limits");
    rate = (BigInt(quote) + 999n) / 1000n;
  }
  const wallet = await read(chain.api + "/addrs/" + sender + "?unspentOnly=true");
  check(wallet.address === sender, "Unexpected UTXO address");
  check(Array.isArray(wallet.txrefs) && wallet.txrefs.length, "No confirmed outputs available");
  const seen = new Set<string>();
  const coins: Coin[] = [];
  for (const raw of wallet.txrefs) {
    const row = record(raw);
    const { tx_hash: txid, tx_output_n: vout, block_height: block, value } = row;
    check(typeof txid === "string" && validHash.test(txid) && row.tx_input_n === -1 &&
      whole(vout) && vout < 0xffffffff && whole(value) && BigInt(value) <= chain.maximum &&
      whole(block, 1) && block <= height && whole(row.confirmations, 1) &&
      row.double_spend === false && row.spent === false && !("spent_by" in row), "Invalid or spent funding output");
    const outpoint = txid + ":" + vout;
    check(!seen.has(outpoint), "Duplicate funding output");
    seen.add(outpoint);
    coins.push({ txid, vout, height: block, value: BigInt(value) });
  }
  return { coins, rate };
}

function select(chain: Chain, coins: Coin[], amount: bigint, rate: bigint) {
  for (const input of coins.sort((a, b) => Number(a.value - b.value))) {
    const remaining = input.value - amount;
    const size = remaining === rate * BigInt(chain.oneOutput) ? chain.oneOutput : chain.twoOutputs;
    const fee = rate * BigInt(size);
    const change = remaining - fee;
    if (size === chain.oneOutput || change >= chain.minimum) return { input, size, fee, change };
  }
  throw new Error("One confirmed " + chain.symbol + " input must cover the amount and fee without dust change");
}

async function verifyFunding(chain: Chain, input: Coin, script: Uint8Array) {
  const info = await read(`${chain.api}/txs/${input.txid}?includeHex=true&outstart=${input.vout}&limit=1`);
  check(info.hash === input.txid && info.block_height === input.height && whole(info.confirmations, 1) &&
    info.double_spend === false && Array.isArray(info.outputs) && info.outputs.length === 1,
    "Unavailable or unconfirmed funding transaction");
  const reported = record(info.outputs[0]);
  check(!("spent_by" in reported) && reported.script === hex(script) && reported.value === Number(input.value),
    "Spent or mismatched funding output");
  check(typeof info.hex === "string" && info.hex.length % 2 === 0 && /^[a-fA-F0-9]+$/.test(info.hex), "Invalid raw funding transaction");
  const raw = Buffer.from(info.hex, "hex");
  if (chain === chains.dash) {
    // Dash packs nType into the high 16 bits of the version word. Parse only
    // ordinary type-0 transactions, with no DIP payload or witness marker.
    check(raw.length >= 5 && [1, 2, 3].includes(raw.readUInt32LE(0)) && raw[4] !== 0,
      "Unsupported Dash funding transaction");
  }
  const funding = Transaction.fromRaw(raw, { allowUnknownOutputs: true });
  check(funding.id === input.txid && funding.inputsLength > 0 && funding.outputsLength > input.vout &&
    funding.getInput(0).index !== 0xffffffff && (chain.type === "wpkh" || !funding.hasWitnesses),
    "Mismatched or unsupported funding transaction");
  const output = funding.getOutput(input.vout);
  check(output.amount === input.value && output.script && Buffer.from(script).equals(output.script),
    "Funding value or ownership does not match the transaction");
  return raw;
}

// Legacy SIGHASH_ALL for exactly one P2PKH input. Put the verified script
// into scriptSig and append the four-byte little-endian hash type.
function legacyDigest(tx: Transaction, script: Uint8Array): Uint8Array {
  const unsigned = RawTx.decode(tx.unsignedTx);
  check(unsigned.inputs.length === 1 && !unsigned.segwitFlag, "Expected one legacy input");
  unsigned.inputs[0].finalScriptSig = script;
  return sha256(sha256(Buffer.concat([RawTx.encode(unsigned), Buffer.from([SigHash.ALL, 0, 0, 0])])));
}

async function broadcast(chain: Chain, raw: string, txid: string) {
  check(utxoBroadcastReady(), "BlockCypher broadcast unavailable in this installation");
  try {
    const reply = record(await fetchJson(chain.api + "/txs/push?token=" + process.env.IPI_WALLET_BLOCKCYPHER_TOKEN, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx: raw }),
    }));
    if (reply.hash === txid && reply.double_spend === false) return txid;
  } catch {
    // Drop transport and provider details. They may include the URL credential.
  }
  throw new Error("UTXO submission uncertain");
}

export async function prepareUtxo(
  id: ChainId, sender: string, key: Uint8Array, recipient: unknown, amount: bigint,
): Promise<MainnetPlan> {
  const owner = account(id, key);
  const chain = chains[id];
  check(owner.address === sender, "UTXO sender does not match the selected card profile");
  const litecoin = id === "litecoin";
  const { expected } = chain;
  check(typeof recipient === "string" && recipient !== sender && chain.recipient.test(recipient), expected);
  const decoded = Address(chain.network).decode(recipient);
  check(decoded.type === chain.type && decoded.hash.some(byte => byte !== 0), expected);
  check(typeof amount === "bigint" && amount >= chain.minimum && amount <= chain.maximum,
    `Amount must be between ${chain.minimum} and ${chain.maximum} ${chain.unit}`);
  const { coins, rate } = await state(chain, sender);
  const { input, size, fee, change } = select(chain, coins, amount, rate);
  const raw = await verifyFunding(chain, input, owner.script);
  const tx = new Transaction({ version: chain.version });
  tx.addInput({
    txid: input.txid, index: input.vout, sequence: 0xffffffff, sighashType: SigHash.ALL,
    ...(litecoin ? { witnessUtxo: { amount: input.value, script: owner.script } } : { nonWitnessUtxo: raw }),
  });
  tx.addOutputAddress(recipient, amount, chain.network);
  if (change) tx.addOutputAddress(sender, change, chain.network);
  const digest = litecoin ? tx.preimageWitnessV0(0, p2pkh(key).script, SigHash.ALL, input.value)
    : legacyDigest(tx, owner.script);
  const outpoint = `${input.txid}:${input.vout}`;
  return {
    digest, recipient, fee, spendKey: `utxo:${outpoint}`,
    details: [
      `${litecoin ? "P2WPKH" : "P2PKH"} · ${rate} ${chain.unit}/${litecoin ? "vB" : "B"} · Budget ${size} ${litecoin ? "vB" : "B"}`,
      `Input ${outpoint} · ${input.value} ${chain.unit}`,
      change ? `Change ${change} ${chain.unit} to ${sender}` : "No change",
    ],
    async revalidate() {
      const current = await state(chain, sender);
      check(current.rate <= rate && current.coins.some(row => row.txid === input.txid &&
        row.vout === input.vout && row.value === input.value && row.height === input.height),
        "Funding output or fees changed. Review again.");
      await verifyFunding(chain, input, owner.script);
    },
    finalize(signature) {
      const der = secp256k1.Signature.fromBytes(signature, "compact").toBytes("der");
      tx.updateInput(0, { partialSig: [[key, Uint8Array.from([...der, SigHash.ALL])]] });
      tx.finalize();
      check(tx.fee === fee && tx.vsize <= size && tx.inputsLength === 1 && tx.hasWitnesses === litecoin,
        "Signed transaction does not match its fee or input budget");
      const signed = hex(tx.extract());
      const txHash = tx.id;
      return { txHash, submit: () => broadcast(chain, signed, txHash) };
    },
  };
}
