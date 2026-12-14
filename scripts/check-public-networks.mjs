// Optional public metadata probe. Never load a card, holder address or credential.
import { setTimeout as pause } from "node:timers/promises";
import { TOKEN_PRESETS } from "../dist-electron/erc20.js";
import { EVM_NETWORKS } from "../dist-electron/evm-networks.js";
import { checkedRpc } from "../dist-electron/evm-rpc.js";
import { evmFees, supportsTransfers } from "../dist-electron/evm-fees.js";

if (process.env.IPI_ETHEREUM_MAINNET_RPC) throw new Error("Use only the bundled public endpoints for this probe");
let networks = 0, tokens = 0, quotes = 0;
async function inspect(network) {
  const { chainId, name } = network;
  const rpc = await checkedRpc(network);
  networks++;
  if (supportsTransfers(chainId)) {
    try {
      await evmFees(chainId, rpc);
      quotes++;
    } catch (error) { console.error(name, "fee quote", error.message); }
  }
  for (const token of TOKEN_PRESETS.filter(item => item.chainId === chainId)) {
    await pause(350);
    try {
      const row = await rpc("eth_call", [{ to: token.contract, data: "0x313ce567" }, "latest"]);
      if (typeof row !== "string" || !/^0x[\da-fA-F]{64}$/.test(row) || BigInt(row) !== BigInt(token.decimals)) {
        throw new Error("Unexpected decimals() response");
      }
      tokens++;
    } catch (error) { console.error(name, token.symbol, token.contract, error.message); }
  }
}

for (let at = 0; at < EVM_NETWORKS.length; at += 6) {
  await Promise.all(EVM_NETWORKS.slice(at, at + 6).map(network =>
    inspect(network).catch(error => console.error(network.name, error.message))));
}
const total = EVM_NETWORKS.length;
const supported = EVM_NETWORKS.filter(network => supportsTransfers(network.chainId)).length;
console.log("Public network IDs", networks, "/", total, "fee quotes", quotes, "/", supported,
  "contract decimals", tokens, "/", TOKEN_PRESETS.length);
if (networks !== total || tokens !== TOKEN_PRESETS.length || quotes !== supported) process.exitCode = 1;
