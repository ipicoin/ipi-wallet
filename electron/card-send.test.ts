import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { testKeyring } from "./fixtures/keyring.js";
import { createConnection } from "node:net";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { SignMode } from "cosmjs-types/cosmos/tx/signing/v1beta1/signing";
import { AuthInfo, SignDoc, TxBody, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { expect, it, onTestFinished, vi } from "vitest";
import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));

// The optional offline Go harness funds this disposable public address in its
// own application. Only the test can use this local socket, never Wallet IPC.
async function testAccount(sender: string) {
  const path = process.env.IPI_TEST_ACCOUNT_SOCKET;
  if (!path) return { account_number: "17", sequence: "3", balance: "1000000000000000000" };
  const socket = createConnection({ path });
  socket.setTimeout(3000, () => socket.destroy(new Error("Timed out waiting for the local test account")));
  try {
    socket.write(sender + "\n");
    let reply = "";
    for await (const chunk of socket) {
      reply += chunk;
      if (reply.length > 1024) throw new Error("Oversized test account");
    }
    const { account_number, sequence, balance } = JSON.parse(reply);
    for (const value of [account_number, sequence, balance]) expect(value).toMatch(/^(0|[1-9]\d*)$/);
    return { account_number, sequence, balance };
  } finally { socket.destroy(); }
}

it("recovers a signed 1 aipi card payment over IPC after a lost POST response", async () => {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const writeText = vi.fn();
  const profile = mkdtempSync(join(tmpdir(), "wallet-ipc-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  const safeStorage = testKeyring();
  vi.doMock("electron", () => ({
    safeStorage,
    clipboard: { writeText },
    app: { getPath: () => profile, isPackaged: false, requestSingleInstanceLock: () => true, enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: handlers.set.bind(handlers) },
  }));

  const { secretKey, publicKey } = secp256k1.keygen();
  const sender = bech32.encode("ipi", bech32.toWords(keccak_256(secp256k1.getPublicKey(secretKey, false).slice(1)).slice(-20)));
  const recipient = bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, 7)));
  const card = {
    initialized: true, publicKey: Buffer.from(publicKey).toString("hex"), security: { supported: true },
    reader: "simulated", credentialSalt: "00".repeat(16),
  };
  const actions: string[] = [];
  function sign(digest: string) {
    const der = secp256k1.sign(Buffer.from(digest, "hex"), secretKey, { prehash: false, format: "der" });
    return { publicKey: card.publicKey, signatureDer: Buffer.from(der).toString("hex") };
  }
  vi.doMock("node:child_process", () => ({
    spawn(_command: string, [, action]: string[]) {
      const stdin = new PassThrough();
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
      stdin.once("data", data => {
        const [profile, , digest] = JSON.parse(data.toString());
        expect(profile).toBe("ipi");
        actions.push(action);
        const reply = action === "status-profile" ? card : action === "verify-profile" ? { verified: true, reader: card.reader } :
          action === "sign-profile" ? sign(digest) : null;
        stdout.emit("data", Buffer.from(JSON.stringify(reply)));
        child.emit("close", 0);
      });
      return child;
    },
  }));
  await import("./main.js");

  const { account_number, sequence, balance } = await testAccount(sender);
  const request = vi.mocked(fetchJson);
  const txUrl = `${ENDPOINTS.rest}/cosmos/tx/v1beta1/txs`;
  let indexed = false;
  request.mockImplementation(async url => {
    if (url.startsWith(txUrl + "/")) {
      if (!indexed) throw new Error("HTTP 404");
      return { tx_response: { txhash: url.split("/").at(-1), code: 0, height: "29" } };
    }
    if (url.endsWith("/node_info")) return { default_node_info: { network: CHAIN.cosmosChainId } };
    if (url.endsWith("/syncing")) return { syncing: false };
    if (url.endsWith("/blocks/latest")) return { block: { header: { chain_id: CHAIN.cosmosChainId, height: "105" } } };
    if (url.includes(`/balances/${sender}/`)) return { balance: { denom: "aipi", amount: balance } };
    if (url.endsWith(`/accounts/${sender}`)) return { account: { address: sender, account_number, sequence } };
    throw new Error("Lost response");
  });
  const review = await invoke("send:review", recipient, "0.000000000000000001") as { reviewId: string };
  expect(review).toMatchObject({ chainId: "ipi-r1-finance-37905100-1", hasPendingMatch: false });
  expect(await invoke("payments:recovery", sender)).toBe("off");
  expect(await invoke("payments:set-recovery", sender, true)).toBe("on");
  await invoke("security:unlock", "00".repeat(32), card.credentialSalt);
  const pending = await invoke("send:execute", review.reviewId);
  const [url, post] = request.mock.calls.at(-1)!;
  expect(url).toBe(txUrl);
  expect(post?.method).toBe("POST");
  const bytes = Buffer.from(JSON.parse(String(post?.body)).tx_bytes, "base64");
  const txHash = createHash("sha256").update(bytes).digest("hex").toUpperCase();
  const { bodyBytes, authInfoBytes, signatures } = TxRaw.decode(bytes);
  const { messages } = TxBody.decode(bodyBytes);
  expect(messages).toHaveLength(1);
  expect(messages[0].typeUrl).toBe("/cosmos.bank.v1beta1.MsgSend");
  expect(MsgSend.decode(messages[0].value)).toEqual({ fromAddress: sender, toAddress: recipient, amount: [{ denom: "aipi", amount: "1" }] });
  const { signerInfos, fee } = AuthInfo.decode(authInfoBytes);
  expect(signerInfos).toMatchObject([{
    publicKey: { typeUrl: "/cosmos.evm.crypto.v1.ethsecp256k1.PubKey", value: Uint8Array.of(10, 33, ...publicKey) },
    modeInfo: { single: { mode: SignMode.SIGN_MODE_DIRECT } }, sequence: BigInt(sequence),
  }]);
  expect(fee?.amount).toEqual([{ denom: "aipi", amount: CHAIN.feeBase }]);
  const doc = SignDoc.encode({ bodyBytes, authInfoBytes, accountNumber: BigInt(account_number), chainId: CHAIN.cosmosChainId }).finish();
  expect(signatures).toHaveLength(1);
  expect(secp256k1.verify(signatures[0], keccak_256(doc), publicKey, { prehash: false, lowS: true, format: "compact" })).toBe(true);

  expect(pending).toMatchObject({ state: "pending", txHash, sender, recipient, amount: "1", fee: CHAIN.feeBase });
  expect(await invoke("send:history", sender)).toEqual([pending]);
  await invoke("security:lock");
  expect(await invoke("send:history", sender)).toEqual([pending]);
  await invoke("clipboard:write-tx-hash", sender, txHash);
  expect(writeText).toHaveBeenCalledWith(txHash);
  await expect(invoke("clipboard:write-tx-hash", sender, "invalid")).rejects.toThrow(/Unknown transfer/);
  // Recreate every main process singleton with only the profile and test keyring.
  handlers.clear();
  vi.resetModules();
  await import("./main.js");
  await expect(invoke("send:history", sender)).rejects.toThrow(/changed/);
  const original = card.publicKey;
  card.publicKey = Buffer.from(secp256k1.keygen().publicKey).toString("hex");
  await invoke("security:lock");
  await expect(invoke("send:history", sender)).rejects.toThrow(/changed/);
  await expect(invoke("payments:set-recovery", sender, false)).rejects.toThrow(/changed/);
  await expect(invoke("send:recheck", sender, txHash)).rejects.toThrow(/changed/);
  card.publicKey = original;
  expect(await invoke("security:lock")).toMatchObject({ unlocked: false });
  expect(await invoke("payments:recovery", sender)).toBe("on");
  const recovered = await invoke("send:history", sender);
  expect(recovered).toEqual([pending]);
  await expect(invoke("send:execute", review.reviewId)).rejects.toThrow();
  const duplicate = await invoke("send:review", recipient, "00.000000000000000001");
  expect(duplicate).toMatchObject({ hasPendingMatch: true });
  const distinct = await invoke("send:review", recipient, "0.000000000000000002");
  expect(distinct).toMatchObject({ hasPendingMatch: false });
  expect(await invoke("send:inspect", sender, txHash)).toEqual({ txHash, height: null, code: null, match: "hash" });
  expect(await invoke("send:history", sender)).toEqual([pending]);
  const submitted = request.mock.calls.length;
  indexed = true;
  const confirmed = await invoke("send:recheck", sender, txHash);
  expect(confirmed).toMatchObject({ state: "confirmed", txHash, height: "29", code: 0 });
  expect(await invoke("send:history", sender)).toEqual([confirmed]);
  card.publicKey = Buffer.from(secp256k1.keygen().publicKey).toString("hex");
  await invoke("security:lock");
  await expect(invoke("send:history", sender)).rejects.toThrow(/changed/);
  await expect(invoke("clipboard:write-tx-hash", sender, txHash)).rejects.toThrow(/changed/);
  card.publicKey = original;
  await invoke("security:lock");
  expect(await invoke("send:history", sender)).toEqual([]);
  expect(await invoke("payments:set-recovery", sender, false)).toBe("off");
  expect(writeText).toHaveBeenCalledTimes(1);
  await expect(invoke("send:recheck", sender, txHash)).rejects.toThrow(/Unknown transfer/);
  expect(request.mock.calls.slice(submitted)).toEqual([
    [ENDPOINTS.rest + "/cosmos/base/tendermint/v1beta1/node_info"],
    [ENDPOINTS.rest + "/cosmos/base/tendermint/v1beta1/syncing"],
    [`${txUrl}/${txHash}`],
  ]);
  expect(request.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  expect(actions.filter(action => action !== "status-profile")).toEqual(["verify-profile", "sign-profile"]);

  // An independent verifier can request the public output of this disposable software signer.
  const output = process.env.IPI_TEST_SIGNED_MSG_SEND;
  if (output) {
    writeFileSync(output, JSON.stringify({ txHash, txBytes: bytes.toString("base64") }), { flag: "wx", mode: 0o600 });
  }
  // Pass the actual row restored from encrypted storage to the offline receipt checks.
  const history = process.env.IPI_TEST_PENDING_TRANSFER;
  if (history) writeFileSync(history, JSON.stringify(recovered), { flag: "wx", mode: 0o600 });
});
