import { TOKEN_PRESETS, readToken, tokenContract } from "./erc20.js";
import { supportsTransfers } from "./evm-fees.js";
import { evmNetwork } from "./evm-networks.js";
import { checkedRpc, quantity } from "./evm-rpc.js";
import type { EvmBalance, EvmCurrency, EvmTarget } from "./evm-types.js";

export function evmTarget(raw: unknown): EvmTarget {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).length !== 2 ||
      !Object.hasOwn(raw, "contract") || !("contract" in raw) || !("chainId" in raw)) {
    throw new Error("Select an EVM network and asset");
  }
  const { chainId } = evmNetwork(raw.chainId);
  return { chainId, contract: raw.contract === null ? null : tokenContract(raw.contract) };
}

export function sameTarget(a?: EvmTarget, b?: EvmTarget): boolean {
  return (a?.chainId ?? 1) === (b?.chainId ?? 1) && (a?.contract ?? null) === (b?.contract ?? null);
}

// Signing always uses bundled decimals and network parameters. An arbitrary
// contract may supply a balance, never a signing policy or transaction data.
export function transferCurrency(target?: EvmTarget): EvmCurrency {
  const { chainId, contract } = target === undefined ? { chainId: 1, contract: null } : evmTarget(target);
  const { name, symbol: nativeSymbol } = evmNetwork(chainId);
  if (!supportsTransfers(chainId)) throw new Error("Balance checks only on this network");
  if (!contract) return { chainId, contract, name, nativeSymbol, symbol: nativeSymbol, decimals: 18 };
  const token = TOKEN_PRESETS.find(row => row.chainId === chainId && row.contract === contract);
  if (!token) throw new Error("Custom tokens are for balance checks only");
  return { chainId, contract, name, nativeSymbol, symbol: token.symbol, decimals: token.decimals };
}

export async function evmBalance(address: string, raw: unknown): Promise<EvmBalance> {
  const { chainId, contract } = evmTarget(raw);
  const network = evmNetwork(chainId);
  const rpc = await checkedRpc(network);
  const common = { address, chainId, name: network.name, nativeSymbol: network.symbol };
  if (contract) return { ...common, ...await readToken(chainId, address, contract, rpc) };
  const balance = quantity(await rpc("eth_getBalance", [address, "latest"])).toString();
  return { ...common, balance, contract, symbol: network.symbol, decimals: 18, known: true };
}
