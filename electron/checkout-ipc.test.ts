import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testKeyring } from "./fixtures/keyring.js";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { AuthInfo, SignDoc, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { checkoutMessage } from "./checkout.js";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import type { CheckoutReview } from "./wallet-types.js";

// The production build rejects terminal checkout. Only this simulated chain accepts it.
vi.mock("./config.js", async original => ({ ...await original<typeof import("./config.js")>(), CHECKOUT_AVAILABLE: true }));
vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
afterEach(() => { vi.useRealTimers(); });

it("binds Checkout V2 IPC to the reviewed sequence, live owner and deadline before accepting a DER card signature", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const now = Date.now();
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const profile = mkdtempSync(join(tmpdir(), "wallet-ipc-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const safeStorage = testKeyring();
  vi.doMock("electron", () => ({
    safeStorage,
    app: { getPath: () => profile, isPackaged: false, requestSingleInstanceLock: () => true, enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: handlers.set.bind(handlers) },
  }));

  const { secretKey, publicKey } = secp256k1.keygen();
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
  const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
  const buyer = bech32.encode("ipi", bech32.toWords(keccak_256(secp256k1.getPublicKey(secretKey, false).slice(1)).slice(-20)));
  const salt = "01".repeat(16);
  const card = { initialized: true, publicKey: hex(publicKey), security: { supported: true }, reader: "simulated", credentialSalt: salt };
  const signed: string[] = [];
  vi.doMock("node:child_process", () => ({
    spawn(_command: string, [, action]: string[]) {
      const stdin = new PassThrough();
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
      stdin.once("data", data => {
        const [profile, , digest, expectedSalt] = JSON.parse(data.toString());
        expect(profile).toBe("ipi");
        let reply: unknown = card;
        if (action === "sign-profile") {
          expect(expectedSalt).toBe(salt);
          signed.push(digest);
          const der = secp256k1.sign(Buffer.from(digest, "hex"), secretKey, { prehash: false, format: "der" });
          reply = { publicKey: card.publicKey, signatureDer: hex(der) };
        } else expect(action).toBe("status-profile");
        stdout.emit("data", Buffer.from(JSON.stringify(reply)));
        child.emit("close", 0);
      });
      return child;
    },
  }));
  await import("./main.js");

  // A separate disposable terminal signs the complete 1 aipi request.
  const key = secp256k1.keygen();
  const merchant = bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, 7)));
  const identity = { merchant_address: merchant, merchant_id: "shop", terminal_id: "pos", terminal_key_id: "terminal-key-" + sha(key.publicKey).slice(0, 16) };
  const item = { product_id: "unit", tag_uid: "AABB", quantity: 1, unit_price: "1", line_total: "1" };
  const body = {
    buyer, ...identity, chain_id: CHAIN.cosmosChainId, checkout_id: "sale", request_id: "order",
    created_at_ms: now, expires_at_ms: now + 300_000, denomination: "aipi", total_amount: "1",
    products: [{ ...item, expected_owner: merchant }], nonce: sha("nonce"), ipi_card_commitment: sha("card"),
    card_verification_config_id: "config", card_proof_identity: sha("proof"), card_read_counter: 1,
  };
  const canonical = { domain: "IPI_CHECKOUT_V2_TERMINAL_AUTHORIZATION", protocol_version: 2,
    signature_algorithm: "secp256k1-sha256-p1363-low-s-v1", ...body };
  const request_hash = sha(JSON.stringify(canonical));
  const signature = secp256k1.sign(Buffer.from(JSON.stringify({ ...canonical, request_hash })), key.secretKey, { prehash: true, format: "compact" });
  const raw = JSON.stringify({ ...body, request_hash, terminal_signature: hex(signature) });

  const event = (type: string, attrs: Record<string, string>) => ({
    type, attributes: Object.entries({ checkout_id: "sale", ...attrs }).map(([key, value]) => ({ key, value })),
  });
  const events = [
    event("ipi_checkout_settled", { buyer, merchant, amount: "1", denomination: "aipi", item_count: "1",
      terminal_key_id: identity.terminal_key_id, ipi_card_commitment: body.ipi_card_commitment, card_read_counter: "1" }),
    event("ipi_payment_transferred", { payer: buyer, recipient: merchant, amount: "1", denomination: "aipi" }),
    event("ipi_product_ownership_transferred", { product_id: "unit", previous_owner: merchant, new_owner: buyer }),
  ];
  let owner = merchant;
  let sequence = "4";
  let txHash = "";
  let bytes = Buffer.alloc(0);
  const txUrl = ENDPOINTS.rest + "/cosmos/tx/v1beta1/txs";
  const get = vi.mocked(fetchJson);
  get.mockImplementation(async (url, init) => {
    if (url.endsWith("/node_info")) return { default_node_info: { network: CHAIN.cosmosChainId } };
    if (url.endsWith("/syncing")) return { syncing: false };
    if (url.endsWith("/blocks/latest")) return { block: { header: { chain_id: CHAIN.cosmosChainId, height: "105" } } };
    if (url.includes(`/balances/${buyer}/`)) return { balance: { denom: "aipi", amount: "1000000000000000000" } };
    if (url.endsWith("/accounts/" + buyer)) return { account: { address: buyer, account_number: "17", sequence } };
    if (url.endsWith("/merchants/shop/terminals/pos")) return { terminal: { ...identity, active: true, terminal_public_key: hex(key.publicKey) } };
    if (url.includes("/replay/")) return { used: false };
    if (url.endsWith("/products/unit/owner")) return { product: { ...item, current_owner: owner, active: true, transferable: true } };
    if (url === txUrl && init?.method === "POST") {
      bytes = Buffer.from(JSON.parse(String(init.body)).tx_bytes, "base64");
      txHash = sha(bytes).toUpperCase();
      throw new Error("Lost POST response");
    }
    if (url === txUrl + "/" + txHash) return { tx_response: { txhash: txHash, code: 0, height: "65", events } };
    if (url.endsWith("/checkouts/sale")) return { checkout: {
      ...body, request_hash, merchant, protocol_version: 2, status: "SETTLED", settled_at_height: "65",
      settled_at_ms: String(now), product_ids: ["unit"], item_commitment: sha(JSON.stringify([item])), card_read_counter: "1",
    } };
    throw new Error("Unexpected request");
  });

  const review = () => invoke("checkout:review", raw) as Promise<CheckoutReview>;
  const execute = (r: CheckoutReview) => invoke("checkout:execute", r.reviewId, "00".repeat(32), salt);
  const stale = await review();
  sequence = "5";
  await expect(execute(stale)).rejects.toThrow(/sequence changed/);
  await expect(execute(stale)).rejects.toThrow(/Review/);
  const resold = await review();
  owner = buyer;
  await expect(execute(resold)).rejects.toThrow(/ownership/);
  owner = merchant;
  const expired = await review();
  vi.setSystemTime(expired.expiresAt);
  await expect(execute(expired)).rejects.toThrow(/Review|expired/);
  expect(signed).toEqual([]);
  expect(get.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);

  vi.setSystemTime(now + 100);
  const fresh = await review();
  expect(fresh).toMatchObject({ fee: CHAIN.feeBase, total: (BigInt(CHAIN.feeBase) + 1n).toString() });
  expect(await invoke("payments:set-recovery", buyer, true)).toBe("on");
  const outcome = await execute(fresh);
  expect(outcome).toMatchObject({ state: "pending", txHash, checkoutId: "sale" });
  const { bodyBytes, authInfoBytes, signatures } = TxRaw.decode(bytes);
  expect(TxBody.decode(bodyBytes).messages).toEqual([checkoutMessage(fresh.request)]);
  const { signerInfos, fee } = AuthInfo.decode(authInfoBytes);
  expect(signerInfos).toMatchObject([{ sequence: 5n, publicKey: { typeUrl: CHAIN.publicKeyTypeUrl } }]);
  expect(fee?.amount).toEqual([{ denom: "aipi", amount: CHAIN.feeBase }]);
  const digest = keccak_256(SignDoc.encode({ bodyBytes, authInfoBytes, accountNumber: 17n, chainId: CHAIN.cosmosChainId }).finish());
  expect(signed).toEqual([hex(digest)]);
  expect(signatures).toHaveLength(1);
  expect(secp256k1.verify(signatures[0], digest, publicKey, { prehash: false, lowS: true, format: "compact" })).toBe(true);
  await expect(review()).rejects.toThrow(/already submitted/);
  handlers.clear();
  vi.resetModules();
  await import("./main.js");
  vi.setSystemTime(body.expires_at_ms + 100);
  await expect(invoke("checkout:history", buyer)).rejects.toThrow(/changed/);
  expect(await invoke("security:lock")).toMatchObject({ unlocked: false });
  expect(await invoke("checkout:history", buyer)).toEqual([outcome]);
  await expect(execute(fresh)).rejects.toThrow(/Review/);
  await expect(invoke("checkout:history", merchant)).rejects.toThrow(/changed/);
  await expect(invoke("checkout:check", merchant, "sale")).rejects.toThrow(/changed/);
  const confirmed = await invoke("checkout:check", buyer, "sale");
  expect(confirmed).toMatchObject({ state: "settled", txHash, height: "65", code: 0 });
  expect(await invoke("checkout:history", buyer)).toEqual([confirmed]);
  expect(get.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
});
