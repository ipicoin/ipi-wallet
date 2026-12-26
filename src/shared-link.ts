import { bech32 } from "@scure/base";
import { IPI_CHAIN_ID, IPI_NETWORK_NAME } from "../electron/ipi-network";

const scheme = "ipi-vault:";
const parameters = `?chain=${IPI_CHAIN_ID}&version=2`;

function vaultAddress(value: string): string {
  const decoded = bech32.decodeUnsafe(value, 90);
  if (decoded?.prefix !== "ipi" || value !== value.toLowerCase() ||
      bech32.fromWordsUnsafe(decoded.words)?.length !== 32) {
    throw new Error(`Enter an ${IPI_NETWORK_NAME} wallet address or a Vault V2 link.`);
  }
  return value;
}

// A public address hint only. The main process verifies the vault and card access.
export function sharedLink(vault: string): string {
  return scheme + vaultAddress(vault) + parameters;
}

export function parseSharedLink(input: string): string {
  // Match the exact wire format without URL normalization, extra fields or redirects.
  if (input.startsWith(scheme) && input.endsWith(parameters)) {
    return vaultAddress(input.slice(scheme.length, -parameters.length));
  }
  return vaultAddress(input);
}
