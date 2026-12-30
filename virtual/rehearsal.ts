import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ntagProof } from "../../ipi-nft-studio/electron/nft-sdk/core.js";
import type { Token } from "./api.js";
import { virtualNftProfile } from "./nft.js";
import { historyState, type Transfer } from "./transfer.js";

declare const __LAB_RUNNER_SHA256__: string;
const runtime = "359d90f8f3bc06793f634566b8c0f784b4ce50e1bf6a2f66dd0388dc6ba4f59f";
const wasm = "31c5713031532e33e5718107d03c2e44264058c98c9f2fd455464dcbe97d1d77";
async function digest(file: string) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

export function contractEnabled() { return Boolean(__LAB_RUNNER_SHA256__); }

// Only public, bounded documents enter the pinned native helper. In
// particular there is no renderer-controlled command or environment.
async function execute(input: string, vault: boolean): Promise<Record<string, unknown>> {
  const runner = join(__dirname, "ipi-lab-mint");
  if (!contractEnabled() || await digest(runner) !== __LAB_RUNNER_SHA256__ ||
      await digest(join(__dirname, "libwasmvm.so")) !== runtime) throw new Error("Unverified lab runner");
  const output = await new Promise<string>((resolve, reject) => {
    const child = execFile(runner, vault ? ["--vault"] : [], {
      timeout: 15000, maxBuffer: 65536, encoding: "utf8", env: { LANG: "C.UTF-8" },
    }, (err, stdout) => err ? reject(err) : resolve(stdout));
    child.stdin?.on("error", reject);
    child.stdin?.end(input);
  });
  const result = JSON.parse(output);
  if (result?.chainId !== virtualNftProfile.chainId || result?.wasmvm !== "2.3.7") throw new Error("Unexpected lab runtime");
  return result;
}

export async function runVault(input: string): Promise<unknown> {
  const result = await execute(input, true);
  if (result.wasmSha256 !== "c966b1b1eee91aa88e139df4200827b99c209a5c724dd2f0f2d11f4091b80649") {
    throw new Error("Unexpected Vault V2 code");
  }
  return result;
}

// Only the public mint message and signed transfers reach the fresh VM.
// The host and the contract must agree on both owner and action sequence.
export async function rehearse(mintJson: string, transfers: Transfer[]): Promise<Token["rehearsal"]> {
  if (!__LAB_RUNNER_SHA256__) return "disabled";
  try {
    const state = historyState(mintJson, transfers);
    const { mint } = JSON.parse(mintJson);
    const input = transfers.length ? JSON.stringify({ mint, transfers }, null, 2) + "\n" : mintJson;
    const result = await execute(input, false);
    const binding = {
      ...virtualNftProfile, tokenId: mint.token_id, tokenUri: mint.token_uri, metadataSha256: mint.metadata_sha256,
    };
    const expected = {
      ...binding, ...state, initialOwner: mint.owner, chipPublicKey: mint.chip_public_key, wasmSha256: wasm, wasmvm: "2.3.7",
      bindingSha256: Buffer.from(ntagProof.bindingHash(binding)).toString("hex"),
    };
    if (!Object.entries(expected).every(([key, value]) => result[key] === value)) return "failed";
    return "passed";
  } catch { return "failed"; }
}
