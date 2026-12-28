import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import {
  closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { validateIpiAddress } from "./addresses.js";
import { checkoutEvidence } from "./checkout.js";
import { CHAIN } from "./config.js";
import { access, restore, retention } from "./recovery-plan.js";
import type { CheckoutEntry } from "./settlement.js";
import type { CardTransfer, RecoveryMode } from "./transfer-types.js";

type Keyring = Pick<Electron.SafeStorage, "isEncryptionAvailable" | "getSelectedStorageBackend" | "encryptString" | "decryptString">;
type Pending = { transfers: CardTransfer[]; checkouts: CheckoutEntry[] };
type Row = { expires: number; sealed: string };
type FileData = { version: 1; key: string; rows: Row[] };
const directory = "payment-recovery";
const maxBytes = 24 * 1024 * 1024;
const invalid = "Payment recovery unavailable. Check your desktop keyring and recovery settings before sending.";
const hashPattern = /^[0-9A-F]{64}$/;

function requireValid(value: unknown): asserts value {
  if (!value) throw new Error(invalid);
}

function checkDirectory(folder: string, create: boolean): boolean {
  if (!lstatSync(folder, { throwIfNoEntry: false })) {
    if (!create) return false;
    mkdirSync(folder, { mode: 0o700 });
    syncDirectory(dirname(folder));
  }
  const stat = lstatSync(folder);
  requireValid(stat.isDirectory() && stat.uid === process.geteuid?.() && (stat.mode & 0o777) === 0o700);
  return true;
}

// Detect corruption before the background sweep uses an expiry date without
// opening a keyring. AES-GCM separately authenticates each row when restored.
// A local writer can still delete or roll back an entire file.
function checksum(path: string, file: FileData): string {
  return createHash("sha256").update(basename(path)).update(JSON.stringify(file)).digest("hex");
}

function read(path: string): FileData {
  const stat = lstatSync(path);
  requireValid(stat.isFile() && stat.nlink === 1 && stat.size <= maxBytes &&
    stat.uid === process.geteuid?.() && (stat.mode & 0o777) === 0o600);
  const { digest, ...file }: FileData & { digest: string } = JSON.parse(readFileSync(path, "utf8"));
  requireValid(checksum(path, file) === digest);
  requireValid(file.version === 1 && typeof file.key === "string" && Array.isArray(file.rows));
  for (const row of file.rows) requireValid(Number.isSafeInteger(row.expires) && typeof row.sealed === "string");
  return file;
}

function syncDirectory(folder: string): void {
  const fd = openSync(folder, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

function replace(folder: string, path: string, file: FileData) {
  const data = JSON.stringify({ ...file, digest: checksum(path, file) });
  requireValid(Buffer.byteLength(data) <= maxBytes);
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, data, { mode: 0o600, flag: "wx", flush: true });
    renameSync(temp, path);
    syncDirectory(folder);
  } finally {
    if (lstatSync(temp, { throwIfNoEntry: false })) unlinkSync(temp);
  }
}

// Expiry is visible and authenticated per row. Remove old ciphertext even
// for cards that never return, without unlocking any other account's key.
export function expirePayments(userData: string, now = Date.now()): number {
  const folder = join(userData, directory);
  let next = retention("sweep", [], now).next;
  if (!checkDirectory(folder, false)) return next;
  for (const name of readdirSync(folder)) {
    const path = join(folder, name);
    try {
      if (/^[a-f0-9]{64}\.json\.[a-f0-9-]{36}\.tmp$/.test(name)) unlinkSync(path);
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const file = read(path);
      const plan = retention("sweep", file.rows.map(row => row.expires), now);
      if (plan.live.length !== file.rows.length) {
        replace(folder, path, { ...file, rows: plan.live.map(i => file.rows[i]) });
      }
      next = Math.min(next, plan.next);
    } catch { /* Leave unreadable accounts intact. Opening one will block submission. */ }
  }
  return next;
}

function transfer(row: CardTransfer, owner: string): CardTransfer {
  const { sender, recipient, amount, fee, txHash, createdAt } = row;
  requireValid(sender === owner && validateIpiAddress(recipient) === recipient && recipient !== owner);
  for (const value of [amount, fee]) {
    requireValid(typeof value === "string" && /^[1-9]\d{0,38}$/.test(value) && BigInt(value) < (1n << 128n));
  }
  requireValid(row.height === null && row.code === null);
  return { sender, recipient, amount, fee, createdAt, txHash, state: row.state, height: null, code: null };
}

function checkout(row: CheckoutEntry, owner: string): CheckoutEntry {
  const request = checkoutEvidence(row.request, owner);
  const { txHash, state, checkoutId, height, code } = row.result;
  requireValid(checkoutId === request.checkout_id && (
    (height === null && code === null) ||
    (typeof height === "string" && /^[1-9]\d{0,18}$/.test(height) &&
      BigInt(height) <= 0x7fff_ffff_ffff_ffffn && code === 0)
  ));
  return { createdAt: row.createdAt, request, result: { txHash, state, checkoutId, height, code } };
}

// One single-instance main process owns the file. Rebuild only allowlisted
// fields on both paths. No renderer object, transaction bytes or signing plan.
function validate(input: Pending, owner: string): Pending {
  const transfers = input.transfers.map(row => transfer(row, owner));
  const checkouts = input.checkouts.map(row => checkout(row, owner));
  restore(transfers.map(row => row.state), checkouts.map(row => row.result.state), checkouts.map(row => row.result.height !== null));
  const seen = new Set<string>();
  for (const row of [...transfers, ...checkouts]) {
    const hash = "result" in row ? row.result.txHash : row.txHash;
    requireValid(typeof hash === "string" && hashPattern.test(hash) && !seen.has(hash));
    seen.add(hash);
  }
  requireValid(new Set(checkouts.map(row => row.result.checkoutId)).size === checkouts.length);
  return { transfers, checkouts };
}

function keyringBytes(bytes: Buffer): Buffer {
  // Electron's Linux fallback format is deliberately unsupported.
  requireValid(bytes.subarray(0, 3).toString() === "v11");
  return bytes;
}

export class PaymentRecovery {
  readonly #folder: string;
  readonly #path: string;
  readonly #scope: string;
  #mode: RecoveryMode = "off";

  constructor(userData: string, private readonly owner: string, private readonly keyring: Keyring) {
    this.#folder = join(userData, directory);
    this.#scope = JSON.stringify(["ipi-wallet-pending-v1", CHAIN.cosmosChainId, validateIpiAddress(owner)]);
    this.#path = join(this.#folder, createHash("sha256").update(this.#scope).digest("hex") + ".json");
  }

  get mode(): RecoveryMode { return this.#mode; }

  #access(event: Parameters<typeof access>[1]) {
    try {
      return access(this.#mode, event);
    } catch {
      // If the host disappears, no local decision may allow submission.
      this.#mode = "blocked";
      throw new Error(invalid);
    }
  }

  assertReady(): void {
    requireValid(this.#access("check").ready);
  }

  #checkKeyring(): void {
    requireValid(process.platform === "linux" && this.keyring.isEncryptionAvailable() &&
      ["gnome_libsecret", "kwallet", "kwallet5", "kwallet6"].includes(this.keyring.getSelectedStorageBackend()));
  }

  open(): Pending {
    try {
      if (checkDirectory(this.#folder, false) && lstatSync(this.#path, { throwIfNoEntry: false })) {
        const file = read(this.#path);
        this.#checkKeyring();
        const key = Buffer.from(this.keyring.decryptString(keyringBytes(Buffer.from(file.key, "base64"))), "base64");
        try {
          requireValid(key.length === 32);
          const pending: Pending = { transfers: [], checkouts: [] };
          const decoded = file.rows.map(({ expires, sealed }) => {
            const bytes = Buffer.from(sealed, "base64");
            const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
            decipher.setAAD(Buffer.from(this.#scope + expires));
            decipher.setAuthTag(bytes.subarray(12, 28));
            return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8"));
          });
          const plan = retention("index", decoded.map(row => row.createdAt));
          requireValid(file.rows.every((row, i) => row.expires === plan.expires[i]));
          for (const i of plan.live) {
            const row = decoded[i];
            if ("result" in row) pending.checkouts.push(row);
            else pending.transfers.push(row);
          }
          const data = validate(pending, this.owner);
          if (plan.live.length !== file.rows.length) {
            replace(this.#folder, this.#path, { ...file, rows: plan.live.map(i => file.rows[i]) });
          }
          this.#mode = this.#access("restored").mode;
          return data;
        } finally { key.fill(0); }
      }
      this.#mode = this.#access("absent").mode;
    } catch {
      try { this.#mode = this.#access("failure").mode; } catch { /* #access already closed the session. */ }
    }
    return { transfers: [], checkouts: [] };
  }

  enable(data: Pending): void {
    const plan = this.#access("enable");
    requireValid(plan.ready);
    this.#mode = plan.mode;
    try { this.save(data); } catch {
      if (!lstatSync(this.#path, { throwIfNoEntry: false })) this.#mode = this.#access("absent").mode;
      throw new Error(invalid);
    }
  }

  disable(): void {
    const plan = this.#access("deleted");
    try {
      if (checkDirectory(this.#folder, false) && lstatSync(this.#path, { throwIfNoEntry: false })) {
        unlinkSync(this.#path);
        syncDirectory(this.#folder);
      }
      this.#mode = plan.mode;
    } catch { throw new Error("Could not delete the payment recovery file"); }
  }

  save(data: Pending): void {
    const policy = this.#access("check");
    requireValid(policy.ready);
    if (!policy.write) return;
    const key = randomBytes(32);
    try {
      this.#checkKeyring();
      const { transfers, checkouts } = validate(data, this.owner);
      const wrapped = keyringBytes(this.keyring.encryptString(key.toString("base64")));
      requireValid(this.keyring.decryptString(wrapped) === key.toString("base64"));
      const rows: Row[] = [];
      const records = [...transfers, ...checkouts];
      const plan = retention("index", records.map(row => row.createdAt));
      for (const i of plan.live) {
        const row = records[i];
        const expires = plan.expires[i];
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", key, iv);
        cipher.setAAD(Buffer.from(this.#scope + expires));
        const body = Buffer.concat([cipher.update(JSON.stringify(row)), cipher.final()]);
        rows.push({ expires, sealed: Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64") });
      }
      checkDirectory(this.#folder, true);
      replace(this.#folder, this.#path, { version: 1, key: wrapped.toString("base64"), rows });
    } catch {
      this.#mode = this.#access("failure").mode;
      throw new Error(invalid);
    } finally { key.fill(0); }
  }
}
