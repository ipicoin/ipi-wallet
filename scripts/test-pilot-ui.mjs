import { _electron } from "playwright-core";
import { randomBytes } from "node:crypto";
import { strict as assert } from "node:assert";
import { mkdir, readFile, stat } from "node:fs/promises";

const secret = () => randomBytes(22).toString("base64url");
const a = { name: "Karta A", home: "/home/test", file: "/tmp/A.ipicard", password: secret() };
const b = { name: "Karta B", home: "/home/second", file: "/tmp/B.ipicard", password: secret() };
const nftPass = secret(), problems = [];
let app, page;
async function boot(card) {
  if (app) await app.close();
  await mkdir(card.home, { recursive: true });
  app = await _electron.launch({
    executablePath: "/test/electron/electron", args: ["/test/virtual/main.cjs", "--disable-gpu"],
    env: { ...process.env, HOME: card.home }, timeout: 15000,
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(15500);
  page.on("pageerror", e => problems.push(e.message));
  page.on("console", m => { if (m.type() === "error") problems.push(m.text()); });
  await title("Wirtualna karta");
}
const title = text => page.locator("#title").filter({ hasText: text }).waitFor();
const status = text => page.locator("#status").filter({ hasText: text }).waitFor();
const choose = (...paths) => app.evaluate(({ dialog }, queue) => {
  dialog.showSaveDialog = async () => ({ canceled: false, filePath: queue.shift() });
  dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [queue.shift()] });
}, paths);
const click = id => page.click("#" + id);
const fill = (id, value) => page.fill("#" + id, value);
const text = id => page.innerText("#" + id);
const picture = name => page.screenshot({ path: "/screens/" + name + ".png" });
const pilot = async password => { await fill("pilotPassword", password); await click("pilotConfirm"); };
async function select(card, create = false) {
  await choose(card.file);
  if (create) { await fill("name", card.name); await fill("confirm", card.password); }
  else await click("second");
  await fill("password", card.password);
  await click("submit");
  await status(create ? "Karta zapisana" : "Karta otwarta");
  const address = await text("address");
  if (card.address) assert.equal(address, card.address);
  card.address = address;
}
async function sign(card) {
  await pilot(card.password);
  await title("Vault V2");
  assert.match(await text("lead"), /potwierdził zmianę/);
}
async function saveGroup(path) {
  await choose(path);
  await click("saveVault");
  await page.locator("#lead").filter({ hasText: "Zapisano plik" }).waitFor();
  assert.equal((await stat(path)).mode & 0o777, 0o600);
}
const group = () => page.locator("#pilotPanel code").first().innerText();
try {
  await boot(b);
  await select(b, true);
  await boot(a);
  await select(a, true);
  await click("vault");
  await click("newVault");
  await sign(a);
  const original = await group();
  assert.match(original, /^ipi1[a-z0-9]{58}$/);
  await choose(b.file);
  await click("inviteVault");
  await title("Zaproś kartę");
  assert.ok((await text("pilotPanel")).includes(b.address));
  await sign(a);
  await saveGroup("/tmp/invite.ipivault");
  await click("copies");
  await picture("copies");
  await click("copyCard");
  await choose("/tmp/copy.ipicard");
  await pilot(a.password);
  await title("Kopia karty zapisana");
  assert.deepEqual(await readFile("/tmp/copy.ipicard"), await readFile(a.file));
  await click("first");
  await fill("name", "Wydanie pilotażowe");
  await fill("password", nftPass);
  await fill("confirm", nftPass);
  await choose("/tmp");
  await click("submit");
  await title("Pakiet NFT zapisany");
  const folder = await text("directory");
  await click("copies");
  await click("copyNft");
  await choose(folder, "/tmp/test.ipibackup");
  await pilot(nftPass);
  await title("Kopia NFT zapisana");
  await click("second");
  await choose(folder);
  await fill("password", nftPass);
  await click("submit");
  await title("Pakiet zweryfikowany");
  await click("send");
  await choose(b.file);
  await fill("recipientPassword", b.password);
  await page.click("#destination button");
  await fill("senderPassword", a.password);
  await fill("objectPassword", nftPass);
  await page.click("#review button");
  await title("NFT przekazane");
  await click("copies");
  await click("copySync");
  await choose(folder, "/tmp/update.ipisync");
  await pilot(nftPass);
  await title("Historia zapisana");
  for (const path of ["/tmp/test.ipibackup", "/tmp/update.ipisync", "/tmp/invite.ipivault"]) {
    const bytes = await readFile(path, "utf8");
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    for (const password of [a.password, b.password, nftPass]) assert(!bytes.includes(password));
    if (path.endsWith("ipisync")) assert(!bytes.includes("ciphertext") && !bytes.includes("bundle"));
  }

  await boot(b);
  await select(b);
  await click("vault");
  await choose("/tmp/invite.ipivault");
  await click("openVault");
  await title("Vault V2");
  assert.equal(await group(), original);
  await click("acceptVault");
  await sign(b);
  assert.match(await text("pilotPanel"), /Aktywne karty · 2/);
  await picture("vault");
  await saveGroup("/tmp/joined.ipivault");
  await click("backVault");
  await click("newVault");
  await sign(b);
  assert.notEqual(await group(), original);
  await click("backVault");
  await page.locator("#group-1").waitFor();
  await picture("groups");
  await click("close");
  await select({ ...a, file: "/tmp/copy.ipicard" });
  await click("copies");
  await click("loadBackup");
  await choose("/tmp/test.ipibackup");
  await pilot(nftPass);
  await title("Przywróć pakiet");
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
  });
  await pilot(nftPass);
  await status("Anulowano wybór");
  await choose("/tmp");
  await pilot(nftPass);
  await title("Pakiet przywrócony");
  const restored = await group();
  assert.notEqual(restored, folder);
  assert.deepEqual(await readFile(restored + "/private/token.ipi"), await readFile(folder + "/private/token.ipi"));
  await click("copies");
  await click("loadBackup");
  await choose("/tmp/update.ipisync", restored);
  await pilot(nftPass);
  await title("Porównaj historię");
  assert.ok((await text("pilotPanel")).includes(b.address));
  await picture("sync");
  await pilot(nftPass);
  await title("Historia uzupełniona");
  await click("copies");
  await click("loadBackup");
  await choose("/tmp/test.ipibackup");
  await pilot(nftPass);
  await title("Przywróć pakiet");
  assert.match(await text("lead"), /starszy/);
  assert.equal(await page.locator("#pilotConfirm").count(), 0);
  await click("close");
  await select(b);
  await click("second");
  await choose(restored);
  await fill("password", nftPass);
  await click("submit");
  await title("Pakiet zweryfikowany");
  assert.equal(await text("owner"), b.address);
  await boot(a);
  await select(a);
  await click("vault");
  await choose("/tmp/joined.ipivault");
  await click("openVault");
  await title("Vault V2");
  assert.equal(await group(), original);
  assert.match(await text("pilotPanel"), /Aktywne karty · 2/);
  await page.locator(".pilot-field").filter({ hasText: b.address }).locator("button").click();
  await sign(a);
  assert.match(await text("pilotPanel"), /Aktywne karty · 1/);
  await saveGroup("/tmp/revoked.ipivault");
  await boot(b);
  await select(b);
  await click("vault");
  await choose("/tmp/revoked.ipivault");
  await click("openVault");
  await title("Vault V2");
  assert.match(await text("lead"), /nie jest członkiem/);
  assert.equal(await page.locator("#inviteVault").count(), 0);
  await click("backVault");
  await page.locator("#group-0").waitFor();
  assert.equal(await page.locator("#group-1").count(), 0);
  assert.deepEqual(problems, []);
  console.log("Two-profile pilot passed. Vault V2 invitation, acceptance, second group, update and removal, card and NFT backup, restore, sync and rollback refusal.");
} catch (error) {
  if (page && !page.isClosed()) console.error((await text("title")) + " / " + await text("status"));
  throw error;
} finally { await app?.close(); }
