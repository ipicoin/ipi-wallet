// Svelte's development runtime diagnoses invalid bindings even in hidden
// dialogs. Exercise the real browser preview without an Electron bridge.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { createServer as createVite } from "vite";

const vite = await createVite({ server: { middlewareMode: true, hmr: false, watch: null } });
const server = createServer(vite.middlewares);
let browser, context;
try {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  // Keep the preview's required origin without claiming a developer's port.
  const origin = "http://127.0.0.1:5173";
  const port = server.address().port;
  const failures = [];
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM || "/usr/bin/chromium",
    chromiumSandbox: true, headless: true,
    args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
  });
  context = await browser.newContext({ serviceWorkers: "block", offline: true });
  await context.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin || request.method() !== "GET") {
      failures.push("Unexpected request to " + url.origin);
      return route.abort();
    }
    url.port = String(port);
    const response = await route.fetch({ url: url.href, maxRedirects: 0 });
    return route.fulfill({ response });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on("pageerror", error => failures.push(error.message));
  await page.goto(origin);
  assert.deepEqual(failures, []);
  await page.locator("#view-root > *:visible").first().waitFor();
  assert.equal(await page.locator("#page-title").innerText(), "Your wallet");
  const checkbox = page.locator("#original-recovery");
  assert.deepEqual(await checkbox.evaluate(input => {
    input.required = true;
    const empty = input.checkValidity();
    input.checked = true;
    const confirmed = input.checkValidity();
    input.form.reset();
    return [empty, confirmed, input.checked];
  }), [false, true, false]);
  const views = ["nfts", "send-card", "receive-card", "contacts", "checkout", "hardware", "security", "settings", "overview"];
  for (const id of views) {
    const nav = page.locator(`nav [data-view="${id}"]`);
    await nav.click();
    assert.equal(await nav.getAttribute("aria-current"), "page", id);
    await page.locator("#view-root > *:visible").first().waitFor();
    assert.deepEqual(failures, [], id);
  }
  console.log("Vite development preview passed startup, recovery confirmation and all nine views.");
} finally {
  await context?.unrouteAll({ behavior: "wait" });
  await browser?.close();
  server.close();
  await vite.close();
}
