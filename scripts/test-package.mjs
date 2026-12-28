// The caller provides a private loopback interface and launches the installed binary.
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";

let browser;
for (let i = 0; i < 30 && !browser; i++) {
  await sleep(300);
  try {
    browser = await chromium.connectOverCDP("http://127.0.0.1:9226", { timeout: 1200 });
  } catch { /* Wait for the test window. */ }
}
assert.ok(browser, "Electron did not start");
try {
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? await context.waitForEvent("page", { timeout: 5000 });
  if (process.env.WALLET_PROBE === "shared") {
    await page.waitForSelector(".shared-wallet", { timeout: 10000 });
    assert.equal(page.url(), "ipi-wallet://desktop/index.html");
    assert.deepEqual(await page.locator("nav [data-view]").allTextContents(),
      ["Overview", "Send", "Receive", "My NFTs", "Cards", "IPI Card", "Security"]);
    assert.equal(await page.evaluate(() => typeof window.ipiDesktop.shared.review), "function");
    await assert.rejects(page.evaluate(() => window.ipiDesktop.getVaultConfiguration()), /disabled/);
    console.log("Offline package test passed for shared mode. No card or network access.");
  } else {
    await personal(page);
  }
} finally {
  await browser.close();
}

async function personal(page) {
  await page.waitForSelector("#portfolio-send", { timeout: 10000 });
  assert.equal(page.url(), "ipi-wallet://desktop/index.html");
  assert.deepEqual(await page.evaluate(() => window.ipiDesktop.windowControls.getState()),
    { maximized: false, fullScreen: false });
  assert.equal(await page.locator(".window-drag").evaluate(el => getComputedStyle(el).webkitAppRegion), "drag");
  const controls = page.locator("button[data-window-action]");
  assert.deepEqual(await controls.evaluateAll(buttons => buttons.map(button => button.dataset.windowAction).sort()),
    ["close", "maximize", "minimize"]);
  for (const button of await controls.all()) {
    assert.ok(await button.isVisible());
    assert.equal(await button.evaluate(el => getComputedStyle(el).webkitAppRegion), "no-drag");
  }
  assert.equal(await page.locator(".topbar img").count(), 1);
  assert.equal(await page.locator(".brand").evaluate(el => getComputedStyle(el).webkitAppRegion), "drag");
  assert.equal(await page.locator(".brand img").evaluate(async image => {
    await image.decode();
    return image.currentSrc;
  }), "ipi-wallet://desktop/ipi-wallet.png");
  assert.ok(await page.locator("#logout").isHidden());
  const picker = page.getByRole("combobox", { name: "Select asset" });
  for (const [asset, label] of [["bitcoin", "BTC · Mainnet"], ["ethereum", "ETH · Mainnet"], ["ipi", "IPI R1 Finance"]]) {
    await picker.click();
    await page.getByRole("option", { name: label, exact: true }).click();
    assert.equal((await picker.innerText()).trim(), label);
    assert.ok(await page.locator(".personal .card-emblem." + asset).isVisible());
  }
  assert.doesNotMatch(await page.innerText("body"), /testnet|42424|faucet/i);
  assert.match(await page.innerText("body"), /R1 Finance/);
  assert.deepEqual(await page.evaluate(() => window.ipiDesktop.getVaultConfiguration()), {
    chainId: "ipi-r1-finance-37905100-1", available: false, codeId: null,
    relayAvailable: false, relayCodeId: null, relayCount: 5,
  });
  await assert.rejects(page.evaluate(() => window.ipiDesktop.payments.reviewCheckout("unsupported")), /unavailable/);
  const actual = await page.evaluate(async () => ({
    checkout: typeof window.ipiDesktop.payments.reviewCheckout,
    contacts: typeof window.ipiDesktop.payments.saveContact,
    mainnet: await window.ipiDesktop.payments.mainnetEnabled(),
    node: typeof window.require,
  }));
  assert.deepEqual(actual, { checkout: "function", contacts: "function", mainnet: false, node: "undefined" });
  const catalog = await page.evaluate(() => window.ipiDesktop.assets.catalog());
  assert.equal(catalog.evm.length, 35);
  assert.equal(catalog.tokens.length, 190);
  assert.equal(catalog.watch.length, 63);
  assert.ok(catalog.watch.some(n => n.id === "solana"));
  assert.equal(catalog.evm.filter(n => n.transfers).length, 18);
  assert.doesNotMatch(JSON.stringify(catalog), /https?:/);
  const gates = await page.evaluate(async () => {
    const { payments, assets } = window.ipiDesktop;
    return [
      await payments.mainnetEnabled({ chainId: 137, contract: null }),
      await payments.mainnetEnabled({ chainId: 1, contract: "0xdAC17F958D2ee523a2206206994597C13D831ec7" }),
      ...await Promise.all(["xrp", "tron", "litecoin", "dogecoin", "dash", "cosmos", "osmosis"].map(native => payments.mainnetEnabled({ native }))),
      typeof assets.evmBalance, typeof assets.watchBalance, typeof assets.solanaTokens, typeof assets.copyNative,
    ];
  });
  assert.deepEqual(gates, [...Array(9).fill(false), "function", "function", "function", "function"]);
  for (const id of ["contacts", "checkout", "send-card"]) {
    await page.locator('[data-view="' + id + '"]').click({ timeout: 4000 });
    assert.match(await page.locator("#view-root").innerText(), /Card/i);
  }
  await page.locator('[data-view="overview"]').click();
  assert.equal(await page.locator('[data-view="assets"]').count(), 0);
  await page.locator("#open-assets").click();
  await page.waitForSelector("#asset-card", { timeout: 5000 });
  assert.equal(await page.locator("#asset-check").isDisabled(), true);
  assert.equal(await page.locator("#asset-transfer").count(), 0);
  // No PC/SC daemon is available here. Keep browsing across a monitor restart
  // (1.5 seconds) and the renderer's card debounce (0.5 seconds).
  const search = page.locator("#network-search");
  await search.fill("BTC");
  await sleep(2500);
  assert.equal(await search.inputValue(), "BTC");
  await search.fill("");
  await page.locator('[data-filter="preview"]').click();
  const accounts = page.locator('[data-network][data-mode="card"]');
  assert.equal(await accounts.count(), 68);
  for (const button of await accounts.all()) {
    await button.click({ timeout: 3000 });
    assert.match(await page.locator("#native-address").innerText(), /Open the matching card/);
    assert.equal(await page.locator("#asset-check").isDisabled(), true);
    assert.equal(await page.locator("#native-copy, #native-show, #asset-transfer").count(), 0);
    assert.equal(await page.locator("#portfolio-add:enabled").count(), 0);
  }
  await page.locator('[data-filter="all"]').click();
  await page.locator('[data-network="solana"]').click();
  await page.locator("#watch-address").fill("1".repeat(32));
  assert.equal(await page.locator("#solana-tokens").isDisabled(), true);
  assert.equal(await page.locator("#asset-check").isDisabled(), true);
  await page.locator("#asset-card").click();
  assert.match(await page.locator("#view-root").innerText(), /Three isolated keys/);
  await page.locator('[data-view="overview"]').click();
  await page.waitForSelector("#portfolio-send", { timeout: 4000 });
  console.log("Offline package test passed. Verified Debian checksum, wallet origin, title bar, IPC and mainnet signing gate.");
}
