import { IPI_CHAIN_ID, ipiRestOrigin } from "./ipi-network.js";
import { ENDPOINTS } from "./config.js";
import { sharedRelease } from "./shared-release.js";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { bech32 } from "@scure/base";
import { validateIpiAddress } from "./addresses.js";
import { verifyContractInfo } from "./contract-info.js";
import type { NftPage } from "./evm-types.js";

const PAGE_SIZE = 8;
const MANIFEST_LIMIT = 8192;
export type Deployment = Readonly<{ chainId: string; rest: string; collection: string; codeId: string; wasmSha256: string }>;

export function record(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid NFT response");
  return raw as Record<string, unknown>;
}

function decode(bytes: Uint8Array): Record<string, unknown> {
  return record(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)));
}

export function base64(value: unknown): Buffer {
  if (typeof value !== "string" || !value) throw new Error("Missing NFT data");
  const bytes = Buffer.from(value, "base64");
  if (bytes.toString("base64") !== value) throw new Error("Invalid NFT data");
  return bytes;
}

export function deployment(raw: unknown): Deployment {
  const { chainId, collection, rest, codeId, wasmSha256 } = record(raw);
  if (chainId !== IPI_CHAIN_ID || typeof collection !== "string" || validateIpiAddress(collection) !== collection ||
      bech32.decodeToBytes(collection).bytes.length !== 32 ||
      typeof codeId !== "string" || !/^[1-9][0-9]{0,19}$/.test(codeId) || BigInt(codeId) > 18446744073709551615n ||
      typeof wasmSha256 !== "string" || !/^[a-f0-9]{64}$/.test(wasmSha256) || typeof rest !== "string") {
    throw new Error("Invalid digital NFT deployment");
  }
  return Object.freeze({ chainId, collection, rest: ipiRestOrigin(rest), codeId, wasmSha256 });
}

// R1 Digital is also the default when the packaged app has no separate manifest.
export const financeDigital = deployment({
  chainId: IPI_CHAIN_ID, rest: ENDPOINTS.rest, codeId: "2", wasmSha256: sharedRelease.digital,
  collection: "ipi1nc5tatafv6eyq7llkr2gv50ff9e22mnf70qgjlv737ktmt4eswrq5df8fy",
});

// Only the main process chooses this file. Never follow a path supplied by a renderer or a token.
export async function readNftDeployment(override: string | undefined, fallback: string | null): Promise<Deployment | null> {
  const raw = await readManifest(override, fallback);
  return raw && deployment(raw);
}

export async function readManifest(override: string | undefined, fallback: string | null) {
  const path = override ?? fallback;
  if (path === null) return null;
  if (!isAbsolute(path)) throw new Error("Use an absolute NFT deployment path");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(error => {
    if (override === undefined && error.code === "ENOENT") return null;
    throw new Error("Cannot open the NFT deployment");
  });
  if (!file) return null;
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MANIFEST_LIMIT) throw new Error("Invalid NFT deployment file");
    const buffer = Buffer.alloc(MANIFEST_LIMIT + 1);
    const { bytesRead } = await file.read(buffer);
    if (bytesRead !== stat.size) throw new Error("NFT deployment file changed");
    return decode(buffer.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}

export function tokenId(value: unknown): string {
  if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(value)) throw new Error("Invalid NFT token ID");
  return value;
}

export class MissingResource extends Error {}

export async function boundedJson(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  try {
    if (!response.ok || !reader || Number(response.headers.get("content-length")) > maxBytes) {
      throw new Error("NFT query failed (HTTP " + response.status + ")");
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw new Error("NFT response too large");
      chunks.push(value);
    }
    return decode(Buffer.concat(chunks, size));
  } finally { await reader?.cancel(); }
}

export function nftRest(d: Deployment) {
  const signal = AbortSignal.timeout(12_000);
  async function get(path: string, maxBytes = 128 * 1024, deadline?: AbortSignal) {
    const response = await fetch(d.rest + path, {
      signal: deadline ? AbortSignal.any([signal, deadline]) : signal,
      redirect: "error", credentials: "omit", cache: "no-store",
    });
    if (response.status === 404) {
      await response.body?.cancel();
      throw new MissingResource("Resource not indexed");
    }
    return boundedJson(response, maxBytes);
  }

  async function query(message: unknown, address = d.collection) {
    const encoded = encodeURIComponent(Buffer.from(JSON.stringify(message)).toString("base64"));
    const { data } = await get(`/cosmwasm/wasm/v1/contract/${address}/smart/${encoded}`);
    return typeof data === "string" ? decode(base64(data)) : record(data);
  }

  return { get, query };
}

export function verifyInstance(info: Record<string, unknown>, d: Deployment) {
  verifyContractInfo(info, d.collection, d.codeId);
  if (!Object.hasOwn(record(info.contract_info), "admin")) throw new Error("Missing NFT administrator state");
}

export function verifyCode(code: Record<string, unknown>, d: Pick<Deployment, "codeId" | "wasmSha256">) {
  const codeInfo = record(code.code_info);
  const hash = codeInfo.data_hash;
  const checksum = typeof hash === "string" && /^[0-9a-f]{64}$/i.test(hash) ? hash.toLowerCase() : base64(hash).toString("hex");
  if (codeInfo.code_id !== d.codeId || checksum !== d.wasmSha256 ||
      createHash("sha256").update(base64(code.data)).digest("hex") !== d.wasmSha256) {
    throw new Error("NFT code mismatch");
  }
}

export async function verifyDigital(d: Deployment, { get, query }: ReturnType<typeof nftRest>) {
  const contract = `/cosmwasm/wasm/v1/contract/${d.collection}`;
  // Verify the deployment before sending the public card address to the node.
  const [node, info, code, collection] = await Promise.all([
    get("/cosmos/base/tendermint/v1beta1/node_info", 1024 * 1024), get(contract),
    get(`/cosmwasm/wasm/v1/code/${d.codeId}`, 4 * 1024 * 1024), query({ contract_info: {} }),
  ]);
  if (record(node.default_node_info).network !== d.chainId) throw new Error("NFT chain mismatch");
  verifyInstance(info, d);
  verifyCode(code, d);
  if (collection.name !== "IPI Digital" || collection.symbol !== "IPID") throw new Error("Unexpected NFT collection");
}

// Separate from payment network permissions. All requests are GETs to the pinned REST origin.
export async function nftPage(d: Deployment, owner: string, startAfter: unknown, requireSession: () => void): Promise<NftPage> {
  if (validateIpiAddress(owner) !== owner) throw new Error("Invalid NFT owner");
  const cursor = startAfter === undefined ? undefined : tokenId(startAfter);
  const rest = nftRest(d);
  await verifyDigital(d, rest);
  return ownedPage(d, owner, cursor, requireSession, rest.query);
}

export async function ownedPage(d: Deployment, owner: string, cursor: string | undefined, requireSession: () => void,
    query: (message: unknown) => Promise<Record<string, unknown>>): Promise<NftPage> {
  requireSession();
  const { tokens } = await query({ tokens: { owner, start_after: cursor, limit: PAGE_SIZE + 1 } });
  if (!Array.isArray(tokens) || tokens.length > PAGE_SIZE + 1) throw new Error("Invalid NFT page");
  const ids = tokens.map(tokenId);
  let previous = cursor ?? "";
  for (const id of ids) {
    if (id <= previous) throw new Error("Unexpected NFT ordering");
    previous = id;
  }
  requireSession();
  const displayed = ids.slice(0, PAGE_SIZE);
  await Promise.all(displayed.map(async id => {
    if ((await query({ owner_of: { token_id: id } })).owner !== owner) throw new Error("NFT ownership changed");
  }));
  requireSession();
  return { owner, chainId: d.chainId, collection: d.collection, tokens: displayed, next: ids.length > PAGE_SIZE ? displayed[PAGE_SIZE - 1] : null };
}
