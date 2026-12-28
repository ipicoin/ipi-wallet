import { decide } from "@ipi/rom";
import { reviewDeadline, reviewValid } from "./reviews.js";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import type { SignDoc } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { boundedJson, MissingResource, nftRest, record } from "./nft-inventory.js";
import { address, SharedNetwork, type SharedProfile, uint } from "./shared-network.js";
import { planShared } from "./shared-plan.js";
import { SharedStore, type Submission } from "./shared-store.js";
import type { SharedAction, SharedReceipt, SharedReview, SharedStatus } from "./shared-types.js";
import { signedHash } from "./transactions.js";

const transactions = "/cosmos/tx/v1beta1/txs";
type Plan = Awaited<ReturnType<typeof planShared>>;
type Pending = { review: SharedReview; action: SharedAction; publicKey: string; credentialSalt: string | null;
  timeout: string; signDoc: SignDoc; snapshot: string };
type Signer = { publicKey: string; credentialSalt: string | null };
type Build = (plan: Plan, chain: string, key: string, timeout: bigint) => SignDoc;

function submission(action: "prepare" | "sign" | "observe" | "link", input: unknown, timeout = "") {
  const result = decide("vault-submissions", { timeout, acknowledge: false, state: "", issue: null }, action, input);
  if (result.issue) throw new Error(result.issue);
  return result;
}

function expired(tx: Submission, height: string) {
  return submission("observe", { stage: "missing", code: null, height, matched: true }, tx.timeout).acknowledge;
}

function result(raw: unknown, hash: string) {
  const response = record(record(raw).tx_response);
  if (typeof response.txhash !== "string" || response.txhash.toUpperCase() !== hash) throw new Error("Receipt hash mismatch");
  const code = typeof response.code === "number" ? String(response.code) : response.code;
  return { code: uint(code, 32, true), response };
}

// A lost HTTP response can mean a successful transaction. Never retry a signed broadcast.
async function postOnce(profile: SharedProfile, bytes: Uint8Array, hash: string) {
  try {
    const res = await fetch(profile.digital.rest + transactions, {
      method: "POST", redirect: "error", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(10_000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx_bytes: Buffer.from(bytes).toString("base64"), mode: "BROADCAST_MODE_SYNC" }),
    });
    const { code, response } = result(await boundedJson(res, 256 * 1024), hash);
    return response.height === "0" ? code : null;
  } catch { return null; }
}

export class SharedWallet {
  readonly store: SharedStore;
  private pending?: Pending;
  private busy = false;
  private readCheck?: { card: string; vault: string; time: number };

  constructor(readonly profile: SharedProfile, folder: string, readonly build: Build,
    readonly createdAddress: (events: unknown[]) => string) {
    this.store = new SharedStore(folder, profile);
  }

  lock() {
    this.pending = undefined;
    this.readCheck = undefined;
  }

  // Reuse the status check for its immediate UI fan-out (inventory, history and import scans).
  // Every page still checks the exact vault and membership. Reviews and signing always repin.
  async readNetwork(card: string, vault: string, current: () => void) {
    const net = new SharedNetwork(this.profile, () => {
      current();
      this.linked(card, address(vault, 32));
    });
    net.current();
    const check = this.readCheck;
    if (!check || check.card !== card || check.vault !== vault || performance.now() - check.time > 8000) await net.verify();
    return net;
  }

  private async reconcile(card: string, tx: Submission) {
    const { get } = nftRest(this.profile.digital);
    let response: Record<string, unknown>, code: string;
    try {
      ({ response, code } = result(await get(transactions + "/" + tx.hash, 2 * 1024 * 1024), tx.hash));
      uint(response.height);
    } catch (error) {
      return error instanceof MissingResource ? "missing" : "unavailable";
    }
    const receipt = submission("observe", {
      stage: "indexed", code, height: response.height, matched: this.store.read(card).pending?.hash === tx.hash,
    }, tx.timeout);
    if (receipt.state === "failed") {
      this.store.write(card, { vault: tx.vault }, tx.hash);
      throw new Error("Transaction " + tx.hash + " failed with code " + code + ". Network fees may apply.");
    }
    const vault = tx.vault ?? address(this.createdAddress(Array.isArray(response.events) ? response.events : []), 32);
    if (!tx.vault) {
      const net = new SharedNetwork(this.profile, () => {});
      await net.verifyVault(vault);
    }
    this.store.write(card, { vault }, tx.hash);
    if (tx.invitee) {
      // A hint on this computer only. Never replace another wallet or a pending submission.
      try {
        const previous = this.store.read(tx.invitee);
        if (!previous.vault && !previous.pending) this.store.link(tx.invitee, vault);
      } catch { /* The invitee can still attach by address. */ }
    }
    return { txHash: tx.hash, vault, height: uint(response.height) };
  }

  async acknowledge(card: string, hash: string, current: () => void) {
    const tx = this.store.read(card).pending;
    if (!tx || tx.hash !== hash || this.busy) throw new Error("Refresh the transaction first");
    const height = await new SharedNetwork(this.profile, current).verify();
    if (!expired(tx, height)) throw new Error("The transaction can still be included");
    const result = await this.reconcile(card, tx);
    current();
    if (result === "unavailable") throw new Error("Receipt service unavailable. Refresh to try again.");
    if (result === "missing") this.store.acknowledge(card, tx);
  }

  async status(card: string, requested: string | undefined, current: () => void): Promise<SharedStatus> {
    this.readCheck = undefined;
    const net = new SharedNetwork(this.profile, current);
    const height = await net.verify();
    const tx = this.store.read(card).pending;
    let notice: string | undefined;
    let canAcknowledge = false;
    if (tx && !this.busy) {
      const receipt = await this.reconcile(card, tx);
      if (receipt === "missing") {
        canAcknowledge = expired(tx, height);
        if (canAcknowledge) notice = "Transaction expired without an indexed receipt. It may have succeeded earlier.";
      } else if (receipt === "unavailable") {
        notice = "Receipt service unavailable. Your submission is saved.";
      } else notice = "Confirmed transaction " + tx.hash + " at block " + receipt.height;
    }
    current();
    const saved = this.store.read(card);
    const vault = requested === undefined ? saved.vault ?? this.profile.vault : address(requested, 32);
    if (saved.pending && requested && requested !== saved.vault) throw new Error("A transaction is still pending");
    const s = await net.status(card, vault, height);
    current();
    const { state } = submission("link", {
      role: s.role, requested: !!requested, pending: !!saved.pending, busy: this.busy,
      unchanged: this.store.read(card).vault === saved.vault,
    });
    if (state === "pending") return { ...s, pendingHash: saved.pending!.hash, notice, canAcknowledge };
    const linked = state === "unlink" ? null : vault;
    if (linked !== saved.vault) {
      this.store.link(card, linked);
      this.lock();
    }
    if (vault && !linked) {
      return { ...s, vault: null, members: [], invitations: [], balance: "0", notice: notice ?? "This card has no access to the previous wallet." };
    }
    if (linked && state === "member") this.readCheck = { card, vault: linked, time: performance.now() };
    return { ...s, notice };
  }

  linked(card: string, raw: string | null) {
    const target = raw === null ? null : address(raw, 32);
    const saved = this.store.read(card);
    if (target !== saved.vault) throw new Error("Refresh the linked wallet before continuing");
    return saved;
  }

  private async prepare(card: string, vault: string | null, action: SharedAction, current: () => void) {
    if (this.linked(card, vault).pending) throw new Error("Reconcile the previous transaction first");
    const net = new SharedNetwork(this.profile, current);
    const height = await net.verify();
    const state = await net.status(card, vault, height);
    const plan = await planShared(net, state, action);
    if (this.linked(card, vault).pending) throw new Error("A new transaction is pending");
    return { plan, height, chain: state.chainId };
  }

  async review(card: string, vault: string | null, action: SharedAction, signer: Signer, current: () => void) {
    if (this.busy) throw new Error("Another transaction is in progress");
    this.lock();
    const { plan, height, chain } = await this.prepare(card, vault, action, current);
    const timeout = BigInt(submission("prepare", height).timeout);
    const signDoc = this.build(plan, chain, signer.publicKey, timeout);
    const review: SharedReview = {
      reviewId: randomUUID(), expiresAt: new Date(reviewDeadline("shared")).toISOString(),
      chainId: chain, card, vault, action: action.kind, fee: plan.fee,
      details: [...plan.details, { label: "Transaction valid through block", value: String(timeout) }], warnings: plan.warnings,
    };
    this.pending = { review, action, ...signer, signDoc, timeout: String(timeout), snapshot: JSON.stringify(plan.details) };
    return review;
  }

  async execute(id: string, current: (card: string) => void,
    sign: (request: Pending) => Promise<{ txBytes: Uint8Array; expectedHash: string }>): Promise<SharedReceipt> {
    const pending = this.pending;
    if (this.busy || !pending || pending.review.reviewId !== id) throw new Error("Review this transaction again");
    const { card, vault, expiresAt, chainId } = pending.review;
    const check = () => {
      current(card);
      if (!reviewValid(Date.parse(expiresAt), pending === this.pending)) throw new Error("Authorization expired. Review again.");
    };
    this.busy = true;
    try {
      check();
      const { plan, height } = await this.prepare(card, vault, pending.action, check);
      const refreshed = this.build(plan, chainId, pending.publicKey, BigInt(pending.timeout));
      submission("sign", {
        height, snapshot: pending.snapshot === JSON.stringify(plan.details),
        account: refreshed.accountNumber === pending.signDoc.accountNumber, chain: refreshed.chainId === pending.signDoc.chainId,
        auth: Buffer.from(refreshed.authInfoBytes).equals(pending.signDoc.authInfoBytes),
        body: Buffer.from(refreshed.bodyBytes).equals(pending.signDoc.bodyBytes),
      }, pending.timeout);
      check();
      const { txBytes, expectedHash } = await sign(pending);
      check();
      const hash = signedHash(txBytes, expectedHash);
      const tx = { hash, vault, timeout: pending.timeout, invitee: plan.invitee };
      this.store.write(card, { vault, pending: tx });
      const code = await postOnce(this.profile, txBytes, hash);
      if (submission("observe", { stage: "posted", code, height: null, matched: true }, tx.timeout).state === "rejected") {
        this.store.write(card, { vault }, tx.hash);
        throw new Error("Transaction " + hash + " was rejected with code " + code);
      }
      for (let attempt = 0; attempt < 12; attempt++) {
        const receipt = await this.reconcile(card, tx);
        current(card);
        if (typeof receipt !== "string") return receipt;
        await sleep(1200);
      }
      throw new Error("Transaction " + hash + " is unconfirmed. Refresh to check it. Do not send it again.");
    } finally {
      this.lock();
      this.busy = false;
    }
  }
}
