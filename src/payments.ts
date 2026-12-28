import type { EvmCurrency } from "../electron/evm-types";
import { nativeCoin, validMemo, type NativeCoin } from "../electron/native-coins";
import type { MainnetReview, MainnetResult, PaymentTarget } from "../electron/mainnet-types";
import { formatUnits } from "./format";

const ethereum: EvmCurrency = {
  chainId: 1, name: "Ethereum", nativeSymbol: "ETH", contract: null, symbol: "ETH", decimals: 18,
};
type MainnetProfile = Pick<ChainAccountStatus, "chain" | "address">;

export type Selection = EvmCurrency | NativeCoin;

function selectedAsset(chain: MainnetReview["chain"], selected?: Selection) {
  const coin = selected && "id" in selected ? selected : undefined;
  const evm = !coin && chain === "ethereum" ? selected && "chainId" in selected ? selected : ethereum : undefined;
  const symbol = coin?.symbol ?? evm?.symbol ?? "BTC";
  const decimals = coin?.decimals ?? evm?.decimals ?? 8;
  const name = coin ? coin.name + " Mainnet" : evm ? `${evm.name} Mainnet · Chain ID ${evm.chainId}` : "Bitcoin Mainnet";
  return { coin, evm, symbol, decimals, name };
}

export function selector(asset?: Selection, tag?: number, memo?: string): [PaymentTarget?] {
  if (!asset) return [];
  if ("id" in asset && memo !== undefined) return [{ native: asset.id, memo }];
  if ("id" in asset) return [tag === undefined ? { native: asset.id } : { native: asset.id, tag }];
  return [{ chainId: asset.chainId, contract: asset.contract }];
}

export function mainnetPanel(chain: MainnetReview["chain"], asset?: Selection) {
  const { coin, name, evm, symbol } = selectedAsset(chain, asset);
  return {
    name, symbol, contract: evm?.contract, submit: `Review ${symbol} transfer`,
    instructions: coin ? coin.instructions : evm
      ? `Send ${symbol} to an ordinary account on this network. Fees are paid in ${evm.nativeSymbol}.`
      : "One confirmed input. Use a native SegWit bc1q recipient. Change returns to this card.",
    hint: coin?.hint ?? (evm ? "0x…" : "bc1q…"),
    tag: coin?.id === "xrp", memo: !!coin?.cosmosChain,
  };
}

export function matchesSelection(row: MainnetReview, profile: MainnetProfile, selected?: Selection): boolean {
  if (!profile.address || row.chain !== profile.chain || row.sender !== profile.address) return false;
  if (selected && "id" in selected) {
    return selected.profile === row.chain && row.coin?.native === selected.id && !row.asset &&
      (selected.id === "xrp" || row.coin.tag === undefined) &&
      (row.coin.memo === undefined || (!!selected.cosmosChain && validMemo(row.coin.memo)));
  }
  if (row.coin) return false;
  if (row.chain === "bitcoin") return selected === undefined && row.asset === undefined;
  if (row.asset === undefined) return selected === undefined;
  const expected = selected ?? ethereum;
  const asset = row.asset;
  return asset.chainId === expected.chainId && asset.contract === expected.contract &&
    asset.symbol === expected.symbol && asset.decimals === expected.decimals &&
    asset.nativeSymbol === expected.nativeSymbol && asset.name === expected.name;
}

export function mainnetReview(
  review: MainnetReview, profile: MainnetProfile, recipient: string, amount: string, selected?: Selection, tag?: number, memo?: string,
) {
  const { coin, name, symbol, decimals, evm } = selectedAsset(profile.chain, selected);
  const [whole, fraction = ""] = amount.split(".");
  const sameRecipient = evm ? review.recipient.toLowerCase() === recipient.toLowerCase() : review.recipient === recipient;
  if (!matchesSelection(review, profile, selected) || review.coin?.tag !== tag || review.coin?.memo !== memo || !sameRecipient || !/^\d+(?:\.\d+)?$/.test(amount) ||
      fraction.length > decimals || BigInt(whole + fraction.padEnd(decimals, "0")).toString() !== review.amount ||
      BigInt(review.amount) <= 0n || BigInt(review.fee) <= 0n ||
      review.total !== (BigInt(review.fee) + (evm?.contract ? 0n : BigInt(review.amount))).toString()) {
    throw new Error("The review does not match this transfer. Check the details and try again.");
  }
  const expiry = Date.parse(review.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= Date.now()) throw new Error("Review expired. Verify the request again.");
  const native = (units: string) => formatUnits(units, evm ? 18 : decimals, evm?.nativeSymbol ?? symbol);
  return {
    review, symbol, name, coin, contract: evm?.contract,
    amount: formatUnits(review.amount, decimals, symbol), fee: native(review.fee), total: native(review.total),
  };
}

export function mainnetReceipt(row: MainnetResult) {
  const { name, coin, evm, decimals, symbol } = selectedAsset(row.chain, row.coin ? nativeCoin(row.coin.native) : row.asset);
  return { row, name, coin, contract: evm?.contract, amount: formatUnits(row.amount, decimals, symbol) };
}
