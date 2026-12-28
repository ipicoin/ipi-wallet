export type EvmTarget = { chainId: number; contract: string | null };
export type EvmCurrency = EvmTarget & {
  name: string;
  nativeSymbol: string;
  symbol: string;
  decimals: number;
};

export type AssetCatalog = {
  evm: { name: string; chainId: number; symbol: string; transfers: boolean }[];
  tokens: { chainId: number; contract: string; symbol: string; decimals: number }[];
  watch: { id: string; name: string; symbol: string; decimals: number; exampleHint: string }[];
};

export type EvmBalance = EvmCurrency & { address: string; balance: string; known: boolean };
export type ObservedBalance = { id: string; address: string; balance: string };

export type SolanaToken = { mint: string; program: "SPL" | "Token-2022"; decimals: number; balance: string };
export type NftPage = { owner: string; chainId: string; collection: string; tokens: string[]; next: string | null };

export interface AssetsBridge {
  catalog(): Promise<import("./portfolio.js").ReviewedCatalog>;
  nfts(owner: string, startAfter?: string): Promise<NftPage | null>;
  nativeAddresses(owner: string, ids?: string[]): Promise<import("./native-coins.js").NativeAddresses>;
  evmBalance(owner: string, address: string, target: EvmTarget): Promise<EvmBalance>;
  copyNative(owner: string, id: string, address: string): Promise<void>;
  solanaTokens(owner: string, address: string): Promise<SolanaToken[]>;
  watchBalance(owner: string, id: string, address: string): Promise<ObservedBalance>;
}
