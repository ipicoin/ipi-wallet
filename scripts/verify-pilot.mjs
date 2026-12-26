// Read-only R1 Finance preflight. Use the same built validators as the desktop.
// The tunnel operator remains trusted for the chain state returned by REST.
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

const chainId = "ipi-r1-finance-37905100-1";
const rest = "http://127.0.0.1:11317";
const objects = "ipi14hj2tavq8fpesdwxxcu44rty3hh90vhujrvcmstl4zr3txmfvw9sccv9tz";
const wasm = "/cosmwasm/wasm/v1";
const template = fileURLToPath(new URL("../protocol/shared-deployment.example.json", import.meta.url));

function publicAccess(info) {
  const grant = info.instantiate_permission;
  return !("instantiatePermission" in info) && ["Everybody", "ACCESS_TYPE_EVERYBODY"].includes(grant?.permission) &&
    Object.keys(grant).every(key => key === "permission" || key === "addresses") &&
    (grant.addresses === undefined || (Array.isArray(grant.addresses) && grant.addresses.length === 0));
}

async function discover(get, release, evidence, { base64 }, { uint }) {
  const cursors = new Set();
  const matches = [];
  let previous = 0n;
  let key = "";
  for (let page = 1; page <= 32; page++) {
    const params = new URLSearchParams({ "pagination.limit": "100" });
    if (key) params.set("pagination.key", key);
    const { code_infos: rows, pagination } = await get(wasm + "/code?" + params, 256 * 1024);
    if (!Array.isArray(rows) || rows.length > 100 || !pagination || !Object.hasOwn(pagination, "next_key")) throw new Error();
    for (const row of rows) {
      const id = uint(row.code_id);
      if (BigInt(id) <= previous || "id" in row || "codeId" in row || "dataHash" in row) throw new Error();
      previous = BigInt(id);
      const hash = row.data_hash;
      const digest = typeof hash === "string" && /^[0-9a-f]{64}$/i.test(hash) ? hash.toLowerCase() : base64(hash).toString("hex");
      if (digest.length !== 64) throw new Error();
      if (digest === release.vault) matches.push(row);
      evidence.codes++;
    }
    evidence.pages = page;
    key = pagination.next_key;
    if (key === null || key === "") return matches;
    if (!rows.length || cursors.has(key) || base64(key).length > 128) throw new Error();
    cursors.add(key);
  }
  throw new Error();
}

export async function pilotPreflight() {
  const evidence = { chainId, rest, synced: false, height: null, pages: 0, codes: 0 };
  const fail = blocker => ({ ok: false, evidence, blockers: [blocker], candidate: null });
  if ((process.env.IPI_REST_ENDPOINT ?? rest) !== rest || process.env.NODE_USE_ENV_PROXY === "1" ||
      process.execArgv.includes("--use-env-proxy") || process.env.NODE_OPTIONS?.includes("--use-env-proxy")) {
    return fail("Use only the trusted R1 Finance loopback tunnel, without a proxy or alternate endpoint.");
  }
  let stage = "Build Wallet with npm run build:electron and check its release pins.";
  try {
    const { financeHeight } = await import("../dist-electron/finance-node.js");
    const { sharedRelease } = await import("../dist-electron/shared-release.js");
    const nft = await import("../dist-electron/nft-inventory.js");
    const shared = await import("../dist-electron/shared-network.js");
    const digital = nft.financeDigital;
    const example = await nft.readManifest(template, null);
    const physical = nft.deployment({ ...example.physical, chainId, rest });
    if (digital.chainId !== chainId || digital.rest !== rest || !isDeepStrictEqual(nft.deployment(example), digital) ||
        example.vaultWasmSha256 !== sharedRelease.vault || physical.wasmSha256 !== sharedRelease.physical ||
        digital.wasmSha256 !== sharedRelease.digital || digital.codeId !== "2" ||
        physical.codeId !== "1" || physical.collection !== objects) return fail(stage);
    evidence.expectedVaultSha256 = sharedRelease.vault;

    stage = "The configured NFT deployment must match the pinned Finance Digital collection and loopback origin.";
    const supplied = await nft.readNftDeployment(process.env.IPI_WALLET_NFT_DEPLOYMENT, null);
    if (supplied && !isDeepStrictEqual(supplied, digital)) return fail(stage);

    stage = "Invalid shared profile. Check the absolute path, Finance tunnel and pinned collection identities.";
    const path = process.env.IPI_WALLET_SHARED_DEPLOYMENT;
    const profile = path === undefined ? null : await shared.readSharedProfile(path);
    if (profile && (!isDeepStrictEqual(profile.digital, digital) ||
        (profile.physical && !isDeepStrictEqual(profile.physical, physical)))) return fail(stage);
    evidence.sharedProfile = profile ? "pending" : "absent";

    stage = "The Finance tunnel or synchronized block could not be verified.";
    try {
      evidence.height = await financeHeight();
    } catch (error) {
      if (error.message === "Unexpected IPI network") return fail("The tunnel reported a different network.");
      if (error.message === "IPI R1 Finance node is not synchronized") return fail("The Finance node is still syncing.");
      if (error.message === "Invalid IPI R1 Finance block") return fail("Invalid latest Finance block or chain ID.");
      return fail(stage);
    }
    evidence.synced = true;
    const { get, query } = nft.nftRest(digital);

    stage = "IPI Digital instance, code or collection identity failed verification.";
    await nft.verifyDigital(digital, { get, query });
    evidence.digital = digital;

    stage = "IPI Objects instance, code or V2 proof protocol failed verification.";
    nft.verifyInstance(await get(wasm + "/contract/" + physical.collection), physical);
    nft.verifyCode(await get(wasm + "/code/" + physical.codeId, 4 * 1024 * 1024), physical);
    const protocol = await query({ protocol: {} }, physical.collection);
    if (protocol.chain_id !== chainId || protocol.proof_protocol !== "ipi-nft-chip-v2" ||
        protocol.version !== "0.2.0" || protocol.contract !== "crates.io:ipi-nft") return fail(stage);
    evidence.physical = physical;

    stage = "Cannot complete the bounded Wasm code scan. Check pagination, response sizes and tunnel availability.";
    const matches = await discover(get, sharedRelease, evidence, nft, shared);
    evidence.matchingCodeIds = matches.map(row => row.code_id);
    if (!matches.length) return fail("No uploaded code matches the pinned Card Vault V2 digest.");
    if (matches.length !== 1) return fail("Multiple code IDs match the pinned Card Vault V2 digest. No ID selected.");
    const codeId = matches[0].code_id;
    if (codeId === physical.codeId || codeId === digital.codeId) return fail("Vault code ID conflicts with a pinned NFT collection.");
    if (profile && profile.codeId !== codeId) return fail("Configured Vault code ID differs from the unique uploaded match.");

    stage = "Vault V2 code bytes or stored checksum differ from the release pin.";
    const code = await get(wasm + "/code/" + codeId, 4 * 1024 * 1024);
    nft.verifyCode(code, { codeId, wasmSha256: sharedRelease.vault });
    if ("id" in code.code_info || "codeId" in code.code_info || "dataHash" in code.code_info) return fail(stage);
    evidence.vaultCodeVerified = true;
    if (!publicAccess(matches[0]) || !publicAccess(code.code_info)) {
      return fail("Vault V2 public instantiation permission was not confirmed in both code responses.");
    }
    evidence.instantiatePermission = "Everybody";
    if (profile?.vault) {
      stage = "The configured Vault V2 instance, immutable code, member count or collection settings failed verification.";
      evidence.members = await new shared.SharedNetwork(profile, () => {}).verifyVault(profile.vault);
    }
    if (profile) evidence.sharedProfile = "verified";
    const candidate = {
      ...digital, physical: profile?.physical === null ? null : {
        collection: physical.collection, codeId: physical.codeId, wasmSha256: physical.wasmSha256,
      },
      vaultCodeId: codeId, vaultWasmSha256: sharedRelease.vault, vault: profile?.vault ?? null,
    };
    return { ok: true, evidence, blockers: [], candidate };
  } catch {
    // Do not echo arbitrary REST bodies, file paths or environment values.
    return fail(stage);
  }
}

if (import.meta.main || process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = await pilotPreflight();
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 1;
}
