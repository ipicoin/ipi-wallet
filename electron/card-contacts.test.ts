import { randomBytes, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { CardContactStore, type ContactsAction } from "./card-contacts.js";

const owner = "test account";
const publicKey = "04" + randomBytes(64).toString("hex");
const salt = randomBytes(16).toString("hex");
const credential = randomBytes(32).toString("hex");
const ipiCredential = randomBytes(32).toString("hex");
const ipiSalt = randomBytes(16).toString("hex");
const item = (index: number) => ({
  name: "Synthetic " + index, asset: "ethereum", address: "0x" + index.toString(16).padStart(2, "0").repeat(20),
});

function fixture() {
  const locked = vi.fn();
  const verify = vi.fn(async (_key: string, _proof: unknown, _salt: unknown) => {});
  const metadata = { state: "factory", salt, tries: 10, contactless: false, revision: 0 };
  const rows = new Map<number, string>();
  let auth = "";
  const bridge = vi.fn(async (action: ContactsAction, ...args: string[]): Promise<unknown> => {
    const [key, expected, proof, revision, index, blob] = args;
    expect(key).toBe(publicKey);
    if (action === "contacts-info") return metadata;
    expect(expected).toBe(salt);
    if (action === "contacts-init") {
      expect(verify).toHaveBeenCalledWith(publicKey, ipiCredential, ipiSalt);
      auth = proof;
      metadata.state = "active";
      return metadata;
    }
    if (proof !== auth) throw new Error("Authentication failed");
    if (action === "contacts-list") return { revision: metadata.revision, rows: [...rows].map(([slot, blob]) => ({ slot, blob })) };
    if (Number(revision) !== metadata.revision) throw new Error("Revision changed");
    if (action === "contacts-put") rows.set(Number(index), blob);
    else rows.delete(Number(index));
    return { revision: ++metadata.revision, slots: [...rows.keys()].sort((a, b) => a - b) };
  });
  const create = () => new CardContactStore(bridge, candidate => {
    if (candidate !== owner) throw new Error("Wrong owner");
    return publicKey;
  }, verify, locked);
  const store = create();
  const init = () => store.initialize(owner, salt, credential, ipiCredential, ipiSalt);
  return { locked, verify, metadata, rows, bridge, store, init, create };
}
afterEach(() => vi.useRealTimers());

it("verifies IPI only during enrollment and passes neither contact plaintext nor either credential to the contacts bridge", async () => {
  const { store, init, bridge, verify, create } = fixture();
  const { session } = await init();
  const saved = await store.save(owner, session, item(1));
  store.lock();
  const reopened = create();
  await expect(reopened.unlock(owner, salt, randomBytes(32).toString("hex"))).rejects.toThrow("Authentication");
  const next = await reopened.unlock(owner, salt, credential);
  expect(next.rows).toEqual(saved.rows);
  expect(next.session).not.toBe(session);
  expect(verify).toHaveBeenCalledTimes(1);
  const transmitted = JSON.stringify(bridge.mock.calls);
  for (const secret of [credential, ipiCredential, item(1).name, item(1).address, next.rows[0].id]) {
    expect(transmitted).not.toContain(secret);
  }
  reopened.lock();
});

it("never initializes an unavailable, occupied, contactless or unverified applet", async () => {
  const { init, bridge, verify } = fixture();
  for (const info of [{ state: "missing" }, { state: "contactless", contactless: true },
    { state: "active", tries: 10, salt, revision: 0, contactless: false }, { state: "factory", tries: 10 }]) {
    bridge.mockResolvedValueOnce(info);
    await expect(init()).rejects.toThrow();
  }
  expect(verify).not.toHaveBeenCalled();
  verify.mockRejectedValueOnce(new Error("IPI verification failed"));
  await expect(init()).rejects.toThrow("verification failed");
  expect(bridge.mock.calls.every(([cmd]) => cmd === "contacts-info")).toBe(true);
});

it("rejects foreign sessions, stale IDs, duplicates and invalid addresses before any card write", async () => {
  const { init, store, bridge } = fixture();
  const { session } = await init();
  await store.save(owner, session, item(1));
  bridge.mockClear();
  await expect(store.save("other", session, item(2))).rejects.toThrow("locked");
  await expect(store.save(owner, "wrong", item(2))).rejects.toThrow("locked");
  await expect(store.save(owner, session, { ...item(2), id: randomUUID() })).rejects.toThrow("exists");
  await expect(store.remove(owner, session, randomUUID())).rejects.toThrow("exists");
  await expect(store.save(owner, session, { ...item(2), name: item(1).name.toLowerCase() })).rejects.toThrow("already");
  await expect(store.save(owner, session, { ...item(1), name: item(2).name })).rejects.toThrow("already");
  await expect(store.save(owner, session, { ...item(2), address: "invalid" })).rejects.toThrow("Ethereum");
  expect(bridge).not.toHaveBeenCalled();
  store.lock();
});

it("keeps all 200 valid contacts editable and reuses the lowest vacant slot", async () => {
  const { init, store, bridge } = fixture();
  let book = await init();
  for (let n = 1; n <= 200; n++) book = await store.save(owner, book.session, item(n));
  const contact = book.rows.find(row => row.name === item(200).name)!;
  bridge.mockClear();
  await expect(store.save(owner, book.session, item(201))).rejects.toThrow("200 contacts");
  expect(bridge).not.toHaveBeenCalled();
  await store.save(owner, book.session, { ...contact, name: "Renamed" });
  await store.remove(owner, book.session, contact.id);
  book = await store.save(owner, book.session, item(201));
  expect(book.rows).toHaveLength(200);
  expect(bridge.mock.calls.map(args => args[5])).toEqual(["199", "199", "199"]);
  store.lock();
});

it("recomputes vacancies on deletion and advances only on a confirmed save", async () => {
  const { init, store, bridge } = fixture();
  const { session } = await init();
  await store.save(owner, session, item(1));
  const { rows } = await store.save(owner, session, item(2));
  await store.remove(owner, session, rows[0].id);
  bridge.mockClear();
  await store.save(owner, session, item(3));
  await expect(store.save(owner, session, item(3))).rejects.toThrow("already");
  await store.save(owner, session, item(4));
  expect(bridge.mock.calls.map(args => args[5])).toEqual(["0", "2"]);
  store.lock();
});

it("does not publish a partial list on substitution, duplicate slots, or malformed records", async () => {
  const { init, store, rows, bridge } = fixture();
  const { session } = await init();
  await store.save(owner, session, item(1));
  store.lock();
  const blob = rows.get(0);
  for (const values of [[{ slot: 1, blob }], [{ slot: 0, blob }, { slot: 0, blob }], [{ slot: 0, blob }, { slot: 1, blob: "00" }]]) {
    bridge.mockResolvedValueOnce({ revision: 1, rows: values });
    await expect(store.unlock(owner, salt, credential)).rejects.toThrow();
  }
  expect((await store.unlock(owner, salt, credential)).rows).toHaveLength(1);
  store.lock();
});

it("locks on a stale or uncertain write and never resends it", async () => {
  const { init, store, bridge, locked, metadata } = fixture();
  const { session } = await init();
  metadata.revision++;
  await expect(store.save(owner, session, item(1))).rejects.toThrow("Revision changed");
  const next = await store.unlock(owner, salt, credential);
  bridge.mockResolvedValueOnce({ revision: 2, slots: [0, 3] });
  await expect(store.save(owner, next.session, item(1))).rejects.toThrow("Invalid");
  await expect(store.save(owner, next.session, item(1))).rejects.toThrow("locked");
  expect(locked).toHaveBeenCalledTimes(2);
  expect(bridge.mock.calls.filter(([cmd]) => cmd === "contacts-put")).toHaveLength(2);
});

it("cancels a delayed enrollment before INIT and prevents overlapping operations", async () => {
  const { init, store, verify, bridge } = fixture();
  const pause = Promise.withResolvers<void>();
  verify.mockImplementationOnce(() => pause.promise);
  const pending = init();
  await vi.waitFor(() => expect(verify).toHaveBeenCalled());
  await expect(init()).rejects.toThrow("in progress");
  store.lock();
  pause.resolve();
  await expect(pending).rejects.toThrow("locked");
  expect(bridge.mock.calls.map(args => args[0])).toEqual(["contacts-info"]);
});

it("ignores late unlock and write replies after the window locks", async () => {
  const { init, store } = fixture();
  const { session } = await init();
  const writing = store.save(owner, session, item(1));
  store.lock();
  await expect(writing).rejects.toThrow("locked");
  const reading = store.unlock(owner, salt, credential);
  store.lock();
  await expect(reading).rejects.toThrow("locked");
  const fresh = await store.unlock(owner, salt, credential);
  expect(fresh.rows).toHaveLength(1);
  store.lock();
});

it("expires three minutes after opening or the last confirmed write", async () => {
  vi.useFakeTimers();
  const { init, store, locked } = fixture();
  const { session } = await init();
  vi.advanceTimersByTime(170_000);
  await store.save(owner, session, item(1));
  vi.advanceTimersByTime(179_999);
  expect(locked).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(locked).toHaveBeenCalledTimes(1);
  await expect(store.save(owner, session, item(2))).rejects.toThrow("locked");
});
