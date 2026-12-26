import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Vite copies public/ and Electron packages compiled trees independently of Git.
export function checkAssetPath(path) {
  if (/\.(?:ipicard|ipi|ipibackup|ipisync|ipivault)$|(?:^|\/)ipi-nft-[^/]{6}\//i.test(path)) {
    throw new Error("Move virtual cards and NFT bundles outside the Wallet build inputs.");
  }
}

export function checkAssetTree(root) {
  if (!lstatSync(root).isDirectory()) throw new Error("Expected a regular asset directory.");
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    checkAssetPath(entry.name + (entry.isDirectory() ? "/" : ""));
    if (entry.isDirectory()) checkAssetTree(join(root, entry.name));
    else if (!entry.isFile()) throw new Error("Only regular files are supported in Wallet assets.");
  }
}
