// Read-only preflight. Never contacts a card or submits transactions.
import { readSharedProfile, SharedNetwork } from "../dist-electron/shared-network.js";

const path = process.env.IPI_WALLET_SHARED_DEPLOYMENT;
if (!path) throw new Error("Set IPI_WALLET_SHARED_DEPLOYMENT to an absolute path. See docs/SHARED-WALLET.md.");
const profile = await readSharedProfile(path);
const network = new SharedNetwork(profile, () => {});
const height = await network.verify();
const members = profile.vault ? await network.verifyVault(profile.vault) : null;
console.log(JSON.stringify({
  chainId: profile.digital.chainId, height, verifiedCode: profile.codeId, wasmSha256: profile.wasmSha256,
  digital: profile.digital.collection, physical: profile.physical?.collection ?? null, vault: profile.vault, members,
}, null, 2));
