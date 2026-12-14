// Run through test-payment-keyring.sh with a private X11 display, D-Bus and user profile.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, safeStorage } from "electron";
import { bech32 } from "@scure/base";
import { PaymentRecovery } from "../dist-electron/payment-recovery.js";
import { CardTransfers } from "../dist-electron/transactions.js";
import { CHAIN, ENDPOINTS } from "../dist-electron/config.js";

const calls = [];
let respond = () => { throw new Error("Unexpected request in the offline keyring test"); };
globalThis.fetch = async (target, init = {}) => {
  calls.push([init.method ?? "GET", String(target)]);
  return respond(init);
};

async function interruptOrRecover(phase, store, review) {
  const [action, boundary] = phase.split("-");
  assert.ok(boundary === "before" || boundary === "after");
  const fixture = `Synthetic signed transfer ${boundary}`;
  const hash = createHash("sha256").update(fixture).digest("hex").toUpperCase();
  const url = `${ENDPOINTS.rest}/cosmos/tx/v1beta1/txs`;
  const empty = { transfers: [], checkouts: [] };
  const saved = store.open();
  const persist = transfers => store.save({ transfers, checkouts: [] });

  if (action === "interrupt") {
    assert.deepEqual(saved, empty);
    store.enable(empty);
    const stop = () => {
      writeFileSync(`/tmp/${phase}.ok`, "", { flag: "wx" });
      process.kill(process.pid, "SIGKILL");
    };
    let persisted = false;
    const ledger = new CardTransfers([], (transfers, beforePost) => {
      assert.equal(beforePost, true);
      assert.equal(transfers[0].txHash, hash);
      assert.deepEqual(calls, []);
      persist(transfers);
      persisted = true;
      if (boundary === "before") stop();
    });
    const bytes = Buffer.from(fixture);
    respond = init => {
      assert.equal(persisted, true);
      assert.equal(boundary, "after");
      assert.deepEqual(calls, [["POST", url]]);
      assert.equal(JSON.parse(init.body).tx_bytes, bytes.toString("base64"));
      stop();
    };
    await ledger.broadcast(bytes, hash, review);
    assert.fail("Expected the process to stop before broadcast returned");
  }

  assert.equal(action, "recover");
  assert.equal(store.mode, "on");
  const [row] = saved.transfers;
  assert.ok(Number.isSafeInteger(row?.createdAt));
  assert.deepEqual(saved, { transfers: [{
    ...review, createdAt: row.createdAt, txHash: hash, state: "pending", code: null, height: null,
  }], checkouts: [] });
  const ledger = new CardTransfers(saved.transfers, persist);
  const coins = amount => [{ denom: CHAIN.baseDenom, amount }];
  assert.deepEqual(calls, []);
  respond = () => {
    if (calls.length === 1) return new Response(null, { status: 404 });
    // Inject a matching receipt to exercise cleanup independently of the crash boundary.
    return Response.json({
      tx_response: { txhash: hash, code: 0, height: "19" },
      tx: {
        body: { messages: [{
          "@type": "/cosmos.bank.v1beta1.MsgSend", from_address: review.sender,
          to_address: review.recipient, amount: coins(review.amount),
        }] },
        auth_info: { fee: { amount: coins(review.fee) } },
      },
    });
  };
  assert.deepEqual(await ledger.recheck(hash), row);
  assert.deepEqual(calls, [["GET", `${url}/${hash}`]]);
  assert.deepEqual(store.open(), saved);
  assert.deepEqual(await ledger.recheck(hash), { ...row, state: "confirmed", code: 0, height: "19" });
  assert.deepEqual(calls, [["GET", `${url}/${hash}`], ["GET", `${url}/${hash}`]]);
  assert.deepEqual(ledger.pending(), []);
  assert.deepEqual(store.open(), empty);
  assert.equal(store.mode, "on");
  store.disable();
}

async function probe() {
  const phase = process.env.TEST_PHASE;
  const profile = app.getPath("userData");
  assert.equal(profile, "/tmp/profile");
  assert.equal(process.env.HOME, "/home/test");
  const account = byte => bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, byte)));
  const sender = account(1);
  const recipient = account(2);
  const txHash = "A1".repeat(32);
  const review = { sender, recipient, amount: "9007199254740993", fee: "123" };
  const pending = {
    transfers: [{
      ...review, txHash,
      state: "pending", createdAt: Number(process.env.TEST_CREATED_AT), height: null, code: null,
    }],
    checkouts: [],
  };
  const empty = { transfers: [], checkouts: [] };
  const store = new PaymentRecovery(profile, sender, safeStorage);
  const folder = join(profile, "payment-recovery");
  const snapshot = () => {
    const files = readdirSync(folder);
    assert.equal(files.length, 1);
    return readFileSync(join(folder, files[0]), "utf8");
  };
  const backend = safeStorage.getSelectedStorageBackend();
  if (phase === "fallback" || phase === "offline") {
    if (phase === "fallback") {
      assert.equal(backend, "basic_text");
      // Enable Electron's insecure fallback only in this isolated test process.
      safeStorage.setUsePlainTextEncryption(true);
      assert.ok(safeStorage.isEncryptionAvailable());
      assert.equal(safeStorage.encryptString("test").subarray(0, 3).toString(), "v10");
    } else {
      assert.equal(backend, "gnome_libsecret");
      assert.equal(safeStorage.isEncryptionAvailable(), false);
    }
    const original = snapshot();
    assert.deepEqual(store.open(), empty);
    assert.equal(store.mode, "blocked");
    assert.throws(() => store.save(empty));
    const other = new PaymentRecovery(profile, recipient, safeStorage);
    assert.throws(() => other.enable(empty));
    assert.equal(other.mode, "off");
    assert.equal(snapshot(), original);
  } else {
    assert.equal(backend, "gnome_libsecret");
    assert.ok(safeStorage.isEncryptionAvailable());
    if (phase.startsWith("interrupt-") || phase.startsWith("recover-")) {
      await interruptOrRecover(phase, store, review);
    } else if (phase === "write") {
      assert.deepEqual(store.open(), empty);
      assert.equal(store.mode, "off");
      store.enable(pending);
      assert.equal(store.mode, "on");
      const data = snapshot();
      for (const field of [txHash, sender, recipient, pending.transfers[0].amount]) assert.ok(!data.includes(field));
      assert.equal(Buffer.from(JSON.parse(data).key, "base64").subarray(0, 3).toString(), "v11");
    } else {
      assert.equal(phase, "restart");
      const other = new PaymentRecovery(profile, recipient, safeStorage);
      assert.deepEqual(other.open(), empty);
      assert.equal(other.mode, "off");
      assert.deepEqual(store.open(), pending);
      assert.equal(store.mode, "on");
      store.disable();
      assert.deepEqual(readdirSync(folder), []);
    }
  }
  writeFileSync(`/tmp/${phase}.ok`, "", { flag: "wx" });
  console.log(`Electron ${process.versions.electron} payment recovery ${phase} passed (${backend}).`);
}

app.whenReady().then(async () => {
  await probe();
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
