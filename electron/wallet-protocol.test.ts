import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { walletAsset, walletEntry } from "./wallet-protocol.js";

it("serves the packaged page and JS chunks only on the wallet origin", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wallet-protocol-"));
  const get = (url: string, method = "GET") => walletAsset(dir, { url, method });
  try {
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "index.html"), "wallet");
    writeFileSync(join(dir, "assets", "jsQR-test_1.js"), "qr");
    writeFileSync(join(dir, "package.json"), "private");
    expect(await (await get(walletEntry)).text()).toBe("wallet");
    const qr = await get("ipi-wallet://desktop/assets/jsQR-test_1.js");
    expect(await qr.text()).toBe("qr");
    expect(qr.headers.get("content-type")).toMatch(/^text\/javascript/);
    expect((await get(walletEntry, "POST")).status).toBe(404);
    for (const url of ["https://desktop/index.html", "ipi-wallet://host/index.html", "ipi-wallet://desktop/assets/../index.html",
      "ipi-wallet://desktop/package.json", "ipi-wallet://desktop/%2e%2e/index.html", "ipi-wallet://desktop/assets/missing.js"]) {
      expect((await get(url)).status).toBe(404);
    }
  } finally { rmSync(dir, { force: true, recursive: true }); }
});
