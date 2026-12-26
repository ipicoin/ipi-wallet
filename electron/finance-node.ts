import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";

const base = ENDPOINTS.rest + "/cosmos/base/tendermint/v1beta1";

// Verify the same service that will receive the address and the signed bytes.
// The REST operator is trusted for state. These checks do not prove consensus.
export async function verifyFinanceNode() {
  const [info, sync] = await Promise.all([
    fetchJson(base + "/node_info") as Promise<{ default_node_info?: { network?: unknown } }>,
    fetchJson(base + "/syncing") as Promise<{ syncing?: unknown }>,
  ]);
  if (info?.default_node_info?.network !== CHAIN.cosmosChainId) throw new Error("Unexpected IPI network");
  if (sync?.syncing !== false) throw new Error("IPI R1 Finance node is not synchronized");
}

export async function financeHeight() {
  type Block = { header?: { chain_id?: unknown; height?: unknown } };
  const [, data] = await Promise.all([
    verifyFinanceNode(),
    fetchJson(base + "/blocks/latest") as Promise<{ sdk_block?: Block; block?: Block }>,
  ]);
  const header = (data?.sdk_block ?? data?.block)?.header;
  const height = header?.height;
  if (header?.chain_id !== CHAIN.cosmosChainId || typeof height !== "string" ||
      !/^[1-9]\d{0,15}$/.test(height) || !Number.isSafeInteger(Number(height))) {
    throw new Error("Invalid IPI R1 Finance block");
  }
  return Number(height);
}
