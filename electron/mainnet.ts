import { randomUUID } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { isNative, nativeAddress, prepareNative, samePaymentTarget } from "./native-assets.js";
import { nativeCoin, nativeTarget } from "./native-coins.js";
import { prepareBitcoin } from "./mainnet-bitcoin.js";
import { transferCurrency } from "./evm-assets.js";
import { prepareEthereum } from "./mainnet-ethereum.js";
import type { MainnetIdentity, MainnetResult, MainnetReview } from "./mainnet-types.js";
import { displayAmountToUint128, validateReviewId } from "./security.js";

export type { MainnetIdentity, MainnetResult, MainnetReview } from "./mainnet-types.js";

export type MainnetPlan = {
  recipient: string;
  fee: bigint;
  details: string[];
  spendKey: string;
  expiresAtMs?: number;
  digest: Uint8Array;
  revalidate(): Promise<void>;
  finalize(signature: Uint8Array): { txHash: string; submit(): Promise<unknown> };
};

const TTL_MS = 90_000;
type Pending = { identity: MainnetIdentity; plan: MainnetPlan; review: MainnetReview };

export class MainnetTransfers {
  #generation = 0;
  #session = 0;
  #pending?: Pending;
  #executing = false;
  #attempted = new Set<string>();

  invalidateReview(): void {
    this.#generation++;
    this.#pending = undefined;
  }

  reset(): void {
    this.invalidateReview();
    this.#session++;
    this.#attempted.clear();
  }

  #assertCurrent(generation: number, review?: MainnetReview): void {
    if (generation !== this.#generation) throw new Error("Mainnet session changed");
    if (review && Date.now() >= Date.parse(review.expiresAt)) throw new Error("Mainnet review expired");
  }

  async review(account: MainnetIdentity, recipient: unknown, rawAmount: unknown): Promise<MainnetReview> {
    if (this.#executing) throw new Error("A Mainnet transfer is in progress");
    const generation = ++this.#generation;
    this.#pending = undefined;
    const identity = structuredClone(account);
    const { chain, address, credentialSalt, publicKey } = identity;
    if ((chain !== "ethereum" && chain !== "bitcoin") || typeof credentialSalt !== "string"
        || !/^[0-9a-f]{32}$/i.test(credentialSalt) || typeof publicKey !== "string"
        || !/^0[23][0-9a-f]{64}$/i.test(publicKey) || typeof address !== "string") {
      throw new Error("Invalid Mainnet card profile");
    }
    const key = secp256k1.Point.fromBytes(Buffer.from(publicKey, "hex")).toBytes(true);
    const { target } = identity;
    const coin = isNative(target) ? nativeTarget(target) : undefined;
    if (chain === "bitcoin" && !coin && target !== undefined) throw new Error("Invalid Bitcoin network");
    const asset = chain === "ethereum" && !isNative(target) ? transferCurrency(target) : undefined;
    const sender = coin ? nativeAddress(coin.native, chain, key) : address;
    const decimals = coin ? nativeCoin(coin.native).decimals : asset?.decimals ?? 8;
    const amount = BigInt(displayAmountToUint128(rawAmount, decimals));
    const plan: MainnetPlan = coin ? await prepareNative(coin, sender, key, recipient, amount)
      : asset ? await prepareEthereum(sender, key, recipient, amount, asset)
      : await prepareBitcoin(sender, key, recipient, amount);
    this.#assertCurrent(generation);
    if (this.#attempted.has(plan.spendKey)) {
      throw new Error("This payment, nonce or input was already submitted. Check the previous transaction before continuing.");
    }
    const now = Date.now();
    const deadline = Math.min(now + TTL_MS, plan.expiresAtMs ?? Infinity);
    if (!Number.isSafeInteger(deadline) || deadline <= now) throw new Error("Mainnet review expired");
    const review: MainnetReview = {
      reviewId: randomUUID(),
      expiresAt: new Date(deadline).toISOString(),
      ...(asset ? { asset } : {}),
      ...(coin ? { coin } : {}),
      chain, sender, recipient: plan.recipient, amount: amount.toString(),
      fee: plan.fee.toString(), total: ((asset?.contract ? 0n : amount) + plan.fee).toString(), details: plan.details,
    };
    this.#pending = { review, identity, plan };
    return structuredClone(review);
  }

  async execute(
    reviewId: unknown,
    account: MainnetIdentity,
    sign: (digest: Uint8Array) => Promise<Uint8Array>,
  ): Promise<MainnetResult> {
    const id = validateReviewId(reviewId, "Mainnet");
    const pending = this.#pending;
    if (pending?.review.reviewId !== id) throw new Error("Mainnet review unavailable or already used");
    // Consume synchronously so concurrent IPC calls cannot sign or submit twice.
    this.#pending = undefined;
    const { review, identity, plan } = pending;
    const generation = this.#generation;
    const session = this.#session;
    this.#assertCurrent(generation, review);
    if (identity.chain !== account.chain || !samePaymentTarget(identity.target, account.target) || identity.address !== account.address
        || identity.publicKey !== account.publicKey || identity.credentialSalt !== account.credentialSalt) {
      throw new Error("Mainnet card changed after review");
    }
    this.#executing = true;
    try {
      await plan.revalidate();
      this.#assertCurrent(generation, review);
      const signature = await sign(Uint8Array.from(plan.digest));
      this.#assertCurrent(generation, review);
      if (!(signature instanceof Uint8Array) || signature.length !== 64
          || !secp256k1.verify(signature, plan.digest, Buffer.from(identity.publicKey, "hex"),
            { prehash: false, lowS: true, format: "compact" })) {
        throw new Error("Invalid Mainnet card signature");
      }
      const signed = plan.finalize(signature);
      this.#assertCurrent(generation, review);
      this.#attempted.add(plan.spendKey);
      // A transport failure, RPC error or mismatched response can follow a successful submission.
      // Keep the locally calculated ID, never retry and never retain the signed payload.
      const reply = await signed.submit().catch(() => undefined);
      if (session !== this.#session) throw new Error("Mainnet session changed");
      const matched = typeof reply === "string" && reply.toLowerCase() === signed.txHash;
      return { ...review, txHash: signed.txHash, state: matched ? "submitted" : "unknown" };
    } finally {
      this.#executing = false;
    }
  }
}
