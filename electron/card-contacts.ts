import { decide } from "@ipi/rom";
import { randomUUID } from "node:crypto";
import { checkDuplicates, contact, contactLimit, contactSlot, validateId } from "./contacts.js";
import { ContactKeys } from "./contact-record.js";
import type { CardBook, CardContactsInfo, Contact } from "./wallet-types.js";

export type ContactsAction = "contacts-info" | "contacts-init" | "contacts-list" | "contacts-put" | "contacts-delete";
type Bridge = (action: ContactsAction, ...args: string[]) => Promise<unknown>;
type Session = {
  id: string; owner: string; publicKey: string; salt: string; keys: ContactKeys;
  revision: number; rows: Map<number, Contact>; vacancies?: number[]; expires: number;
};
const ttl = 180_000;
const locked = () => new Error("Card contacts locked. Reopen the address book.");
const invalid = () => new Error("Invalid card contacts response");
const isSalt = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
const isRevision = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 0xffffffff;

function parseInfo(raw: unknown): CardContactsInfo {
  const info = raw as CardContactsInfo;
  if (info?.state === "missing") return { state: "missing" };
  if (info?.state === "contactless") return { state: "contactless", contactless: true };
  if (!info || !["factory", "active", "blocked"].includes(info.state) || !isSalt(info.salt) ||
      !isRevision(info.revision) || typeof info.contactless !== "boolean" ||
      !Number.isInteger(info.tries) || info.tries < 0 || info.tries > 10 || (info.tries === 0) !== (info.state === "blocked") ||
      (info.state === "factory" && (info.tries !== 10 || info.revision !== 0))) throw invalid();
  const { state, salt, revision, tries, contactless } = info;
  return { state, salt, revision, tries, contactless };
}

function enrollment(info: CardContactsInfo, salt: string, confirmed = false) {
  return decide("contact-books", { valid: false }, "enroll", {
    confirmed, state: info.state, matches: "salt" in info && info.salt === salt,
    contactless: "contactless" in info && info.contactless, revision: "revision" in info ? info.revision : null,
    tries: "tries" in info ? info.tries : null,
  }).valid;
}

function readBook(raw: unknown, keys: ContactKeys) {
  const data = raw as { revision: number; rows: { slot: number; blob: string }[] };
  if (!isRevision(data?.revision) || !Array.isArray(data.rows) || data.rows.length > contactLimit) throw invalid();
  const rows = new Map<number, Contact>();
  const ids = new Set<string>();
  for (const entry of data.rows) {
    if (!entry || rows.has(entry.slot)) throw invalid();
    const item = keys.open(entry.slot, entry.blob);
    if (ids.has(item.id)) throw invalid();
    rows.set(entry.slot, item);
    ids.add(item.id);
  }
  checkDuplicates([...rows.values()]);
  return { rows, revision: data.revision };
}

// One short-lived in-memory book. Only an authenticated card response can
// change the session's revision. There is no filesystem or retry path.
export class CardContactStore {
  #session?: Session;
  #timer?: NodeJS.Timeout;
  #epoch = 0;
  #busy = false;
  constructor(
    private readonly bridge: Bridge,
    private readonly publicKey: (owner: string) => string,
    private readonly verifyEnrollment: (publicKey: string, credential: unknown, salt: unknown) => Promise<void>,
    private readonly onLocked: () => void,
  ) {}

  get epoch(): number { return this.#epoch; }

  lock(notify = false): void {
    this.#epoch++;
    clearTimeout(this.#timer);
    this.#session?.keys.destroy();
    this.#session?.rows.clear();
    this.#session = undefined;
    if (notify) this.onLocked();
  }

  #assertCurrent(epoch: number): void {
    if (epoch !== this.#epoch) throw locked();
    if (this.#session && Date.now() >= this.#session.expires) {
      this.lock(true);
      throw locked();
    }
  }

  async #exclusive(operation: (epoch: number) => Promise<CardBook>): Promise<CardBook> {
    if (this.#busy) throw new Error("A card contacts operation is in progress");
    this.#busy = true;
    try { return await operation(this.#epoch); }
    finally { this.#busy = false; }
  }

  #snapshot(session: Session): CardBook {
    clearTimeout(this.#timer);
    session.expires = Date.now() + ttl;
    this.#timer = setTimeout(() => this.lock(true), ttl);
    this.#timer.unref();
    return {
      session: session.id,
      rows: [...session.rows.values()].map(item => ({ ...item })).sort((a, b) => a.name.localeCompare(b.name)),
    };
  }

  async info(owner: string): Promise<CardContactsInfo> {
    return parseInfo(await this.bridge("contacts-info", this.publicKey(owner)));
  }

  initialize(owner: string, salt: string, credential: unknown, ipiCredential: unknown, ipiSalt: unknown): Promise<CardBook> {
    return this.#open(owner, salt, credential, { ipiCredential, ipiSalt });
  }

  unlock(owner: string, salt: string, credential: unknown): Promise<CardBook> {
    return this.#open(owner, salt, credential);
  }

  #open(owner: string, salt: string, credential: unknown, setup?: { ipiCredential: unknown; ipiSalt: unknown }): Promise<CardBook> {
    return this.#exclusive(async epoch => {
      if (this.#session) throw new Error("Lock card contacts first");
      if (!isSalt(salt)) throw new Error("Invalid contacts salt");
      const publicKey = this.publicKey(owner);
      const keys = new ContactKeys(publicKey, salt, credential);
      try {
        if (setup) {
          const info = await this.info(owner);
          this.#assertCurrent(epoch);
          if (!enrollment(info, salt)) throw new Error("Cannot initialize this contacts applet");
          await this.verifyEnrollment(publicKey, setup.ipiCredential, setup.ipiSalt);
          this.#assertCurrent(epoch);
          const confirmed = parseInfo(await this.bridge("contacts-init", publicKey, salt, keys.authHex()));
          this.#assertCurrent(epoch);
          if (!enrollment(confirmed, salt, true)) throw invalid();
        }
        // Verify even a newly enrolled key with an authenticated list.
        const raw = await this.bridge("contacts-list", publicKey, salt, keys.authHex());
        this.#assertCurrent(epoch);
        const data = readBook(raw, keys);
        if (setup && (data.revision !== 0 || data.rows.size)) throw invalid();
        this.#session = { id: randomUUID(), owner, publicKey, salt, keys, ...data, expires: 0 };
        return this.#snapshot(this.#session);
      } catch (error) {
        keys.destroy();
        throw error;
      }
    });
  }

  save(owner: string, token: string, raw: unknown): Promise<CardBook> {
    return this.#change(owner, token, { raw });
  }

  remove(owner: string, token: string, id: unknown): Promise<CardBook> {
    return this.#change(owner, token, { id });
  }

  #change(owner: string, token: string, change: { raw: unknown } | { id: unknown }): Promise<CardBook> {
    return this.#exclusive(async epoch => {
      this.#assertCurrent(epoch);
      const session = this.#session;
      if (!session || session.owner !== owner || session.id !== token || this.publicKey(owner) !== session.publicKey) throw locked();
      const { publicKey, salt, keys, revision } = session;
      if (revision === 0xffffffff) throw new Error("Card contacts revision exhausted");
      const rows = new Map(session.rows);
      const item = "raw" in change ? contact(change.raw, true) : null;
      const id = "id" in change ? validateId(change.id) : (change.raw as { id?: string }).id;
      const { slot, vacancies } = contactSlot(rows, id, session.vacancies);
      if (item) rows.set(slot, item);
      else rows.delete(slot);
      checkDuplicates([...rows.values()]);
      const payload = item ? [keys.seal(slot, item)] : [];
      try {
        const reply = await this.bridge(item ? "contacts-put" : "contacts-delete", publicKey, salt,
          keys.authHex(), String(revision), String(slot), ...payload) as { revision: number; slots: number[] };
        this.#assertCurrent(epoch);
        const expected = [...rows.keys()].sort((a, b) => a - b);
        if (reply?.revision !== revision + 1 || !Array.isArray(reply.slots) || reply.slots.length !== expected.length ||
            expected.some((s, i) => reply.slots[i] !== s)) throw invalid();
        session.revision = reply.revision;
        // Advance the plan only on an authenticated revision. A deletion,
        // edit or lost reply discards it so that the next add rechecks gaps.
        session.vacancies = vacancies;
        session.rows = rows;
        return this.#snapshot(session);
      } catch (error) {
        // A lost response can follow a committed write. Require a fresh LIST.
        if (epoch === this.#epoch) this.lock(true);
        throw error;
      }
    });
  }
}
