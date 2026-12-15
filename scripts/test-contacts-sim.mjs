// Real Wallet codecs and APDUs against a fresh jCardSim instance. No PC/SC.
import { spawn } from "node:child_process";
import { createECDH, createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { isDeepStrictEqual } from "node:util";
import { bech32 } from "@scure/base";
import { computeAddress, getAddress, getBytes } from "ethers";
import { CardContactStore } from "../dist-electron/card-contacts.js";

function check(ok) {
  if (!ok) throw new Error("Simulator assertion failed");
}

async function rejects(promise, pattern) {
  try {
    await promise;
  } catch (error) {
    check(error instanceof Error && pattern.test(error.message));
    return;
  }
  throw new Error("Unexpected simulator success");
}

function contact(index) {
  const name = index === 0 ? "Ł".repeat(62) + "📘" : "Test " + index;
  const bytes = createHash("sha256").update("Synthetic recipient " + index).digest();
  const account = bytes.subarray(0, 20);
  switch (index % 3) {
    case 0:
      return { name, asset: "ipi", address: bech32.encode("ipi", bech32.toWords(index % 2 ? account : bytes)) };
    case 1:
      return { name, asset: "ethereum", address: getAddress("0x" + account.toString("hex")) };
    default:
      return { name, asset: "bitcoin", address: bech32.encode("bc", [0, ...bech32.toWords(account)]) };
  }
}

function verify(book, expected) {
  const actual = new Map(book.rows.map(row => [row.id, row]));
  check(actual.size === book.rows.length && isDeepStrictEqual(actual, expected));
}

const child = spawn("python3", ["-B", "test-contacts-sim.py"], {
  cwd: import.meta.dirname, stdio: ["pipe", "pipe", "ignore"], timeout: 90_000,
});
const stopped = once(child, "close").then(([code]) => code, () => -1);
child.stdin.on("error", () => child.kill());
const replies = createInterface({ input: child.stdout, crlfDelay: Infinity })[Symbol.asyncIterator]();
let requests = 0;
let dropPutReply = false;
let lastPutSlot;
let listedRevision;
async function bridge(action, ...args) {
  requests++;
  child.stdin.write(JSON.stringify([action, ...args]) + "\n");
  const reply = await replies.next();
  check(!reply.done);
  const message = JSON.parse(reply.value);
  if (message.error) throw new Error(message.error);
  if (action === "contacts-list") listedRevision = message.result.revision;
  if (action === "contacts-put") {
    lastPutSlot = Number(args[4]);
    // Drop only the response to Wallet. Python has already authenticated
    // the successful write from the real applet running in jCardSim.
    if (dropPutReply) {
      dropPutReply = false;
      throw new Error("Simulated lost PUT reply");
    }
  }
  return message.result;
}

// Only the identity and enrollment checks for the separate IPI applet are stubbed.
const publicKey = createECDH("secp256k1").generateKeys("hex", "uncompressed");
const owner = bech32.encode("ipi", bech32.toWords(getBytes(computeAddress("0x" + publicKey))));
const credential = randomBytes(32).toString("hex");
const ipiCredential = randomBytes(32).toString("hex");
const ipiSalt = randomBytes(16).toString("hex");
let enrollments = 0;
let locks = 0;
const bookStore = new CardContactStore(bridge, candidate => {
  check(candidate === owner);
  return publicKey;
}, async (key, proof, salt) => {
  check(key === publicKey && proof === ipiCredential && salt === ipiSalt);
  enrollments++;
}, () => { locks++; });

let stage = "gateway startup";
try {
  const factory = await bookStore.info(owner);
  check(factory.state === "factory" && !factory.contactless && factory.tries === 10 && factory.revision === 0);
  const { salt } = factory;
  stage = "initialization";
  const initial = await bookStore.initialize(owner, salt, credential, ipiCredential, ipiSalt);
  check(enrollments === 1 && initial.rows.length === 0);
  bookStore.lock();

  stage = "wrong credential and retry counter";
  await rejects(bookStore.unlock(owner, salt, randomBytes(32).toString("hex")), /9 attempts remaining/);
  check((await bookStore.info(owner)).tries === 9);
  let book = await bookStore.unlock(owner, salt, credential);
  check(book.session !== initial.session && (await bookStore.info(owner)).tries === 10);

  stage = "writing 200 mixed-network contacts";
  const expected = new Map();
  async function add(index) {
    const item = contact(index);
    book = await bookStore.save(owner, book.session, item);
    const added = book.rows.find(row => row.name === item.name);
    check(added && !expected.has(added.id));
    expected.set(added.id, { ...item, id: added.id });
  }
  for (let index = 0; index < 200; index++) await add(index);
  verify(book, expected);
  bookStore.lock();

  stage = "reading a full book";
  book = await bookStore.unlock(owner, salt, credential);
  verify(book, expected);
  const before = requests;
  await rejects(bookStore.save(owner, book.session, contact(200)), /200 contacts/);
  check(requests === before);

  // IDs follow insertion order, while Wallet displays rows sorted by name.
  const ids = [...expected.keys()];
  async function lostReply(slot, revision) {
    stage = "lost PUT reply at slot " + slot;
    const changed = { ...contact(revision), id: ids[slot] };
    const stale = book.session;
    const start = requests;
    const priorLocks = locks;
    dropPutReply = true;
    await rejects(bookStore.save(owner, stale, changed), /Simulated lost PUT reply/);
    check(lastPutSlot === slot && locks === priorLocks + 1);
    await rejects(bookStore.remove(owner, stale, changed.id), /locked/);
    check(requests === start + 1);

    book = await bookStore.unlock(owner, salt, credential);
    check(book.session !== stale && listedRevision === revision);
    expected.set(changed.id, changed);
    verify(book, expected);
    await rejects(bookStore.remove(owner, stale, changed.id), /locked/);
    check(requests === start + 2);
  }
  // After sequentially filling 200 slots the spare is physical record 199.
  // Updating logical slot 99 frees record 98 for the next write, so the two
  // committed writes with lost replies land in opposite storage banks.
  await lostReply(99, 201);
  await lostReply(100, 202);

  const boundaries = [0, 99, 100, 127, 128, 199];
  for (let revision = 203; revision <= 256; revision++) {
    const slot = boundaries[(revision - 203) % boundaries.length];
    stage = "editing slot " + slot + " at revision " + revision;
    const changed = { ...contact(revision), id: ids[slot] };
    book = await bookStore.save(owner, book.session, changed);
    check(lastPutSlot === slot);
    expected.set(changed.id, changed);
    verify(book, expected);
    if (revision >= 255) {
      bookStore.lock();
      book = await bookStore.unlock(owner, salt, credential);
      check(listedRevision === revision);
      verify(book, expected);
    }
  }

  stage = "deletion and replacement";
  book = await bookStore.remove(owner, book.session, ids[8]);
  expected.delete(ids[8]);
  verify(book, expected);
  await add(258);
  check(lastPutSlot === 8 && !book.rows.some(row => row.id === ids[8]));

  stage = "lock and complete readback";
  bookStore.lock();
  await rejects(bookStore.remove(owner, book.session, ids[0]), /locked/);
  const reopened = await bookStore.unlock(owner, salt, credential);
  check(reopened.session !== book.session && reopened.rows.length === 200 && listedRevision === 258);
  verify(reopened, expected);
  const final = await bookStore.info(owner);
  check(final.state === "active" && final.tries === 10 && final.revision === 258 && enrollments === 1);
  stage = "gateway shutdown";
} catch {
  // Avoid logging any row, key, APDU or protocol response even on failure.
  process.exitCode = 1;
} finally {
  bookStore.lock();
  child.stdin.end();
  if (await stopped !== 0) process.exitCode = 1;
}
if (process.exitCode) console.error("Contacts simulator failed during " + stage);
else console.log("PASS Wallet → Python → jCardSim. Checked authentication, 200 contacts, capacity, boundary edits, lost replies, stale sessions, revisions 255–256, deletion, replacement and locked readback.");
