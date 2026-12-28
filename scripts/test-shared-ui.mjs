import { decide } from "@ipi/rom";
// Offline renderer test. No PC/SC, transaction signing, RPC or hosted assets.
import { strict as assert } from "node:assert";
import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { bech32 } from "@scure/base";
import { chromium } from "playwright-core";
import jsQR from "jsqr";

const dist = resolve(import.meta.dirname, "../dist");
const out = resolve(import.meta.dirname, "../out/preview");
mkdirSync(out, { recursive: true });
if (!existsSync(join(dist, "index.html"))) throw new Error("Run npm run build first");
const account = (n, length = 20) => bech32.encode("ipi", bech32.toWords(Buffer.alloc(length, n)));
const a = account(1), b = account(2), recipient = account(3), vault = account(4, 32);
const digital = account(5, 32), physical = account(6, 32);
const failures = [];
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM || "/usr/bin/chromium", chromiumSandbox: true, headless: true,
  ignoreDefaultArgs: ["--hide-scrollbars"],
  args: ["--disable-background-networking", "--host-resolver-rules=MAP * ~NOTFOUND"],
});
try {
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, serviceWorkers: "block", offline: true });
  page.setDefaultTimeout(7500);
  page.on("pageerror", e => failures.push(e.message));
  await page.route("**/*", route => {
    const url = new URL(route.request().url()), file = join(dist, url.pathname);
    if (url.origin === "https://wallet.test" && /^\/(?:index\.html|assets\/[a-zA-Z0-9._-]+|ipi-[a-zA-Z.-]+)$/.test(url.pathname)
      && existsSync(file) && route.request().method() === "GET") return route.fulfill({ path: file });
    failures.push("Unexpected request " + url);
    return route.abort();
  });
  const amount = "1500000000000000000";
  const budget = decide("vault-budgets", {create: "", standard: "", reserve: "", deposit: "", funded: false}, "budget", amount);
  await page.addInitScript(({ a, b, recipient, vault, digital, physical, amount, budget }) => {
    const acquisition = { price: amount, timestamp: "2026-12-24T05:30:25Z", txHash: "D".repeat(64), height: "1670", sender: recipient, recipient: vault };
    const listing = { price: amount, seller: recipient, listingId: "7", expiresHeight: "1900" };
    const previous = { tokenId: "card:1", purchase: null, listing: { ...listing, seller: a }, origin: "Created",
      acquisition: { ...acquisition, sender: a, recipient: a, mint: true, price: null } };
    const market = { tokenId: "edition:84", purchase: null, listing };
    const state = window.fixture = {
      card: a, members: [], invitations: [], items: [], personal: [previous], called: [],
      open: false, hold: false, pendingHash: undefined, history: [], locked: true, reads: 0,
      balance: "33100000000000000000", incomingReads: [], canAcknowledge: false,
    };
    const session = () => ({
      address: state.card, publicKey: "test-key-" + state.card, profile: "secure-v3", credentialSalt: "12".repeat(16),
      security: { supported: true, state: "active", triesRemaining: 8, recoverySupported: true },
      exists: true, cardConnected: true, installed: true, unlocked: !state.locked,
    });
    function verify(value) { if (!value) throw new Error("Stale card or unreviewed submission"); }
    const chainId = "ipi-r1-finance-37905100-1";
    let last;
    window.ipiDesktop = {
      getWalletStatus: async () => ({ account: session(), chains: { bitcoin: {}, ethereum: {} } }),
      unlockCard: async (credential, salt) => {
        verify(/^[a-f0-9]{64}$/.test(credential) && salt === session().credentialSalt);
        state.locked = false;
        return session();
      },
      lockCard: async () => { state.locked = true; return session(); },
      onCardChanged: callback => {
        window.changeCard = card => { state.card = card; state.locked = true; last = undefined; callback(false); };
      },
      onSecurityLocked: callback => { window.freeze = () => { state.locked = true; callback(); }; },
      shared: {
        discover: async card => {
          verify(card === state.card);
          if (state.indexMissing) throw new Error("Index offline");
          if (!state.members.includes(card) && !state.invitations.includes(card)) return [];
          return [{ vault, members: state.members.length, role: state.members.includes(card) ? "member" : "invited" }];
        },
        status: async (card, address) => {
          verify(card === state.card && (!address || address === vault));
          state.reads++;
          if (address) state.open = true;
          const role = !state.open ? "none" : state.members.includes(card) ? "member" : state.invitations.includes(card) ? "invited" : "none";
          return { budget, card, vault: role === "none" ? null : vault, role, digital, physical, chainId,
            pendingHash: state.pendingHash, canAcknowledge: state.canAcknowledge,
            members: state.members, invitations: state.invitations, balance: state.balance, cardBalance: amount, height: "1700" };
        },
        itemHistory: async (card, address, id, page) => {
          verify(card === b && address === vault && id === "card:1" && page === 1);
          const base = { timestamp: "2026-12-24T11:00:00Z", txHash: "A".repeat(64), height: "1600" };
          return { entries: [{ ...base, price: null, sender: a, recipient: vault },
            { ...base, txHash: "B".repeat(64), height: "1500", price: "750000000000000000", sender: recipient, recipient: a }], more: false };
        },
        history: async () => ({ entries: state.history, next: null }),
        incoming: async (card, address, page) => {
          verify(state.members.includes(card) && address === vault);
          state.incomingReads.push(page);
          if (state.incomingReads.length === 1) throw new Error("Index unavailable");
          return { payments: [{ sender: page === 1 ? digital : recipient, recipient: vault, height: "1700", amount,
            timestamp: "2026-12-24T11:00:00Z", txHash: "E".repeat(64) }], page, more: page === 1 };
        },
        acknowledge: async (card, hash) => {
          verify(card === state.card && state.canAcknowledge && hash === state.pendingHash);
          state.pendingHash = undefined;
          state.canAcknowledge = false;
        },
        page: async (card, address, kind, cursor) => {
          verify(card === state.card && address === vault);
          if (state.hold && kind === "digital") {
            state.hold = false;
            await new Promise(resolve => { window.release = resolve; });
            return { items: [{ tokenId: "STALE", listing: null, purchase: null }], next: null };
          }
          if (kind === "market" && !cursor) return { items: [], next: "first" };
          if (state.paged && kind === "digital") {
            const index = Number(cursor ?? "0");
            state.scanned.push(index);
            return index < 3
              ? { items: [{ tokenId: "unknown:" + index, listing: null, purchase: null }], next: String(index + 1) }
              : { items: state.items, next: null };
          }
          const items = kind === "digital" ? state.items : kind === "market" ? [market]
            : kind === "personal" ? state.personal : kind === "physical" ? [{ tokenId: "tag:33" }] : [];
          return { items, next: null };
        },
        review: async (card, address, action) => {
          verify(card === state.card && address === (action.kind === "create" ? null : vault));
          last = { action, card, reviewId: String(state.called.length) };
          return {
            chainId, card, vault: address, action: action.kind, reviewId: last.reviewId, fee: "1500000000000000",
            expiresAt: new Date(Date.now() + 120000).toISOString(),
            details: [{ label: "Verified data", value: action.recipient ?? action.tokenId ?? action.address ?? action.amount ?? "No amount" }],
            warnings: ["Important <review> notice"],
          };
        },
        execute: async id => {
          verify(last?.reviewId === id && last.card === state.card && !state.locked);
          const act = last.action;
          state.locked = true;
          state.called.push(act);
          last = undefined;
          if (act.kind === "create") { state.members.push(a); state.open = true; }
          if (act.kind === "buy") state.items.push({ tokenId: act.tokenId, listing: null, origin: "Purchased", acquisition, purchase: { price: amount, height: "1670", controller: a } });
          if (act.kind === "migrate") {
            state.items.push({ ...previous, listing: null, origin: "Received", acquisition: { ...acquisition, sender: a, price: null, height: "1671" } });
            state.personal = [];
          }
          if (act.kind === "invite") state.invitations.push(act.address);
          if (act.kind === "accept") { state.invitations = []; state.members.push(state.card); }
          if (act.kind === "list") state.items[0].listing = {
            ...listing, seller: vault, listingId: act.listingId === null ? "8" : "9", expiresHeight: act.expiresHeight,
          };
          if (act.kind === "cancel") state.items[0].listing = null;
          if (act.kind === "remove") state.members = state.members.filter(m => m !== act.address);
          const action = ({ send: "transfer", transfer: "transfer_nft", physical: "transfer_physical" })[act.kind] ?? act.kind;
          state.history.unshift({ id: String(state.called.length), height: "1688", controller: state.card, action,
            amount: act.kind === "buy" ? amount : null, address: act.address ?? null, tokenId: act.tokenId ?? null });
          return { txHash: "D".repeat(64), height: "1688", vault };
        },
        copy: async (card, address) => { verify(card === state.card); state.copied = address; },
      },
    };
  }, { a, b, recipient, vault, digital, physical, amount, budget });
  await page.goto("https://wallet.test/index.html");
  const button = name => page.getByRole("button", { name, exact: true });
  const click = name => button(name).click();
  const preserve = async () => {
    const changed = await page.evaluate(() => {
      const before = window.fixture.reads;
      document.dispatchEvent(new Event("visibilitychange"));
      return window.fixture.reads !== before;
    });
    assert.equal(changed, false, "refresh should defer while paging, editing or reviewing");
  };
  const field = (name, value) => page.locator(`[name="${name}"]:visible`).fill(value);
  const screenshot = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(async () => {
      await new Promise(resolve => requestAnimationFrame(resolve));
      await Promise.allSettled(document.getAnimations().map(anim => anim.finished));
    });
    assert(await page.locator(".content").evaluate(el => el.scrollWidth <= el.clientWidth + 1), name);
    await page.screenshot({ path: join(out, `shared-${name}.png`) });
  };
  const submit = async expected => {
    await page.getByText("Important <review> notice").waitFor();
    assert.equal(await page.locator(".review review").count(), 0);
    await page.getByLabel("Card Password", { exact: true }).filter({ visible: true }).fill("fixture-password");
    await click("Unlock, sign and submit");
    await page.locator(".shared-confirmed").waitFor();
    assert.deepEqual(await page.evaluate(() => window.fixture.called.at(-1)), expected);
  };
  await page.getByText("Set up your wallet").waitFor();
  assert.doesNotMatch(await page.innerText("body"), /testnet|checkout|send from|receive on/i);
  await screenshot("setup");
  await page.locator("[data-fund]").click();
  assert.equal(await page.locator('[name="amount"]').inputValue(), "1.48275");
  await field("amount", "1");
  await click("Review wallet creation");
  assert.deepEqual(await page.evaluate(() => window.fixture.called), []);
  await submit({ kind: "create", amount: "1" });
  await page.getByText("This card holds NFTs", { exact: false }).waitFor();
  await click("Review digital items (1)");
  await click("Created");
  await page.locator(".shared-token .tag").filter({ hasText: "Created" }).waitFor();
  await click("Marketplace");
  await click("Next");
  await preserve();
  await click("Review purchase");
  await page.getByText("Important <review> notice").waitFor();
  await preserve();
  await submit({ kind: "buy", tokenId: "edition:84", listingId: "7", price: "1500000000000000000" });
  await page.locator(".shared-token .tag").filter({ hasText: "Purchased" }).waitFor();
  await click("From card");
  await page.locator(".shared-pick").getByRole("checkbox").check();
  await preserve();
  await click("Review move (1)");
  await submit({ kind: "migrate", tokenIds: ["card:1"] });
  await click("Cards");
  await field("address", b);
  await click("Review invitation");
  await submit({ kind: "invite", address: b });
  await page.getByText("Open on another device").click();
  const linkCanvas = page.locator("[data-wallet-link] canvas");
  await page.waitForFunction(() => document.querySelector("[data-wallet-link] canvas")?.width === 256);
  const png = Buffer.from(await linkCanvas.evaluate(canvas => canvas.toDataURL().split(",")[1]), "base64");
  await screenshot("link");
  await page.getByText("Open on another device").click();
  await click("My NFTs");
  await page.evaluate(() => { window.fixture.hold = true; });
  await click("IPI Digital");
  await page.waitForFunction(() => !!window.release);
  await page.evaluate(card => { window.fixture.open = false; window.changeCard(card); window.release(); }, b);
  await page.getByText("Set up your wallet").waitFor();
  assert.doesNotMatch(await page.innerText("body"), /STALE/);
  await button("Check invitation").waitFor();
  await screenshot("discovered");
  await click("Check invitation");
  await page.getByText("Join this wallet").waitFor();
  await page.evaluate(card => {
    window.fixture.open = false;
    window.fixture.indexMissing = true;
    window.changeCard(card);
  }, b);
  await page.getByText(/Recent wallets unavailable/).waitFor();
  await field("address", `ipi:${vault}?chain=ipi-r1-finance-37905100-1`);
  await click("Check access");
  await page.locator("[role=alert]").filter({ hasText: "Vault V2 link" }).waitFor();
  await page.locator("[data-action=attach] input[type=file]").setInputFiles({ name: "wallet.png", mimeType: "image/png", buffer: png });
  await page.waitForFunction(address => document.querySelector('[name="address"]')?.value === address, vault);
  assert.equal(await page.evaluate(() => window.fixture.open), false);
  await click("Check access");
  await click("Review invitation");
  await submit({ kind: "accept" });
  await page.locator(".shared-token .tag").filter({ hasText: "Purchased" }).waitFor();
  assert.match(await page.innerText("body"), /card:1/);
  await click("Purchased");
  await page.locator(".shared-token").filter({ hasText: "edition:84" }).waitFor();
  assert.doesNotMatch(await page.innerText("body"), /card:1/);
  await click("Received");
  await page.locator(".shared-token").filter({ hasText: "card:1" }).waitFor();
  assert.doesNotMatch(await page.innerText("body"), /edition:84/);
  await click("Listed");
  await page.getByText("No items match this filter.").waitFor();
  await page.evaluate(() => { window.fixture.paged = true; window.fixture.scanned = []; });
  await click("Purchased");
  await page.getByText("No matching items on this page.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.scanned), [0, 1, 2]);
  await click("Next");
  await page.locator(".shared-token").filter({ hasText: "edition:84" }).waitFor();
  await preserve();
  await click("Previous");
  await page.getByText("No matching items on this page.").waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.scanned), [0, 1, 2, 3, 0, 1, 2]);
  await page.evaluate(() => { window.fixture.paged = false; });
  await click("All");
  await page.locator(".shared-token").filter({ hasText: "card:1" }).waitFor();
  await page.setViewportSize({ width: 1040, height: 700 });
  await click("Switch to light mode");
  await screenshot("items");
  const history = page.locator(".shared-items li").last().getByText("Purchases and transfers");
  await history.click();
  await page.getByText("Purchased for 0.75 IPI").waitFor();
  await page.getByText("Transferred", { exact: true }).waitFor();
  await screenshot("item-history");
  await history.click();
  await page.locator(".shared-items summary").last().blur();
  await page.evaluate(() => {
    window.fixture.items.push({ tokenId: "another:device", purchase: null, listing: null });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByText("another:device").waitFor();
  await click("Unknown");
  await page.locator(".shared-token").filter({ hasText: "another:device" }).waitFor();
  assert.equal(await page.locator(".shared-token").count(), 1);
  await click("All");
  await page.locator(".shared-token").filter({ hasText: "edition:84" }).waitFor();
  await page.locator(".shared-items li").first().getByRole("button", { name: "Sell" }).click();
  await field("price", "5.5");
  await field("expiry", "1800");
  await preserve();
  assert.equal(await page.locator('[name="price"]').inputValue(), "5.5");
  await click("Review listing");
  await screenshot("review");
  await submit({ kind: "list", tokenId: "edition:84", listingId: null, priceIpi: "5.5", expiresHeight: "1800" });
  await click("Listed");
  await page.getByText(/Listing #8/).waitFor();
  assert.equal(await page.locator(".shared-token").count(), 1);
  await click("Edit price");
  await field("price", "6");
  await field("expiry", "1850");
  await click("Review listing");
  await submit({ kind: "list", tokenId: "edition:84", listingId: "8", priceIpi: "6", expiresHeight: "1850" });
  await click("Cancel sale");
  await submit({ kind: "cancel", tokenId: "edition:84", listingId: "9" });
  await click("Physical");
  const message = '{"transfer_nft":{"token_id":"tag:33"}}';
  await field("message", message);
  await preserve();
  await click("Review physical transfer");
  await submit({ kind: "physical", message });
  await page.locator(".shared-items li").first().getByRole("button", { name: "Send" }).click();
  await field("recipient", recipient);
  await click("Review transfer");
  await submit({ kind: "transfer", tokenId: "edition:84", listingId: null, recipient });
  await click("Receive");
  const image = await page.locator("canvas").evaluate(canvas => {
    const { width, height } = canvas;
    return { data: Array.from(canvas.getContext("2d").getImageData(0, 0, width, height).data), width, height };
  });
  assert.equal(jsQR(new Uint8ClampedArray(image.data), image.width, image.height).data, `ipi:${vault}?chain=ipi-r1-finance-37905100-1`);
  await click("Copy");
  await page.waitForFunction(v => window.fixture.copied === v, vault);
  await click("Send");
  await page.locator("[data-pay-qr] summary").click();
  await page.locator("#qr-text").fill(`ipi:${recipient}?chain=ipi-testnet-1&amount=0.001`);
  await click("Read request");
  await page.locator("#read-qr [role=alert]").filter({ hasText: "IPI R1 Finance" }).waitFor();
  assert.equal(await page.locator("[name=recipient]").inputValue(), "");
  await page.locator("#qr-text").fill(`ipi:${recipient}?chain=ipi-r1-finance-37905100-1&amount=0.001`);
  await click("Read request");
  assert.equal(await page.locator("[name=recipient]").inputValue(), recipient);
  assert.equal(await page.locator("[name=amount]").inputValue(), "0.001");
  await click("Review payment");
  await page.getByText("Important <review> notice").waitFor();
  await page.evaluate(() => window.freeze());
  assert.equal(await page.locator("[data-action='confirm']").count(), 0);
  await page.evaluate(() => { window.fixture.pendingHash = "A".repeat(64); });
  await click("Refresh wallet");
  await button("Check status").waitFor();
  assert.ok(await button("Review payment").isDisabled());
  assert.equal(await page.locator('[data-action="acknowledge"]').count(), 0);
  const before = await page.evaluate(() => window.fixture.called);
  await page.evaluate(() => { window.fixture.canAcknowledge = true; });
  await click("Check status");
  await page.getByText("Review an expired transaction").click();
  await click("Acknowledge and clear pending status");
  assert.ok(await button("Review payment").isDisabled());
  await page.locator('[data-action="acknowledge"] input').check();
  await click("Acknowledge and clear pending status");
  await page.locator('[data-action="send"] button:enabled').waitFor();
  assert.deepEqual(await page.evaluate(() => window.fixture.called), before);
  await field("recipient", recipient);
  await field("amount", "0.001");
  await click("Review payment");
  await submit({ kind: "send", amount: "0.001", recipient });
  await click("Switch to dark mode");
  await click("Overview");
  await page.getByText("2 active cards").waitFor();
  await page.evaluate(() => {
    window.fixture.balance = "9" + "0".repeat(18);
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.getByText("9 IPI", { exact: true }).waitFor();
  await screenshot("overview");
  assert.deepEqual(await page.evaluate(() => window.fixture.incomingReads), []);
  await page.getByText("Incoming IPI", { exact: true }).click();
  await click("Try again");
  await page.getByText("From IPI Digital").waitFor();
  await page.locator("#incoming-payments").getByRole("button", { name: "Older" }).click();
  await page.locator("#incoming-payments").getByText("Received").waitFor();
  assert.equal(await page.getByText("From IPI Digital").count(), 0);
  assert.deepEqual(await page.evaluate(() => window.fixture.incomingReads), [1, 1, 2]);
  await page.getByText("Incoming IPI", { exact: true }).click();
  await page.getByText("Add funds from this card").click();
  await field("amount", "0.5");
  await preserve();
  await click("Review deposit");
  await submit({ kind: "deposit", amount: "0.5" });
  await click("Cards");
  await page.locator(".shared-rows li").first().getByRole("button", { name: "Remove" }).click();
  await submit({ kind: "remove", address: a });
  assert.ok(await button("Remove").isDisabled());
  await click("IPI Card");
  await page.getByText("Initialized · IPI R1 Finance").waitFor();
  await click("Security");
  await page.getByText("Card access", { exact: true }).waitFor();
  assert.deepEqual(failures, []);
  console.log("Shared wallet renderer passed. Simulated card sessions and transactions only.");
} finally {
  await browser.close();
}
