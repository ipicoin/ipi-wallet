import { recordPayment } from "./payment-state.js";
import { history, progress } from "./recovery-plan.js";
import { createHash } from "node:crypto";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import type { CardTransfer, TransferLookup } from "./transfer-types.js";

export type { CardTransfer } from "./transfer-types.js";

type TransferReview = Pick<CardTransfer, "sender" | "recipient" | "amount" | "fee">;
type Receipt = { code: number; height: string; tx: unknown; events: unknown[] };
const transactionsUrl = `${ENDPOINTS.rest}/cosmos/tx/v1beta1/txs`;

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

function compareTransfer(tx: unknown, review: TransferReview): boolean | null {
  if (tx === undefined) return null;
  const singleCoin = (coins: unknown, amount: string) => Array.isArray(coins) && coins.length === 1 &&
    coins[0]?.denom === CHAIN.baseDenom && coins[0]?.amount === amount;
  if (!isRecord(tx) || !isRecord(tx.body) || !isRecord(tx.auth_info) || !isRecord(tx.auth_info.fee)) return false;
  const messages = tx.body.messages;
  if (!Array.isArray(messages) || messages.length !== 1) return false;
  const message = messages[0];
  return message?.["@type"] === "/cosmos.bank.v1beta1.MsgSend" && message.from_address === review.sender &&
    message.to_address === review.recipient && singleCoin(message.amount, review.amount) &&
    singleCoin(tx.auth_info.fee.amount, review.fee);
}

async function waitForReceipt(hash: string, plan: { timeout: number; interval: number }, active: () => boolean): Promise<Receipt | null> {
  const deadline = Date.now() + plan.timeout;
  while (active() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, plan.interval));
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
  #checks = new Map<CardTransfer, Promise<void>>();

  constructor(saved: CardTransfer[] = [], private readonly persist?: (pending: CardTransfer[], beforePost: boolean) => void) {
    this.#entries = saved.map(row => ({ ...row }));
  }

  #select(view: "pending" | "list", page = 0): CardTransfer[] {
    const { positions } = history(false, this.#entries.map(row => row.state), view, page);
    return positions.map(i => ({ ...this.#entries[i] }));
  }

  pending(): CardTransfer[] {
    return this.#select("pending");
  }

  hasPendingMatch(recipient: string, amount: string): boolean {
    return this.pending().some(row => row.recipient === recipient && row.amount === amount);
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
    return this.#select("list", page);
  }

  // Check object identity, including after a reset followed by reuse of the same hash.
  #current(entry: CardTransfer): CardTransfer {
    if (!this.#entries.includes(entry)) throw new Error("The wallet session changed");
    return entry;
  }

  #finish(entry: CardTransfer, receipt: Receipt | null) {
    this.#current(entry);
    const plan = progress("transfer", entry.state, "receipt", {
      code: receipt?.code, matches: compareTransfer(receipt?.tx, entry),
    });
    if (receipt && plan.steps.includes("include")) {
      recordPayment(entry, "include", { code: receipt.code, height: receipt.height });
      this.persist?.(this.pending(), false);
    }
    return plan.agreement;
  }

  // Public index results never create local history. Only a locally signed
  // MsgSend can establish the link to the original review.
  async inspect(hash: unknown): Promise<TransferLookup> {
    const txHash = transactionHash(hash);
    const entry = this.#entries.find(row => row.txHash === txHash);
    const receipt = await lookup(txHash).catch(() => null);
    const match = entry ? this.#finish(entry, receipt) : "none";
    return { txHash, height: receipt?.height ?? null, code: receipt?.code ?? null, match };
  }

  async recheck(hash: unknown): Promise<CardTransfer> {
    const txHash = transactionHash(hash);
    const entry = this.#entries.find(row => row.txHash === txHash);
    if (!entry) throw new Error("Unknown transfer for this wallet session");
    if (!progress("transfer", entry.state, "recheck").steps.includes("lookup")) return { ...entry };
    let check = this.#checks.get(entry);
    if (!check) {
      check = lookup(txHash).catch(() => null).then(receipt => {
        this.#finish(entry, receipt);
      }).finally(() => this.#checks.delete(entry));
      this.#checks.set(entry, check);
    }
    await check;
    return { ...this.#current(entry) };
  }

  async broadcast(txBytes: Uint8Array, expectedHash: string, review: TransferReview): Promise<CardTransfer> {
    const txHash = signedHash(txBytes, expectedHash);
    const existing = this.#entries.find(row => row.txHash === txHash);
    const submission = progress("transfer", existing?.state ?? "pending", "submit", { duplicate: !!existing });
    if (existing && submission.steps.includes("reuse")) return { ...existing };
    if (!submission.steps.includes("post")) throw new Error("Transfer submission unavailable");
    const entry: CardTransfer = {
      txHash, sender: review.sender, recipient: review.recipient, amount: review.amount, fee: review.fee,
      createdAt: Date.now(), state: "pending", height: null, code: null,
    };
    recordPayment(entry, "submit");
    const { evict } = history(false, [entry.state, ...this.#entries.map(row => row.state)], "insert");
    // The durable checkpoint must finish before the only call to POST.
    this.persist?.([{ ...entry }, ...this.pending()], true);
    this.#entries.unshift(entry);
    if (evict !== null) this.#entries.splice(evict, 1);

    const code = await postOnce(txBytes, txHash);
    this.#current(entry);
    const plan = progress("transfer", entry.state, "posted", { code });
    if (plan.steps.includes("reject")) {
      recordPayment(entry, "reject", code);
      this.persist?.(this.pending(), false);
    } else if (plan.steps.includes("poll")) {
      const receipt = await waitForReceipt(txHash, plan, () => this.#entries.includes(entry) && entry.state === "pending");
      this.#finish(entry, receipt);
    }
    return { ...entry };
  }
}

/** Vault operations use the same receipt checks but never enter personal history. */
export async function broadcastAndConfirm(txBytes: Uint8Array, expectedHash: string): Promise<{ txHash: string; height: string; events: unknown[] }> {
  const txHash = signedHash(txBytes, expectedHash);
  if (!progress("vault", "pending", "submit").steps.includes("post")) throw new Error("Vault submission unavailable");
  const code = await postOnce(txBytes, txHash);
  const plan = progress("vault", "pending", "posted", { code });
  if (plan.steps.includes("reject")) throw new Error(`Broadcast rejected transaction ${txHash} (code ${code})`);
  const result = await waitForReceipt(txHash, plan, () => true);
  const { steps } = progress("vault", "pending", "receipt", { code: result?.code });
  if (!result || steps.includes("unconfirmed")) throw new Error(`Transaction ${txHash} is unconfirmed. Check its status before trying again`);
  if (!steps.includes("confirmed")) throw new Error(`Transaction ${txHash} failed on-chain (code ${result.code})`);
  return { txHash, height: result.height, events: result.events };
}
