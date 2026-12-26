// Use the same read-only checks as Wallet. No account, reader or transaction is needed.
import { CHAIN, ENDPOINTS } from "../dist-electron/config.js";
import { financeHeight } from "../dist-electron/finance-node.js";
import { financeDigital, nftRest, readNftDeployment, verifyDigital } from "../dist-electron/nft-inventory.js";

const digital = await readNftDeployment(process.env.IPI_WALLET_NFT_DEPLOYMENT, null) ?? financeDigital;
const height = await financeHeight();
await verifyDigital(digital, nftRest(digital));
console.log(JSON.stringify({
  chainId: CHAIN.cosmosChainId, rest: ENDPOINTS.rest, height, synced: true,
  digital: { rest: digital.rest, collection: digital.collection, codeId: digital.codeId, wasmSha256: digital.wasmSha256 },
}, null, 2));
