// Display and profile selection are shared with the renderer. The main process
// performs its own validation and always derives addresses from card keys.
import { COSMOS_NETWORKS, type CosmosId } from "./cosmos-networks.js";

export type NativeId = CosmosId | "xrp" | "tron" | "litecoin" | "dogecoin" | "dash";
export type NativeTarget = { native: NativeId; tag?: number; memo?: string };
export type NativeAddresses = Partial<Record<NativeId, string>>;
export type NativeCoin = {
  id: NativeId;
  profile: "ethereum" | "bitcoin";
  symbol: string;
  name: string;
  decimals: number;
  hint: string;
  cosmosChain?: string;
  instructions: string;
};

export const NATIVE_COINS: readonly Readonly<NativeCoin>[] = Object.freeze([
  { id: "xrp", profile: "ethereum", symbol: "XRP", name: "XRP Ledger", decimals: 6, hint: "r…",
    instructions: "Use a funded classic account. Check whether the recipient requires a destination tag." },
  { id: "tron", profile: "ethereum", symbol: "TRX", name: "TRON", decimals: 6, hint: "T…",
    instructions: "Send native TRX to an active personal account. Bandwidth costs may change before inclusion." },
  { id: "litecoin", profile: "ethereum", symbol: "LTC", name: "Litecoin", decimals: 8, hint: "ltc1q…",
    instructions: "Use native SegWit (ltc1q). One confirmed input must cover the amount and fee." },
  { id: "dogecoin", profile: "bitcoin", symbol: "DOGE", name: "Dogecoin", decimals: 8, hint: "D…",
    instructions: "Use a standard Dogecoin address starting with D. One confirmed input must cover the amount and fee." },
  { id: "dash", profile: "ethereum", symbol: "DASH", name: "Dash", decimals: 8, hint: "X…",
    instructions: "Use a standard Dash address starting with X. One confirmed regular input must cover the amount and fee." },
  ...COSMOS_NETWORKS.map(({ id, name, symbol, decimals, prefix, chainId }) => ({
    id, name, symbol, decimals, profile: "ethereum", hint: prefix + "1…", cosmosChain: chainId,
    instructions: "Send native " + symbol + " on " + chainId + " only. No IBC. Check whether the recipient requires a public memo.",
  })),
].map(row => Object.freeze(row as NativeCoin)));

export function nativeCoin(id: unknown): NativeCoin {
  const coin = NATIVE_COINS.find(row => row.id === id);
  if (!coin) throw new Error("Unsupported native payment network");
  return coin;
}

export function validMemo(value: unknown): value is string {
  return typeof value === "string" && /^[ -~]{1,128}$/.test(value) && value.trim() === value;
}

export function nativeTarget(raw: unknown): NativeTarget {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || !Object.hasOwn(raw, "native") ||
      !("native" in raw) || Object.keys(raw).some(key => key !== "native" && key !== "tag" && key !== "memo")) {
    throw new Error("Invalid native payment selection");
  }
  const { id, cosmosChain } = nativeCoin(raw.native);
  if ("memo" in raw) {
    if (!cosmosChain || !Object.hasOwn(raw, "memo") || "tag" in raw || !validMemo(raw.memo)) {
      throw new Error("Use a public memo of 1–128 printable ASCII characters without outer spaces.");
    }
    return { native: id, memo: raw.memo };
  }
  if (!("tag" in raw)) return { native: id };
  if (id !== "xrp" || !Object.hasOwn(raw, "tag") || typeof raw.tag !== "number" ||
      !Number.isSafeInteger(raw.tag) || raw.tag < 0 || raw.tag > 0xffffffff) {
    throw new Error("Invalid XRP destination tag");
  }
  return { native: id, tag: raw.tag };
}

export function parseTag(value: string): number | undefined {
  if (!value) return;
  if (!/^(0|[1-9][0-9]{0,9})$/.test(value) || Number(value) > 0xffffffff) {
    throw new Error("Enter an XRP destination tag from 0 to 4294967295, or leave it empty.");
  }
  return Number(value);
}
