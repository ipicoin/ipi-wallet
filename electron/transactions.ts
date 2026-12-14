import { createHash } from "node:crypto";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import type { CardTransfer, TransferLookup } from "./transfer-types.js";

export type { CardTransfer } from "./transfer-types.js";

type TransferReview = Pick<CardTransfer, "sender" | "recipient" | "amount" | "fee">;
type Receipt = { code: number; height: string; tx: unknown; events: unknown[] };
const transactionsUrl = `${ENDPOINTS.rest}/cosmos/tx/v1beta1/txs`;
const historyLimit = 20;

function transactionHash(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/i.test(value)) throw new Error("Invalid transaction hash");
  return value.toUpperCase();
}

export function signedHash(bytes: Uint8Array, expected: string): string {
  const hash = transactionHash(expected);
  if (!bytes.length || createHash("sha256").update(bytes).digest("hex").toUpperCase() !== hash) {
    throw new Error("Transaction hash does not match the signed bytes");
  }
  return hash;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function transactionResult(payload: unknown, hash: string) {
  const response = isRecord(payload) ? payload.tx_response : null;
  if (!isRecord(response) || transactionHash(response.txhash) !== hash) throw new Error("Unexpected transaction response");
  const raw = response.code;
  const code = typeof raw === "string" && /^(0|[1-9]\d{0,9})$/.test(raw) ? Number(raw) : raw;
  if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 0xffffffff) {
    throw new Error("Invalid transaction result code");
  }
  return { code, response };
}

// A synchronous broadcast acknowledges submission only. A lost or ambiguous
// reply cannot prove rejection, and the signed bytes must never be resubmitted.
export async function postOnce(bytes: Uint8Array, hash: string): Promise<number | null> {
  try {
    const payload = await fetchJson(transactionsUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx_bytes: Buffer.from(bytes).toString("base64"), mode: "BROADCAST_MODE_SYNC" }),
    });
    const { code, response } = transactionResult(payload, hash);
    if (response.height !== undefined && response.height !== "0" && response.height !== 0) return null;
    return code;
  } catch {
    return null;
  }
}

export async function lookup(hash: string): Promise<Receipt> {
  hash = transactionHash(hash);
  const payload = await fetchJson(`${transactionsUrl}/${hash}`);
  const { code, response } = transactionResult(payload, hash);
  const height = response.height;
  if (typeof height !== "string" || !/^[1-9]\d{0,18}$/.test(height) || BigInt(height) > 0x7fff_ffff_ffff_ffffn) {
    throw new Error("Invalid transaction block height");
  }
  return { code, height, tx: isRecord(payload) ? payload.tx : undefined, events: Array.isArray(response.events) ? response.events : [] };
}

function compareTransfer(tx: unknown, review: TransferReview): TransferLookup["match"] {
  if (tx === undefined) return "hash";
  const singleCoin = (coins: unknown, amount: string) => Array.isArray(coins) && coins.length === 1 &&
    coins[0]?.denom === CHAIN.baseDenom && coins[0]?.amount === amount;
  if (!isRecord(tx) || !isRecord(tx.body) || !isRecord(tx.auth_info) || !isRecord(tx.auth_info.fee)) return "mismatch";
  const messages = tx.body.messages;
  if (!Array.isArray(messages) || messages.length !== 1) return "mismatch";
  const message = messages[0];
  return message?.["@type"] === "/cosmos.bank.v1beta1.MsgSend" && message.from_address === review.sender &&
    message.to_address === review.recipient && singleCoin(message.amount, review.amount) &&
    singleCoin(tx.auth_info.fee.amount, review.fee) ? "verified" : "mismatch";
}

async function waitForReceipt(hash: string, active: () => boolean): Promise<Receipt | null> {
  const deadline = Date.now() + 60_000;
  while (active() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    if (!active()) return null;
    try {
      return await lookup(hash);
    } catch (error) {
      // Only a missing transaction is expected while a node indexes a block.
      if (!(error instanceof Error && error.message === "HTTP 404")) return null;
    }
  }
  return null;
}

/** Personal payments only. The owner resets this ledger when the public identity changes. */
export class CardTransfers {
  #entries: CardTransfer[] = [];
  #checks = new Map<CardTransfer, Promise<CardTransfer>>();

  constructor(saved: CardTransfer[] = [], private readonly persist?: (pending: CardTransfer[], beforePost: boolean) => void) {
    this.#entries = saved.map(row => ({ ...row }));
  }

  pending(): CardTransfer[] {
    return this.#entries.filter(row => row.state === "pending").map(row => ({ ...row }));
  }

  hasPendingMatch(recipient: string, amount: string): boolean {
    return this.#entries.some(row => row.state === "pending" && row.recipient === recipient && row.amount === amount);
  }

  hasHash(hash: string): boolean {
    return this.#entries.some(row => row.txHash === hash);
  }

  reset(): void {
    this.#entries = [];
    this.#checks.clear();
  }

  list(page = 0): CardTransfer[] {
    if (!Number.isSafeInteger(page) || page < 0) throw new Error("Invalid transfer page");
    return this.#entries.slice(page * historyLimit, (page + 1) * historyLimit).map(entry => ({ ...entry }));
  }

  // Check object identity, including after a reset followed by reuse of the same hash.
  #current(entry: CardTransfer): CardTransfer {
    if (!this.#entries.includes(entry)) throw new Error("The wallet session changed");
    return entry;
  }

  #finish(entry: CardTransfer, receipt: Receipt | null): CardTransfer {
    this.#current(entry);
    if (receipt && entry.state === "pending" && compareTransfer(receipt.tx, entry) !== "mismatch") {
      entry.code = receipt.code;
      entry.height = receipt.height;
      entry.state = receipt.code === 0 ? "confirmed" : "failed";
      this.persist?.(this.pending(), false);
    }
    return { ...entry };
  }

  // Public index results never create local history. Only a locally signed
  // MsgSend can establish the link to the original review.
  async inspect(hash: unknown): Promise<TransferLookup> {
    const txHash = transactionHash(hash);
    const entry = this.#entries.find(row => row.txHash === txHash);
    const receipt = await lookup(txHash).catch(() => null);
    const match = entry ? compareTransfer(receipt?.tx, entry) : "none";
    if (entry) this.#finish(entry, receipt);
    return { txHash, height: receipt?.height ?? null, code: receipt?.code ?? null, match };
  }

  async recheck(hash: unknown): Promise<CardTransfer> {
    const txHash = transactionHash(hash);
    const entry = this.#entries.find(row => row.txHash === txHash);
    if (!entry) throw new Error("Unknown transfer for this wallet session");
    if (entry.state !== "pending") return { ...entry };
    let check = this.#checks.get(entry);
    if (!check) {
      check = lookup(txHash).catch(() => null).then(receipt => this.#finish(entry, receipt))
        .finally(() => this.#checks.delete(entry));
      this.#checks.set(entry, check);
    }
    await check;
    return { ...this.#current(entry) };
  }

  async broadcast(txBytes: Uint8Array, expectedHash: string, review: TransferReview): Promise<CardTransfer> {
    const txHash = signedHash(txBytes, expectedHash);
    const existing = this.#entries.find(row => row.txHash === txHash);
    if (existing) return { ...existing };
    const entry: CardTransfer = {
      txHash, sender: review.sender, recipient: review.recipient, amount: review.amount, fee: review.fee,
      createdAt: Date.now(), state: "pending", height: null, code: null,
    };
    // The durable checkpoint must finish before the only call to POST.
    this.persist?.([{ ...entry }, ...this.pending()], true);
    this.#entries.unshift(entry);
    if (this.#entries.length > historyLimit) {
      // Prefer keeping unresolved hashes available for read-only checks.
      const oldestFinal = this.#entries.map(row => row.state !== "pending").lastIndexOf(true);
      if (oldestFinal !== -1) this.#entries.splice(oldestFinal, 1);
    }

    const code = await postOnce(txBytes, txHash);
    this.#current(entry);
    if (entry.state !== "pending" || code === null) return { ...entry };
    if (code !== 0) {
      entry.state = "rejected";
      entry.code = code;
      this.persist?.(this.pending(), false);
      return { ...entry };
    }
    const receipt = await waitForReceipt(txHash, () => this.#entries.includes(entry) && entry.state === "pending");
    return this.#finish(entry, receipt);
  }
}

/** Vault operations use the same receipt checks but never enter personal history. */
export async function broadcastAndConfirm(txBytes: Uint8Array, expectedHash: string): Promise<{ txHash: string; height: string; events: unknown[] }> {
  const txHash = signedHash(txBytes, expectedHash);
  const code = await postOnce(txBytes, txHash);
  if (code !== null && code !== 0) throw new Error(`Broadcast rejected transaction ${txHash} (code ${code})`);
  const result = await waitForReceipt(txHash, () => true);
  if (!result) throw new Error(`Transaction ${txHash} is unconfirmed. Check its status before trying again`);
  if (result.code !== 0) throw new Error(`Transaction ${txHash} failed on-chain (code ${result.code})`);
  return { txHash, height: result.height, events: result.events };
}
