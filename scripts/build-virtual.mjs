import { stageRom } from "@ipi/rom/stage.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { build } from "esbuild";
import { build as buildRenderer } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import tailwindcss from "@tailwindcss/vite";

// The development lab has its own entry points. No production preload or
// chain endpoint belongs in this bundle, and no lab code in dist-electron.
const outdir = "out/virtual";
await mkdir(outdir, { recursive: true });
stageRom(outdir);
let runner = "";
if (process.env.IPI_VIRTUAL_CONTRACT === "1") {
  const file = resolve(outdir, "ipi-lab-mint");
  execFileSync("bash", ["../ipi-ecosystem-integration/tests/nft-wallet/lab/build.sh", file], { stdio: "inherit" });
  runner = createHash("sha256").update(await readFile(file)).digest("hex");
}
await build({
  entryPoints: ["virtual/main.ts", "virtual/preload.cts"],
  bundle: true, platform: "node", target: "node24", format: "cjs",
  external: ["electron"], outdir, outExtension: { ".js": ".cjs" },
  define: { __LAB_RUNNER_SHA256__: JSON.stringify(runner) },
});
// Keep the lab's five-file allowlist and its private Electron session.
await buildRenderer({
  configFile: false, publicDir: false, plugins: [svelte(), tailwindcss()],
  build: {
    outDir: outdir, emptyOutDir: false, target: "es2022",
    lib: { entry: "virtual/renderer.ts", formats: ["iife"], name: "Lab", fileName: () => "renderer.js", cssFileName: "styles" },
  },
});
for (const path of ["virtual/index.html", "icon.png", "public/ipi-logo.svg"]) {
  await copyFile(path, outdir + "/" + path.split("/").pop());
}
