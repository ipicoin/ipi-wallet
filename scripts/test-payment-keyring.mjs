// Run through test-payment-keyring.sh with a private X11 display, D-Bus and user profile.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { app, safeStorage } from "electron";
import { bech32 } from "@scure/base";
import { PaymentRecovery } from "../dist-electron/payment-recovery.js";

function probe() {
  const phase = process.env.TEST_PHASE;
  const profile = app.getPath("userData");
  assert.equal(profile, "/tmp/profile");
  assert.equal(process.env.HOME, "/home/test");
  const account = byte => bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, byte)));
  const sender = account(1);
  const recipient = account(2);
  const txHash = "A1".repeat(32);
  const pending = {
    transfers: [{
      sender, recipient, amount: "9007199254740993", fee: "123", txHash,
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
    if (phase === "write") {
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

app.whenReady().then(() => {
  probe();
  app.exit(0);
}).catch(error => {
  console.error(error);
  app.exit(1);
});
