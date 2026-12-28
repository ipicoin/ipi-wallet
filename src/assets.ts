import { NATIVE_COINS } from "../electron/native-coins";
import type { ReviewedCatalog } from "../electron/portfolio";
import type { AssetCatalog, EvmCurrency } from "../electron/evm-types";
import { formatUnits } from "./format";
import type { PortfolioEntry, ResolvedPortfolioEntry } from "./portfolio-accounts";

type CardNetwork = AssetCatalog["evm"][number];
export type Network = CardNetwork | AssetCatalog["watch"][number];
type Token = AssetCatalog["tokens"][number];
export type Choice = { network: Network; currency: string; input: string };
export type Snapshot = Choice & { amount: string; time: string };
// Bitcoin has a dedicated applet and balance API. It is never a watch target.
export const bitcoin = { id: "bitcoin", name: "Bitcoin", symbol: "BTC", decimals: 8, exampleHint: "bc1q…" };
export const key = (n: Network) => "chainId" in n ? "evm-" + n.chainId : n.id;
export const nativeFor = (network: Network) => "chainId" in network || network === bitcoin ? undefined
  : NATIVE_COINS.find(coin => coin.id === network.id);

export function tokensFor(catalog: AssetCatalog, network: CardNetwork) {
  return catalog.tokens.filter(t => t.chainId === network.chainId).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export type Filter = "all" | "preview" | "evm" | "watch";
export type Result = { network: Network; mode: "card" | "balance" | "watch"; token?: Token; rank: number };
export type PortfolioActions = {
  owner: string | null;
  profiles: Record<"ethereum" | "bitcoin", ChainAccountStatus>;
  connected: boolean;
  openCard: () => void;
  catalog: ReviewedCatalog;
  initial?: ResolvedPortfolioEntry;
  portfolio: PortfolioCallbacks;
};
type PortfolioCallbacks = {
  has: (entry: PortfolioEntry) => boolean;
  change: (entry: PortfolioEntry, add: boolean) => void;
  checked: (entry: PortfolioEntry, amount: string, time: string) => void;
  clearChecks: (entry?: PortfolioEntry) => void;
};

// Keep native account matches ahead of wrapped tokens (BTC vs WBTC) and
// chain IDs ahead of substring matches. A search never queries a provider.
export function networkResults(catalog: ReviewedCatalog, filter: Filter, query: string): Result[] {
  const term = query.trim().toLowerCase();
  const networks = [...catalog.evm.filter(n => n.chainId === 1), bitcoin, ...catalog.watch, ...catalog.evm.filter(n => n.chainId !== 1)];
  const results: Result[] = [];
  for (const network of networks) {
    const evm = "chainId" in network;
    const transfers = catalog.transfers.includes(key(network));
    if ((filter === "preview" && !transfers) || (filter === "evm" && !evm) ||
      (filter === "watch" && (evm || network === bitcoin))) continue;
    const mode = filter === "watch" ? "watch" : transfers ? "card" : evm ? "balance" : "watch";
    const labels = [network.name, network.symbol, evm ? String(network.chainId) : network.id].map(v => v.toLowerCase());
    const cosmosChain = nativeFor(network)?.cosmosChain;
    if (cosmosChain) labels.push(cosmosChain.toLowerCase());
    const exact = !!term && labels.includes(term);
    const match = labels.some(value => value.includes(term));
    const tokens = term && evm && !exact ? tokensFor(catalog, network) : [];
    const exactToken = tokens.find(t => t.symbol.toLowerCase() === term || t.contract.toLowerCase() === term);
    const token = exactToken ?? (match ? undefined : tokens.find(t => t.symbol.toLowerCase().includes(term)));
    if (!match && !token) continue;
    const rank = (exact ? 0 : exactToken ? 3 : match ? 6 : 9) + (mode === "card" ? 0 : mode === "balance" ? 1 : 2);
    results.push({ network, mode, token, rank });
  }
  return results.sort((a, b) => a.rank - b.rank);
}

export function currency(network: CardNetwork, token?: Token): EvmCurrency {
  return {
    name: network.name, chainId: network.chainId, nativeSymbol: network.symbol,
    contract: token?.contract ?? null, symbol: token?.symbol ?? network.symbol, decimals: token?.decimals ?? 18,
  };
}

export async function readAsset(owner: string, choice: Choice, raw: string, address?: string | null) {
  const { network, currency } = choice;
  const api = window.ipiDesktop.assets;
  const card = currency !== "watch" && nativeFor(network);
  const custom = currency === "custom";
  let amount: string;
  let reference: string;
  let target: PortfolioEntry | undefined;
  if ("chainId" in network) {
    if (!address) throw new Error("Ethereum profile unavailable");
    const contract = custom ? raw : currency === "native" ? null : currency;
    const row = await api.evmBalance(owner, address, { chainId: network.chainId, contract });
    if (row.address !== address || row.chainId !== network.chainId ||
        row.contract?.toLowerCase() !== contract?.toLowerCase()) throw new Error("Unexpected asset response");
    amount = formatUnits(row.balance, row.decimals, row.symbol) + (row.known ? "" : " · Unverified token");
    reference = row.contract ?? "";
    target = { networkKey: key(network), contract: row.contract ?? undefined };
    if (custom && !row.known) target.customSymbol = row.symbol;
  } else if (network === bitcoin) {
    if (!address) throw new Error("Bitcoin profile unavailable");
    const row = await window.ipiDesktop.getChainBalance("bitcoin", address);
    if (row.chain !== "bitcoin" || row.address !== address) throw new Error("Unexpected Bitcoin response");
    amount = formatUnits(row.amount, bitcoin.decimals, bitcoin.symbol);
    reference = row.address;
  } else {
    const row = await api.watchBalance(owner, network.id, raw);
    if (row.id !== network.id || (card && row.address !== address)) throw new Error("Unexpected network response");
    amount = formatUnits(row.balance, network.decimals, network.symbol);
    reference = row.address;
    if (card) target = { networkKey: card.id };
  }
  return { amount, reference, target };
}
