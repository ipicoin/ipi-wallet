import { _electron } from "playwright-core";
import { randomBytes } from "node:crypto";
import { strict as assert } from "node:assert";
import { cp, mkdir, readFile, stat, writeFile } from "node:fs/promises";

const secret = () => randomBytes(24).toString("base64url");
const cardPassword = secret(), nftPassword = secret();
const card = "/tmp/test.ipicard";
const other = "/tmp/second.ipicard", otherPassword = secret();
const boot = (home = process.env.HOME) => _electron.launch({
  env: { ...process.env, HOME: home },
  executablePath: "/test/electron/electron",
  args: ["/test/virtual/main.cjs", "--disable-gpu"],
  timeout: 15000,
});
let application = await boot();
const errors = [];
async function ready() {
  const page = await application.firstWindow();
  page.setDefaultTimeout(15000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
  await page.getByText("Wirtualna karta", { exact: true }).waitFor();
  return page;
}
try {
  let page = await ready();
  const click = id => page.locator("#" + id).click();
  const fill = (id, value) => page.locator("#" + id).fill(value);
  const text = id => page.locator("#" + id).innerText();
  const status = s => page.locator("#status").filter({ hasText: s }).waitFor();
  const screenshot = name => page.screenshot({ path: "/screens/" + name + ".png" });
  const checkRehearsal = async () => {
    assert.equal(await text("status"), "");
    assert.equal((await text("lead")).includes("Kontrakt v2 potwierdził"), process.env.EXPECT_REHEARSAL === "1");
  };
  // Stub only the native file chooser. The preload, IPC, crypto and filesystem are real.
  const choose = path => application.evaluate(({ dialog }, selected) => {
    dialog.showSaveDialog = async () => ({ canceled: !selected, filePath: selected });
    dialog.showOpenDialog = async () => ({ canceled: !selected, filePaths: selected ? [selected] : [] });
  }, path);
  async function submit(password, repeat = true) {
    await fill("password", password);
    if (repeat) await fill("confirm", password);
    await click("submit");
    assert.equal(await page.inputValue("#password"), "");
    assert.equal(await page.inputValue("#confirm"), "");
  }
  await page.getByText("Wirtualna karta", { exact: true }).waitFor();
  await screenshot("card");
  assert.deepEqual(await page.evaluate(() => [typeof window.require, typeof window.process, Object.keys(window.virtualWallet)]),
    ["undefined", "undefined", ["run"]]);
  await choose("");
  await fill("name", "Karta A");
  await fill("password", cardPassword);
  await fill("confirm", secret());
  await click("submit");
  await status("Hasła się różnią");
  await submit(cardPassword);
  await status("Anulowano");
  await choose(card);
  await submit(cardPassword);
  await status("Karta zapisana");
  const original = await readFile(card, "utf8");
  assert.equal((await stat(card)).mode & 0o777, 0o600);
  assert(!original.includes(cardPassword));
  const address = await text("address");
  assert.match(address, /^ipi1[a-z0-9]{38}$/);
  assert.match(await page.inputValue("#tokenId"), /^ipi-[a-f0-9]{16}$/);
  await screenshot("prepare");
  await choose("/tmp");
  await fill("name", "Kolekcja Łódź");
  await fill("tokenId", "lodz-01");
  await submit(nftPassword);
  await page.getByText("Pakiet NFT zapisany", { exact: true }).waitFor();
  await checkRehearsal();
  const directory = await text("directory");
  await page.waitForFunction(() => document.getElementById("art").naturalWidth === 512);
  await screenshot("created");
  const key = await readFile(directory + "/private/token.ipi", "utf8");
  assert(!key.includes(nftPassword));
  const mint = JSON.parse(await readFile(directory + "/public/mint.json", "utf8"));
  assert.equal(mint.mint.owner, address);
  await click("close");
  await choose(card);
  await fill("name", "Karta B");
  await submit(secret());
  await status("Plik już istnieje");
  assert.equal(await readFile(card, "utf8"), original);
  await click("second");
  await submit(secret(), false);
  await status("Nie udało się otworzyć");
  await submit(cardPassword, false);
  await status("Karta otwarta");
  assert.equal(await text("address"), address);
  await click("second");
  await choose(directory);
  await submit(secret(), false);
  await status("Nie można potwierdzić");
  await submit(nftPassword, false);
  await page.getByText("Pakiet zweryfikowany", { exact: true }).waitFor();
  await checkRehearsal();
  assert.equal(await text("nftName"), "Kolekcja Łódź");
  await screenshot("verified");
  await click("again");
  await choose("/tmp");
  await fill("name", "Moja grafika");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  await page.setInputFiles("#image", { name: "test.png", mimeType: "image/png", buffer: png });
  await submit(nftPassword);
  await page.getByText("Pakiet NFT zapisany", { exact: true }).waitFor();
  await checkRehearsal();
  await page.waitForFunction(() => document.getElementById("art").naturalWidth === 1);
  const secondDirectory = await text("directory");
  assert.notEqual(secondDirectory, directory);
  assert.deepEqual(await readFile(secondDirectory + "/public/artwork.png"), png);
  await click("close");
  await choose(other);
  await fill("name", "Karta B");
  await submit(otherPassword);
  await status("Karta zapisana");
  await click("second");
  await choose(directory);
  await submit(nftPassword, false);
  await status("inną kartę");
  const addressB = await text("address");
  const open = async (path, pass) => {
    await click("second");
    await choose(path);
    await submit(pass, false);
    await status("Karta otwarta");
  };
  const verify = async folder => {
    await click("second");
    await choose(folder);
    await submit(nftPassword, false);
    await page.getByText("Pakiet zweryfikowany", { exact: true }).waitFor();
    await checkRehearsal();
  };
  await click("close");
  await open(card, cardPassword);
  await verify(directory);
  assert.equal(await text("owner"), address);
  const transfers = process.env.EXPECT_REHEARSAL === "1";
  assert.equal(await page.isVisible("#send"), transfers);
  if (transfers) {
    const recipient = async (path, pass) => {
      await choose(path);
      await fill("recipientPassword", pass);
      await page.click("#destination button");
      assert.equal(await page.inputValue("#recipientPassword"), "");
    };
    const sign = async (pass, object) => {
      await fill("senderPassword", pass);
      await fill("objectPassword", object);
      await page.click("#review button");
      assert.equal(await page.inputValue("#senderPassword"), "");
      assert.equal(await page.inputValue("#objectPassword"), "");
    };
    const copy = "/tmp/copy";
    await cp(directory, copy, { recursive: true });
    await click("send");
    await recipient(card, cardPassword);
    await status("Wybierz inną kartę");
    await recipient(other, secret());
    await status("Sprawdź hasło odbiorcy");
    await recipient(other, otherPassword);
    await page.locator("#review").waitFor();
    assert.equal(await text("fromAddress"), address);
    assert.equal(await text("toAddress"), addressB);
    await screenshot("review");
    await fill("senderPassword", secret());
    await fill("objectPassword", secret());
    await click("cancel");
    await page.locator("#send").waitFor();
    assert.equal(await page.inputValue("#senderPassword"), "");
    assert.equal(await page.inputValue("#objectPassword"), "");
    assert.equal(await text("owner"), address);
    await click("send");
    await recipient(other, otherPassword);
    await sign(secret(), nftPassword);
    await status("Sprawdź oba hasła");
    await recipient(other, otherPassword);
    await sign(cardPassword, nftPassword);
    await page.getByText("NFT przekazane", { exact: true }).waitFor();
    assert.equal(await text("owner"), addressB);
    assert.equal(await text("count"), "Transfery 1 / 64");
    await screenshot("transferred");
    assert.equal(await readFile(directory + "/private/token.ipi", "utf8"), key);
    assert.deepEqual(JSON.parse(await readFile(directory + "/public/mint.json", "utf8")), mint);
    // A real Electron restart loses the transient review. Copies in this
    // profile still replay the same history and reject the previous owner.
    const firstProfile = await application.evaluate(({ app }) => app.getPath("userData"));
    await application.close();
    application = await boot();
    page = await ready();
    await open(card, cardPassword);
    await click("second");
    await choose(copy);
    await submit(nftPassword, false);
    await status("inną kartę");
    await click("close");
    await open(other, otherPassword);
    await verify(copy);
    assert.equal(await text("owner"), addressB);
    // A separate home has no history yet. The initial owner is visible
    // there until an offline backup is restored with the lab closed.
    await application.close();
    const recovery = "/tmp/recovery";
    await mkdir(recovery);
    application = await boot(recovery);
    page = await ready();
    const restoredProfile = await application.evaluate(({ app }) => app.getPath("userData"));
    assert.notEqual(restoredProfile, firstProfile);
    await open(card, cardPassword);
    await verify(copy);
    assert.equal(await text("owner"), address);
    assert.match(await text("limits"), /Brak historii/);
    await screenshot("missing-history");
    await application.close();
    await cp(firstProfile + "/virtual-history", restoredProfile + "/virtual-history", {
      recursive: true, force: false, errorOnExist: true,
    });
    application = await boot(recovery);
    page = await ready();
    await open(other, otherPassword);
    await verify(copy);
    assert.equal(await text("owner"), addressB);
    assert.equal(await text("count"), "Transfery 1 / 64");
    console.log("Second profile without records, warning, restore and recovery of B ownership passed.");
    await click("send");
    await recipient(card, cardPassword);
    await sign(otherPassword, nftPassword);
    await page.getByText("NFT przekazane", { exact: true }).waitFor();
    assert.equal(await text("count"), "Transfery 2 / 64");
    await click("switch");
    await page.getByText("Otwórz kartę", { exact: true }).first().waitFor();
    await choose(card);
    await submit(cardPassword, false);
    await status("Karta otwarta");
    await verify(directory);
    assert.equal(await text("owner"), address);
    await page.click("#history summary");
    assert.deepEqual(await page.locator("#owners code").allTextContents(), [address, addressB, address]);
    await screenshot("history");
    console.log("Contract-backed transfer A -> B, restart, original/copy, previous owner refusal and B -> A passed.");
  }
  await click("second");
  await choose(directory);
  await writeFile(directory + "/public/metadata.json", "{}");
  await submit(nftPassword, false);
  await status("Nie można potwierdzić");
  assert.deepEqual(errors, []);
  console.log("Virtual Wallet desktop checks passed with two temporary cards, NFT creation and reopening, wrong passwords, owner mismatch and tampering.");
} finally {
  await application.close();
}
