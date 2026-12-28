import tailwindcss from "@tailwindcss/vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { relative } from "node:path";
import { defineConfig } from "vite";
import { checkAssetPath, checkAssetTree } from "./scripts/production-assets.mjs";

export default defineConfig({
  base: "./",
  plugins: [svelte(), tailwindcss(), {
    name: "ipi-production-assets",
    enforce: "pre",
    configResolved({ publicDir }) {
      if (publicDir) checkAssetTree(publicDir);
    },
    // Also cover direct imports such as an accidental ?raw or ?url.
    load(id) {
      checkAssetPath(relative(process.cwd(), id.split(/[?#]/, 1)[0]));
      return null;
    },
  }],
  server: { host: "127.0.0.1", port: 5173, strictPort: true },
  build: {
    outDir: "dist", emptyOutDir: true,
    // Stylesheet URLs can bypass load() and be embedded directly as data URLs.
    assetsInlineLimit(file) {
      checkAssetPath(relative(process.cwd(), file));
      return undefined;
    },
  },
});
