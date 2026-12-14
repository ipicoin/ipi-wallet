import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sameTarget } from "./evm-assets.js";
import type { MainnetIdentity, PaymentTarget } from "./mainnet-types.js";
import { nativeCoin, type NativeId, type NativeTarget } from "./native-coins.js";
import { cosmosAddress, prepareCosmos } from "./native-cosmos.js";
import { prepareTron, tronAddress } from "./native-tron.js";
import { prepareUtxo, utxoAddress } from "./native-utxo.js";
import { prepareXrp, xrpAddress } from "./native-xrp.js";

export function isNative(target?: PaymentTarget): target is NativeTarget {
  return !!target && typeof target === "object" && "native" in target;
}

export function samePaymentTarget(a?: PaymentTarget, b?: PaymentTarget): boolean {
  if (isNative(a)) return isNative(b) && a.native === b.native && a.tag === b.tag && a.memo === b.memo;
  return !isNative(b) && sameTarget(a, b);
}

export function nativeAddress(id: NativeId, chain: MainnetIdentity["chain"], key: Uint8Array): string {
  if (nativeCoin(id).profile !== chain) throw new Error("Wrong card profile for this network");
  const compressed = secp256k1.Point.fromBytes(key).toBytes(true);
  if (id === "xrp") return xrpAddress(compressed);
  if (id === "tron") return tronAddress(compressed);
  if (id === "litecoin" || id === "dogecoin" || id === "dash") return utxoAddress(id, compressed);
  return cosmosAddress(id, compressed);
}

export function prepareNative(
  target: NativeTarget, sender: string, key: Uint8Array, recipient: unknown, amount: bigint,
) {
  switch (target.native) {
    case "xrp": return prepareXrp(sender, key, recipient, amount, target.tag);
    case "tron": return prepareTron(sender, key, recipient, amount);
    case "dash":
    case "litecoin":
    case "dogecoin": return prepareUtxo(target.native, sender, key, recipient, amount);
    default: return prepareCosmos(target.native, sender, key, recipient, amount, target.memo);
  }
}
