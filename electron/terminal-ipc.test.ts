import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { dirname } from "node:path";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { afterEach, expect, it, vi } from "vitest";
import { Settlements } from "./settlement.js";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";
import type { CheckoutReview } from "./wallet-types.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
afterEach(() => { vi.useRealTimers(); });

// This fixture runs under ipi-ecosystem-integration's verify:wallet-signing.
// The private Go socket supplies the signed terminal request and public state.
// The buyer key remains in this test and no production bridges are used.
type Fixture = {
  account_number: string; sequence: string; balance: string; now: number;
  raw: string; ordering: string; responses: Record<string, unknown>;
};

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

it.runIf(process.env.IPI_TEST_PENDING_CHECKOUT)("signs the native Go terminal request once over Checkout V2 IPC", async () => {
  const output = process.env.IPI_TEST_SIGNED_MSG_SEND!;
  vi.useFakeTimers({ toFake: ["Date"] });
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  vi.doMock("electron", () => ({
    safeStorage: {},
    app: { getPath: () => dirname(output), isPackaged: false, requestSingleInstanceLock: () => true, enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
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
  const submitted = vi.spyOn(Settlements.prototype, "submit");
  await import("./main.js");

  const { account_number, sequence, balance, now, raw, ordering, responses } = await terminalFixture(buyer);
  vi.setSystemTime(now);
  const txUrl = ENDPOINTS.rest + "/cosmos/tx/v1beta1/txs";
  const request = vi.mocked(fetchJson);
  request.mockImplementation(async (url, init) => {
    if (url === ENDPOINTS.comet + "/status") return { result: { node_info: { network: CHAIN.cosmosChainId } } };
    if (url.includes(`/balances/${buyer}/`)) return { balance: { amount: balance } };
    if (url.endsWith("/accounts/" + buyer)) return { account: { account_number, sequence } };
    if (url === txUrl && init?.method === "POST") throw new Error("Lost POST response");
    const path = new URL(url).pathname;
    if (url === ENDPOINTS.rest + path && Object.hasOwn(responses, path)) return responses[path];
    throw new Error("Unexpected request");
  });

  const review = (input: string) => invoke("checkout:review", input) as Promise<CheckoutReview>;
  const pair = await review(ordering);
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
  const fresh = await review(raw);
  expect(fresh.request).toMatchObject({ buyer, total_amount: price, card_read_counter: "9007199254740995" });
  expect(fresh.total).toBe((BigInt(price) + BigInt(CHAIN.feeBase)).toString());
  const outcome = await invoke("checkout:execute", fresh.reviewId, "00".repeat(32), salt);
  const posts = request.mock.calls.filter(([, init]) => init?.method === "POST");
  expect(posts).toHaveLength(1);
  expect(posts[0][0]).toBe(txUrl);
  const txBytes = JSON.parse(String(posts[0][1]?.body)).tx_bytes;
  const txHash = createHash("sha256").update(Buffer.from(txBytes, "base64")).digest("hex").toUpperCase();
  expect(outcome).toMatchObject({ state: "pending", txHash, checkoutId: fresh.request.checkout_id });
  await expect(review(raw)).rejects.toThrow(/already submitted/);
  expect(signed).toHaveLength(1);

  const pending = submitted.mock.instances[0].pending();
  expect(pending).toHaveLength(1);
  expect(pending[0].request).not.toHaveProperty("terminal_signature");
  writeFileSync(process.env.IPI_TEST_PENDING_CHECKOUT!, JSON.stringify(pending), { flag: "wx", mode: 0o600 });
  writeFileSync(output, JSON.stringify({ txHash, txBytes }), { flag: "wx", mode: 0o600 });
});
