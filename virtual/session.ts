import { reviewDeadline, reviewValid } from "../electron/reviews.js";
import { createHash, randomBytes } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import type { Account, Reply, Review, Token } from "./api.js";
import { inspectCard, signWithCard } from "./card.js";
import { appendHistory, compareHistory, readHistory } from "./history.js";
import { verifyNft } from "./nft.js";
import { rehearse } from "./rehearsal.js";
import { loadBundle, loadCard } from "./storage.js";
import { historyState, signTransfer, type Transfer } from "./transfer.js";

type CardFile = { path: string; fingerprint: string; account: Account };
type Selection = { token: Token; rows: string[]; fingerprint: string };
type Pending = { review: Review; target: CardFile; deadline: number };
type Bundle = Awaited<ReturnType<typeof loadBundle>>;
const hash = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const seal = ({ mint, key, metadata, image }: Bundle) => [mint, key, metadata, image].map(hash).join("");
const error = (message: string): Reply => ({ kind: "error", message });
const stale = () => error("Dane zmieniły się lub minął czas potwierdzenia. Otwórz ponownie kartę i pakiet.");

export async function authenticate(file: string, password: string): Promise<Account> {
  const { address, name, publicKey } = inspectCard(file);
  const digest = createHash("sha256").update("ipi-virtual-lab/card-open/v1\0").update(randomBytes(32)).digest();
  const proof = await signWithCard(file, password, digest);
  if (!secp256k1.verify(proof, digest, Buffer.from(publicKey, "hex"), { prehash: false, lowS: true })) {
    throw new Error("Card challenge failed");
  }
  return { name, address };
}

async function current(card: CardFile) {
  const text = await loadCard(card.path);
  if (hash(text) !== card.fingerprint) throw new Error("Card changed");
  return text;
}

function parseTransfers(rows: string[]): Transfer[] {
  return rows.map(row => {
    const entry = JSON.parse(row);
    if (JSON.stringify(entry) !== row) throw new Error("Invalid transfer encoding");
    return entry;
  });
}

// Keep only references to authenticated files, their fingerprints and public
// state in memory. Paths are provided by native dialogs, never by the renderer.
export class LabSession {
  private selected?: Selection;
  private pending?: Pending;
  private readonly sender: CardFile;

  constructor(private readonly profile: string, account: Account, path: string, file: string) {
    this.sender = { path, account, fingerprint: hash(file) };
  }

  get address() { return this.sender.account.address; }

  cancel() { this.pending = undefined; }

  async open(directory: string, password: string): Promise<Reply> {
    this.cancel();
    this.selected = undefined;
    const bundle = await loadBundle(directory);
    const { key, mint, metadata, image } = bundle;
    const verified = await verifyNft(key, mint, metadata, image, password);
    const rows = await readHistory(this.profile, mint);
    const transfers = parseTransfers(rows);
    const { owner } = historyState(mint, transfers);
    if (owner !== this.address) return error(rows.length
      ? "Historia w tym profilu wskazuje inną kartę jako właściciela."
      : "Emisja wskazuje inną kartę. Brak historii w tym profilu. Jeśli NFT było przekazywane, przywróć historię.");
    const rehearsal = await rehearse(mint, transfers);
    const owners = [verified.owner, ...transfers.map(t => t.transfer_nft.recipient)];
    const token = { ...verified, owner, owners, directory, rehearsal };
    if (rehearsal === "passed") this.selected = { token, rows, fingerprint: seal(bundle) };
    return { kind: "token", token, image };
  }

  canTransfer() {
    return !!this.selected && compareHistory(this.selected.rows, this.selected.rows).append;
  }

  async chooseRecipient(path: string, password: string): Promise<Reply> {
    this.cancel();
    if (!this.canTransfer()) return stale();
    const file = await loadCard(path);
    const recipient = await authenticate(file, password);
    if (recipient.address === this.address) return error("Wybierz inną kartę niż karta nadawcy.");
    const review = { id: randomBytes(24).toString("hex"), recipient };
    this.pending = { review, target: { path, account: recipient, fingerprint: hash(file) }, deadline: reviewDeadline("lab") };
    return { kind: "review", review };
  }

  async transfer(id: string, cardPassword: string, nftPassword: string): Promise<Reply> {
    const selection = this.selected, pending = this.pending;
    this.cancel(); // Each review authorizes at most one attempt, including failures.
    if (!selection || !pending || !reviewValid(pending.deadline, true, pending.review.id === id)) return stale();
    const { rows, token, fingerprint } = selection;
    const { target } = pending;
    const bundle = await loadBundle(token.directory);
    if (seal(bundle) !== fingerprint) return stale();
    const { mint, key } = bundle;
    if (!compareHistory(await readHistory(this.profile, mint), rows).append) return stale();
    await current(target);
    const sender = await current(this.sender);
    const transfers = parseTransfers(rows);
    const recipient = target.account.address;
    const signed = await signTransfer(mint, transfers, key, nftPassword, sender, cardPassword, recipient);
    const next = [...transfers, signed];
    const state = historyState(mint, next);
    if (state.owner !== recipient || state.sequence !== String(rows.length + 1) || await rehearse(mint, next) !== "passed") {
      return error("Kontrakt v2 nie potwierdził transferu. Nie zapisano zmiany właściciela.");
    }
    await current(this.sender);
    await current(target);
    if (seal(await loadBundle(token.directory)) !== fingerprint || !reviewValid(pending.deadline)) return stale();
    this.selected = undefined;
    try {
      await appendHistory(this.profile, mint, rows, JSON.stringify(signed));
    } catch {
      return error("Nie można potwierdzić zapisu. Sprawdź pakiet ponownie przed kolejną próbą.");
    }
    return { kind: "transferred", ...state };
  }
}
