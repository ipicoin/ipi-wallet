import { replayRoster } from "../electron/roster.js";
import { reviewDeadline, reviewValid } from "../electron/reviews.js";
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { sharedRelease } from "../electron/shared-release.js";
import { inspectCard, signWithCard } from "./card.js";
import { appendHistory, compareHistory, readHistory } from "./history.js";
import { inDirectory, loadCard, readText } from "./storage.js";

export type GroupAction = "instantiate" | "invite_card" | "accept_invitation" | "remove_card" | "cancel_invitation";
type Change = { action: GroupAction; address: string };
type Signed = { publicKey: string; signature: string } & Change;
type Document = { nonce: string; actions: Signed[] };
export type Group = {
  vault: string;
  members: string[];
  invitations: string[];
  history: { id: string; height: string; action: GroupAction; controller: string; address: string | null }[];
};
export type GroupReview = Change & { id: string; vault: string };

const chain = "ipi-virtual-lab-1";
const domain = "ipi-virtual-lab/vault/v1\0";
const registry = domain + "registry";
const maxBytes = 32 * 1024;
const limit = 64;
const hash = (text: string) => createHash("sha256").update(text).digest();
const encode = (bytes: Uint8Array) => bech32.encode("ipi", bech32.toWords(bytes));
const vaultId = (creator: string, nonce: string) => encode(hash(chain + "/vault/" + creator + "/" + nonce));
const invalid = () => new Error("Invalid virtual Vault V2 group.");
const stale = () => new Error("Group changed or review expired. Open the group again.");
const json = (doc: Document) => JSON.stringify(doc, null, 2) + "\n";
const rows = (doc: Document) => doc.actions.slice(1).map(entry => JSON.stringify(entry));

function controller(publicKey: string) {
  if (typeof publicKey !== "string" || !/^0[23][a-f0-9]{64}$/.test(publicKey)) throw invalid();
  const point = secp256k1.Point.fromBytes(Buffer.from(publicKey, "hex"));
  return encode(keccak_256(point.toBytes(false).subarray(1)).subarray(-20));
}

function digest(doc: Document, { action, address }: Change) {
  return hash(domain + JSON.stringify(doc) + "\0" + JSON.stringify({ action, address }));
}

// Rebuild the wire shape before comparing bytes, rejecting duplicate fields,
// unknown keys and alternative serializations of the signed prefix.
function parse(text: string, genesis = false): Document {
  const { nonce, actions } = JSON.parse(text);
  if (typeof nonce !== "string" || !/^[a-f0-9]{64}$/.test(nonce) || !Array.isArray(actions) ||
      !actions.length || actions.length > (genesis ? 1 : limit)) throw invalid();
  const doc = { nonce, actions: actions.map(({ publicKey, signature, action, address }) =>
    ({ publicKey, signature, action, address })) };
  if ((genesis ? JSON.stringify(doc) : json(doc)) !== text) throw invalid();
  return doc;
}

// Mirror only the membership operations. The pinned Vault VM must independently
// agree on every event and the final roster before a change can be committed.
function replay(doc: Document, preview?: { sender: string; change: Change }): Group {
  const events: { action: GroupAction; controller: string; address: string }[] = [];
  function apply(sender: string, { action, address }: Change) {
    if (typeof action !== "string" || typeof address !== "string") throw invalid();
    if (address) {
      const { bytes } = bech32.decodeToBytes(address);
      if (bytes.length !== 20 || encode(bytes) !== address) throw invalid();
    }
    events.push({ action, controller: sender, address });
  }
  const prefix: Document = { nonce: doc.nonce, actions: [] };
  for (const entry of doc.actions) {
    const { publicKey, signature } = entry;
    const sender = controller(publicKey);
    if (typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature) ||
        !secp256k1.verify(Buffer.from(signature, "hex"), digest(prefix, entry), Buffer.from(publicKey, "hex"),
          { prehash: false, lowS: true, format: "compact" })) throw invalid();
    apply(sender, entry);
    prefix.actions.push(entry);
  }
  if (preview) apply(preview.sender, preview.change);
  const { members, invitations } = replayRoster(events);
  const history = events.map(({ action, controller, address }, index) => {
    const id = String(index + 1);
    return { id, height: id, action, controller, address: action === "instantiate" ? null : address || controller };
  });
  return { vault: vaultId(history[0].controller, doc.nonce), members, invitations, history };
}

// The registry holds only signed creation records. Each group has its own
// append-only continuation. A missing export never loses a committed group.
async function catalog(profile: string) {
  const entries = await readHistory(profile, registry);
  const groups = new Map<string, Document>();
  for (const entry of entries) {
    const genesis = parse(entry, true);
    const vault = vaultId(controller(genesis.actions[0].publicKey), genesis.nonce);
    if (groups.has(vault)) throw invalid();
    groups.set(vault, genesis);
  }
  return { entries, groups };
}

async function local(profile: string, vault: string, groups: Map<string, Document>) {
  const genesis = groups.get(vault);
  const tail = await readHistory(profile, domain + vault);
  if (!genesis) {
    if (tail.length) throw invalid();
    return;
  }
  const actions = [...genesis.actions, ...tail.map(row => JSON.parse(row))];
  return parse(json({ nonce: genesis.nonce, actions }));
}

async function publish(path: string, text: string) {
  if (!path.endsWith(".ipivault") || Buffer.byteLength(text) > maxBytes) throw invalid();
  await inDirectory(dirname(path), async (base, dir) => {
    const staged = join(base, ".stage-" + randomBytes(16).toString("hex"));
    const file = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {
      try {
        await file.writeFile(text);
        await file.sync();
      } finally { await file.close(); }
      await link(staged, join(base, basename(path)));
      await dir.sync();
    } finally { await unlink(staged); }
  });
}

export class Groups {
  private readonly account;
  private readonly fingerprint;
  private selected?: { doc: Document; vault: string };
  private pending?: { review: GroupReview; doc: Document; deadline: number };

  constructor(private readonly profile: string, private readonly cardPath: string, cardText: string,
              private readonly runVault: (input: string) => Promise<unknown>) {
    this.account = inspectCard(cardText);
    this.fingerprint = hash(cardText);
  }

  cancel() { this.pending = undefined; }

  private async card() {
    const text = await loadCard(this.cardPath);
    if (!hash(text).equals(this.fingerprint)) throw stale();
    return text;
  }

  private async verify(doc: Document, group = replay(doc)) {
    const expected = { chainId: chain, wasmSha256: sharedRelease.vault, wasmvm: "2.3.7", ...group };
    if (!isDeepStrictEqual(await this.runVault(json(doc)), expected)) throw invalid();
    return group;
  }

  async list(): Promise<Group[]> {
    this.cancel();
    const { groups } = await catalog(this.profile);
    const result: Group[] = [];
    for (const vault of groups.keys()) {
      const doc = await local(this.profile, vault, groups);
      if (!doc) throw invalid();
      const group = replay(doc);
      if (group.members.includes(this.account.address) || group.invitations.includes(this.account.address)) {
        result.push(await this.verify(doc, group));
      }
    }
    return result;
  }

  async openLocal(vault: string): Promise<Group> {
    this.cancel();
    this.selected = undefined;
    const { groups } = await catalog(this.profile);
    if (!groups.has(vault)) throw invalid();
    const doc = await local(this.profile, vault, groups);
    if (!doc) throw invalid();
    const group = await this.verify(doc);
    this.selected = { doc, vault };
    return group;
  }

  async open(path: string): Promise<Group> {
    this.cancel();
    this.selected = undefined;
    if (!path.endsWith(".ipivault")) throw invalid();
    const text = await inDirectory(dirname(path), base => readText(join(base, basename(path)), maxBytes));
    const incoming = parse(text);
    const vault = vaultId(controller(incoming.actions[0].publicKey), incoming.nonce);
    const { entries, groups } = await catalog(this.profile);
    const current = await local(this.profile, vault, groups);
    // An older public copy may identify a newer local history. Neither branch
    // may replace the other if they disagree on any shared position.
    const entriesOf = (doc: Document) => doc.actions.map(action => JSON.stringify(action));
    const { status } = compareHistory(current ? entriesOf(current) : [], entriesOf(incoming));
    if (status === "conflict") throw stale();
    const doc = current && status === "older" ? current : incoming;
    const group = await this.verify(doc);
    if (!current) await appendHistory(this.profile, registry, entries,
      JSON.stringify({ nonce: doc.nonce, actions: [doc.actions[0]] }));
    const next = rows(doc);
    for (let i = current ? current.actions.length - 1 : 0; i < next.length; i++) {
      await appendHistory(this.profile, domain + vault, next.slice(0, i), next[i]);
    }
    this.selected = { doc, vault };
    return group;
  }

  review(action: GroupAction, address = ""): GroupReview {
    this.cancel();
    const doc = action === "instantiate" ? { nonce: randomBytes(32).toString("hex"), actions: [] } : this.selected?.doc;
    if (!doc) throw invalid();
    const { vault } = replay(doc, { sender: this.account.address, change: { action, address } });
    const review = { id: randomBytes(24).toString("hex"), vault, action, address };
    this.pending = { review, doc, deadline: reviewDeadline("lab") };
    return { ...review };
  }

  private async current(vault: string, doc: Document) {
    const { entries, groups } = await catalog(this.profile);
    const current = await local(this.profile, vault, groups);
    if (doc.actions.length ? !isDeepStrictEqual(current, doc) : current || entries.length >= limit) throw stale();
    return entries;
  }

  async confirm(id: string, cardPassword: string): Promise<Group> {
    const pending = this.pending;
    this.cancel();
    if (!pending || !reviewValid(pending.deadline, true, pending.review.id === id)) throw stale();
    const { doc, review } = pending;
    const { action, address, vault } = review;
    await this.current(vault, doc);
    const proof = await signWithCard(await this.card(), cardPassword, digest(doc, review));
    const signed = { publicKey: this.account.publicKey, signature: Buffer.from(proof).toString("hex"), action, address };
    const next = { nonce: doc.nonce, actions: [...doc.actions, signed] };
    const group = await this.verify(next);
    const entries = await this.current(vault, doc);
    await this.card();
    if (!reviewValid(pending.deadline)) throw stale();
    if (action === "instantiate") await appendHistory(this.profile, registry, entries, JSON.stringify(next));
    else await appendHistory(this.profile, domain + vault, rows(doc), JSON.stringify(signed));
    this.selected = { doc: next, vault };
    return group;
  }

  async save(path: string): Promise<void> {
    this.cancel();
    if (!this.selected) throw invalid();
    const { vault, doc } = this.selected;
    await this.current(vault, doc);
    await publish(path, json(doc));
  }
}
