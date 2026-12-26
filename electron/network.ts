import { IPI_REST_TUNNEL } from "./ipi-network.js";
import { ENDPOINTS, NETWORK_ORIGINS } from "./config.js";
import { EVM_NETWORKS } from "./evm-networks.js";
import { WATCH_ORIGINS } from "./watch-networks.js";

const approvedOrigins = new Set([
  "https://tron-rpc.publicnode.com",
  ...NETWORK_ORIGINS, ...WATCH_ORIGINS, ...EVM_NETWORKS.map(network => new URL(network.rpc).origin),
]);
const MAX_RESPONSE_BYTES = 1_048_576;

export async function fetchText(url: string, init?: RequestInit): Promise<string> {
  const requested = new URL(url);
  const tunnel = requested.origin === IPI_REST_TUNNEL && ENDPOINTS.rest === IPI_REST_TUNNEL;
  if (requested.username || requested.password || (!tunnel && requested.protocol !== "https:") || !approvedOrigins.has(requested.origin)) {
    throw new Error("Network request target is not approved");
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7_000);
  // The SDK can include two representations of the block and its transactions.
  const limit = requested.href === ENDPOINTS.rest + "/cosmos/base/tendermint/v1beta1/blocks/latest"
    ? 4 * MAX_RESPONSE_BYTES : MAX_RESPONSE_BYTES;
  try {
    const response = await fetch(requested, { ...init, redirect: "error", credentials: "omit", cache: "no-store", signal: controller.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const contentLength = Number(response.headers.get("content-length") ?? 0);
    if (contentLength > limit) throw new Error("Network response exceeded the safety limit");
    if (!response.body) throw new Error("Network response had no body");

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel();
        throw new Error("Network response exceeded the safety limit");
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), total).toString("utf8");
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchJson(url: string, init?: RequestInit): Promise<unknown> {
  const body = await fetchText(url, init);
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("Network endpoint returned malformed JSON");
  }
}
