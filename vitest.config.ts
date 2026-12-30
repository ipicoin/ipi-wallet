import { svelte } from "@sveltejs/vite-plugin-svelte";
import { existsSync } from "node:fs";
import { configDefaults, defineConfig } from "vitest/config";

// Packaging stages a complete source copy under out/. Running its tests a
// second time can race the IPC fixture for the same signed output file.
export default defineConfig({
  plugins: [svelte()],
  test: {
    // Each adapter can start a separate local ROM process. Bound concurrent workers.
    maxWorkers: 4,
    exclude: [
      ...configDefaults.exclude, "out/**",
      // The opt-in desktop lab builds against the sibling NFT Studio checkout.
      ...(existsSync("../ipi-nft-studio/node_modules/@noble/curves") ? [] : [
        "virtual/nft.test.ts", "virtual/transfer.test.ts", "virtual/session.test.ts",
        "virtual/groups.test.ts", "virtual/backup.test.ts",
      ]),
    ],
  },
});
