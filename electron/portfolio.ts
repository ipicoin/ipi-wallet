import { decide } from "@ipi/rom";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { getAddress } from "ethers/address";
import type { SessionChainStatus } from "./wallet-session.js";
import type { AssetCatalog } from "./evm-types.js";
import { NATIVE_COINS } from "./native-coins.js";

export type PortfolioEntry = { networkKey: string; contract?: string; customSymbol?: string };
export type ResolvedPortfolioEntry = {
  entry: PortfolioEntry; network: string; name: string; symbol: string; custom: boolean; existing?: true;
};
export type PortfolioRequest =
  | { operation: "read" | "export" }
  | { operation: "add" | "remove"; entry: PortfolioEntry }
  | { operation: "preview" | "merge"; text: string };
export type PortfolioResult = { entries: PortfolioEntry[]; accounts: ResolvedPortfolioEntry[]; file?: string };
export type PortfolioBridge = (owner: string, raw: string | null, request: PortfolioRequest) => Promise<PortfolioResult>;
type Decision = { selected: number[]; visible: number[]; existing: number[]; custom: number[]; issue: string | null };
type Catalog = {
  evm: readonly Pick<AssetCatalog["evm"][number], "chainId" | "name" | "symbol">[];
  watch: readonly AssetCatalog["watch"][number][];
  tokens: readonly AssetCatalog["tokens"][number][];
};

type Access = { ready: boolean; transfers: string[]; base: string[] };
export type ReviewedCatalog = AssetCatalog & Omit<Access, "ready"> & {
  reviews: Record<SessionChainStatus["chain"], boolean>;
};
const empty: Access = { ready: false, transfers: [], base: [] };
const native = NATIVE_COINS.map(n => n.id);
const tokenId = (token: Catalog["tokens"][number]) => "evm-" + token.chainId + ":" + token.contract.toLowerCase();

// Both the picker and a fresh main-process review use this decision. Never send
// the reader name, key material, address, salt or credentials across the pipe.
export function supportsReview(p: SessionChainStatus, reader: string):
    p is SessionChainStatus & { address: string; publicKey: string; credentialSalt: string } {
  return decide("wallet-asset-access", empty, "profile", {
    chain: p.chain, profile: p.profile, same_reader: reader === p.reader,
    installed: p.installed, initialized: p.initialized, public_key: !!p.publicKey, address: !!p.address,
    salt: !!p.credentialSalt, supported: p.security.supported, recovery: p.security.recoverySupported, blocked: p.security.state === "blocked",
  }).ready;
}

export function assetCatalog(catalog: AssetCatalog, reader = "", ethereum?: SessionChainStatus | null,
    bitcoin?: SessionChainStatus | null): ReviewedCatalog {
  const { base, transfers } = decide("wallet-asset-access", empty, "catalogue", {
    enabled: catalog.evm.filter(n => n.transfers).map(n => "evm-" + n.chainId), native,
    watch: catalog.watch.map(n => n.id), presets: catalog.tokens.map(tokenId),
  });
  return { ...catalog, base, transfers, reviews: {
    ethereum: !!ethereum && supportsReview(ethereum, reader), bitcoin: !!bitcoin && supportsReview(bitcoin, reader),
  } };
}

const format = "ipi-wallet-portfolio";
const version = 1;
const id = (entry: PortfolioEntry | null) => entry ? entry.networkKey + (entry.contract ? ":" + entry.contract : "") : "";

// Validate the wire shape and checksum before folding case. Only asset IDs cross
// the pipe. A display hint can never come from a backup or override a preset.
function project(raw: unknown, fromFile = false): PortfolioEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.hasOwn(raw, "networkKey") ||
    !("networkKey" in raw) || typeof raw.networkKey !== "string" || !/^[a-z0-9-]{1,32}$/i.test(raw.networkKey) ||
    Object.keys(raw).some(k => k !== "networkKey" && k !== "contract" && (fromFile || k !== "customSymbol"))) return null;
  const entry: PortfolioEntry = { networkKey: raw.networkKey.toLowerCase() };
  if (!("contract" in raw) || raw.contract === undefined) return entry;
  if (!Object.hasOwn(raw, "contract") || typeof raw.contract !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(raw.contract)) return null;
  try { getAddress(raw.contract); } catch { return null; }
  entry.contract = raw.contract.toLowerCase();
  if (!fromFile && Object.hasOwn(raw, "customSymbol") && "customSymbol" in raw && typeof raw.customSymbol === "string" &&
    /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/.test(raw.customSymbol)) entry.customSymbol = raw.customSymbol;
  return entry;
}

function localRows(raw: string | null) {
  if (!raw || typeof raw !== "string" || raw.length > 2048 * 160) return [];
  let rows: unknown;
  try { rows = JSON.parse(raw); } catch { return []; }
  return Array.isArray(rows) ? rows.slice(0, 2049).map(row => project(row)) : [];
}

function backup(text: string) {
  if (typeof text !== "string" || text.length > 262144 || utf8ToBytes(text).length > 262144) {
    throw new Error("Account list file is too large");
  }
  let file: unknown;
  try { file = JSON.parse(text); } catch { throw new Error("Invalid account list file"); }
  if (!file || typeof file !== "object" || Array.isArray(file) || Object.keys(file).length !== 4 ||
      !("format" in file) || !("version" in file) || !("ownerHash" in file) || !("entries" in file) || !Array.isArray(file.entries)) {
    throw new Error("Unsupported account list file");
  }
  return { format: file.format, version: file.version, hash: file.ownerHash,
    rows: file.entries.slice(0, 2049).map(row => project(row, true)) };
}

export function portfolio(owner: string, raw: string | null, request: PortfolioRequest, catalog: Catalog, checked: string | null = null): PortfolioResult {
  if (!owner || !owner.trim()) throw new Error("Open an IPI account first");
  // This domain-separated public fingerprint detects mistakes, never authenticity.
  const ownerHash = bytesToHex(sha256(utf8ToBytes(format + "-v1:" + owner.toLowerCase())));
  const { operation } = request;
  if (!["read", "add", "remove", "export", "preview", "merge"].includes(operation)) throw new Error("Unknown portfolio operation");
  const local = localRows(raw);
  const file = operation === "preview" || operation === "merge" ? backup(request.text) : null;
  const incoming = operation === "add" || operation === "remove" ? [project(request.entry)] : file?.rows ?? [];
  const networks = new Map<string, { name: string; symbol: string }>([
    ...catalog.evm.map(n => ["evm-" + n.chainId, n] as const),
    ...catalog.watch.map(n => [n.id, n] as const),
  ]);
  const presets = new Map(catalog.tokens.map(token => [tokenId(token), token]));
  const result = decide<Decision>("wallet-portfolios", { selected: [], visible: [], custom: [], existing: [], issue: null },
    "review", { operation, local: local.map(id), incoming: incoming.map(id), checked,
      native, networks: [...networks.keys()], presets: [...presets.keys()],
      same_card: file?.hash === ownerHash, format: typeof file?.format === "string" && /^[a-z-]{1,32}$/.test(file.format) ? file.format : "",
      version: typeof file?.version === "number" && Number.isSafeInteger(file.version) && file.version > 0 ? file.version : 0 });
  if (result.issue) throw new Error(result.issue);
  const rows = local.concat(incoming);
  const entries = result.selected.map(i => rows[i]!);
  if (operation === "export") return { entries, accounts: [], file: JSON.stringify({ format, version, ownerHash,
    entries: entries.map(({ networkKey, contract }) => ({ networkKey, contract })) }) };
  const existing = new Set(result.existing);
  const custom = new Set(result.custom);
  const accounts = result.visible.map((i): ResolvedPortfolioEntry => {
    const entry = rows[i]!;
    const { networkKey, contract } = entry;
    const { name, symbol } = networks.get(networkKey)!;
    const base = { entry, name, symbol, network: name, custom: custom.has(i), ...(existing.has(i) && { existing: true as const }) };
    if (!contract) return base;
    if (base.custom) return { ...base, name: contract.slice(0, 8) + "…" + contract.slice(-6), symbol: entry.customSymbol ?? "ERC-20" };
    const token = presets.get(id(entry))!;
    return { ...base, entry: { networkKey, contract: token.contract }, name: token.symbol, symbol: token.symbol };
  });
  return { entries, accounts };
}
