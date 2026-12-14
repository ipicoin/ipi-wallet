import { fetchJson } from "./network.js";

export type EvmRpc = (method: string, params: unknown[]) => Promise<unknown>;
let rpcId = 0;

export function quantity(value: unknown): bigint {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) {
    throw new Error("Malformed EVM quantity");
  }
  return BigInt(value);
}

// Call only with a main-process network definition. No renderer-provided
// methods, transaction data or endpoints cross this boundary.
export async function checkedRpc(network: { chainId: number; rpc: string }): Promise<EvmRpc> {
  const { chainId, rpc } = network;
  const request: EvmRpc = async (method, params) => {
    const id = ++rpcId;
    const response = await fetchJson(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    if (!response || typeof response !== "object" || !("jsonrpc" in response) || response.jsonrpc !== "2.0"
        || !("id" in response) || response.id !== id || "error" in response || !("result" in response)) {
      throw new Error(`Invalid RPC response for ${method}`);
    }
    return response.result;
  };
  if (quantity(await request("eth_chainId", [])) !== BigInt(chainId)) {
    throw new Error(`Unexpected EVM network. Expected chain ${chainId}`);
  }
  return request;
}
