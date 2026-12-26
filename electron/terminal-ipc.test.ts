import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { QrParts } from "../src/payment-qr";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { testKeyring } from "./fixtures/keyring.js";
import { PaymentRecovery } from "./payment-recovery.js";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import type { CheckoutReview } from "./wallet-types.js";

// The production build rejects terminal checkout. Only this simulated chain accepts it.
vi.mock("./config.js", async original => ({ ...await original<typeof import("./config.js")>(), CHECKOUT_AVAILABLE: true }));
vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
afterEach(() => { vi.useRealTimers(); });

// This fixture runs under ipi-ecosystem-integration's verify:wallet-signing.
// The private Go socket supplies the signed terminal request and public state.
// The buyer key remains in this test and no production bridges are used.
type Fixture = {
  account_number: string; sequence: string; balance: string; now: number;
  raw: string; ordering: string; rawFrames: string[]; orderingFrames: string[]; responses: Record<string, unknown>;
};

// Exercise the real QR detector on a synthetic, lossless scanner image.
function scan(frame: string): string {
  const { modules } = QRCode.create(frame, { errorCorrectionLevel: "M" });
  const scale = 4;
  const side = (modules.size + 8) * scale;
  const pixels = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < modules.size; y++) {
    for (let x = 0; x < modules.size; x++) {
      if (!modules.get(y, x)) continue;
      for (let row = 0; row < scale; row++) {
        const start = (((y + 4) * scale + row) * side + (x + 4) * scale) * 4;
        for (let i = start; i < start + scale * 4; i += 4) pixels.fill(0, i, i + 3);
      }
    }
  }
  const decoded = jsQR(pixels, side, side);
  expect(decoded?.data).toBe(frame);
  return decoded!.data;
}

async function assemble(frames: string[], raw: string): Promise<string> {
  const parts = new QrParts();
  const scanned = frames.map(scan).reverse();
  expect(scanned.length).toBeGreaterThan(1);
  const result = await parts.addBatch([...scanned, scanned[0]]);
  expect(result.text).toBe("IPIQR3:" + Buffer.from(raw).toString("base64url"));
  return result.text!;
}

async function terminalFixture(buyer: string): Promise<Fixture> {
  const socket = createConnection({ path: process.env.IPI_TEST_ACCOUNT_SOCKET! });
  socket.setTimeout(3000, () => socket.destroy(new Error("Timed out waiting for the test terminal")));
  try {
    socket.write(buyer + "\n");
    let reply = "";
    socket.setEncoding("utf8");
    for await (const chunk of socket) {
      reply += chunk;
      if (reply.length > 65536) throw new Error("Oversized test terminal fixture");
    }
    return JSON.parse(reply);
  } finally { socket.destroy(); }
}

it.runIf(process.env.IPI_TEST_PENDING_CHECKOUT)("signs the Go Checkout V2 request once and restores it after a lost POST reply", async () => {
  const output = process.env.IPI_TEST_SIGNED_MSG_SEND!;
  vi.useFakeTimers({ toFake: ["Date"] });
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const profile = mkdtempSync(join(tmpdir(), "wallet-checkout-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const safeStorage = testKeyring();
  vi.doMock("electron", () => ({
    safeStorage,
    app: { getPath: () => profile, isPackaged: false, requestSingleInstanceLock: () => true, enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: handlers.set.bind(handlers) },
  }));

  const { secretKey, publicKey } = secp256k1.keygen();
  const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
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

  const { account_number, sequence, balance, now, raw, ordering, rawFrames, orderingFrames, responses } = await terminalFixture(buyer);
  vi.setSystemTime(now);
  const txUrl = ENDPOINTS.rest + "/cosmos/tx/v1beta1/txs";
  const request = vi.mocked(fetchJson);
  request.mockImplementation(async (url, init) => {
    if (url.endsWith("/node_info")) return { default_node_info: { network: CHAIN.cosmosChainId } };
    if (url.endsWith("/syncing")) return { syncing: false };
    if (url.endsWith("/blocks/latest")) return { block: { header: { chain_id: CHAIN.cosmosChainId, height: "105" } } };
    if (url.includes(`/balances/${buyer}/`)) return { balance: { denom: "aipi", amount: balance } };
    if (url.endsWith("/accounts/" + buyer)) return { account: { address: buyer, account_number, sequence } };
    if (url === txUrl && init?.method === "POST") throw new Error("Lost POST response");
    const path = new URL(url).pathname;
    if (url === ENDPOINTS.rest + path && Object.hasOwn(responses, path)) return responses[path];
    throw new Error("Unexpected request");
  });

  const review = (input: string) => invoke("checkout:review", input) as Promise<CheckoutReview>;
  await expect(new QrParts().addBatch([rawFrames[0], orderingFrames[1]])).rejects.toThrow(/one request/);
  const pair = await review(await assemble(orderingFrames, ordering));
  expect(await invoke("payments:recovery", buyer)).toBe("off");
  expect(await invoke("payments:set-recovery", buyer, true)).toBe("on");
  expect(pair.request.products.map(p => p.product_id)).toEqual(["z-unit", "a-unit"]);
  expect(pair.request.total_amount).toBe("9007199254740994");
  expect(pair.request.card_read_counter).toBe("18446744073709551615");
  const price = "9007199254740993";
  await expect(review(raw.replaceAll(price, "99"))).rejects.toThrow(/request hash/);
  const sale = await review(raw);
  vi.setSystemTime(sale.request.expires_at_ms);
  await expect(review(raw)).rejects.toThrow(/expired/);
  expect(signed).toHaveLength(0);
  vi.setSystemTime(now);
  const fresh = await review(await assemble(rawFrames, raw));
  expect(fresh.request).toMatchObject({ buyer, total_amount: price, card_read_counter: "9007199254740995" });
  expect(fresh.total).toBe((BigInt(price) + BigInt(CHAIN.feeBase)).toString());
  const outcome = await invoke("checkout:execute", fresh.reviewId, "00".repeat(32), salt);
  await expect(review(raw)).rejects.toThrow(/already submitted/);
  const posts = request.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0][0]).toBe(txUrl);
  const txBytes = JSON.parse(String(posts[0][1]?.body)).tx_bytes;
  const txHash = createHash("sha256").update(Buffer.from(txBytes, "base64")).digest("hex").toUpperCase();
  expect(outcome).toMatchObject({ state: "pending", txHash, checkoutId: fresh.request.checkout_id });
  expect(signed).toHaveLength(1);

  // Restart the main process with only the temporary profile and test keyring.
  const submitted = request.mock.calls.length;
  handlers.clear();
  vi.resetModules();
  await import("./main.js");
  await expect(invoke("checkout:history", buyer)).rejects.toThrow(/changed/);
  expect(await invoke("security:lock")).toMatchObject({ unlocked: false });
  expect(await invoke("payments:recovery", buyer)).toBe("on");
  expect(await invoke("checkout:history", buyer)).toEqual([outcome]);
  await expect(invoke("checkout:execute", fresh.reviewId, "00".repeat(32), salt)).rejects.toThrow(/Review the checkout/);
  await expect(review(raw)).rejects.toThrow(/already submitted/);
  request.mockRejectedValueOnce(new Error("HTTP 404"));
  await expect(invoke("checkout:check", buyer, fresh.request.checkout_id)).rejects.toThrow(/HTTP 404/);
  expect(await invoke("checkout:history", buyer)).toEqual([outcome]);
  expect(request.mock.calls.slice(submitted)).toEqual([[`${txUrl}/${txHash}`]]);
  expect(signed).toHaveLength(1);

  // IPC exposes outcomes only. Export the full comparison evidence from disk
  // for the offline integration verifier, even after the signing window closes.
  vi.setSystemTime(fresh.request.expires_at_ms);
  const { checkouts: pending, transfers } = new PaymentRecovery(profile, buyer, safeStorage).open();
  const { terminal_signature: _, ...evidence } = fresh.request;
  expect(transfers).toEqual([]);
  expect(pending).toEqual([{ createdAt: now, request: evidence, result: outcome }]);
  writeFileSync(process.env.IPI_TEST_PENDING_CHECKOUT!, JSON.stringify(pending), { flag: "wx", mode: 0o600 });
  writeFileSync(output, JSON.stringify({ txHash, txBytes }), { flag: "wx", mode: 0o600 });
});
