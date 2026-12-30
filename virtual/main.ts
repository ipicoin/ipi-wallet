import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, session } from "electron";
import type { Reply, Request } from "./api.js";
import { generateCard } from "./card.js";
import { prepareNft } from "./nft.js";
import { loadCard, saveBundle, saveCard } from "./storage.js";
import { Pilot, pilotError } from "./pilot.js";
import { contractEnabled } from "./rehearsal.js";
import { authenticate, LabSession } from "./session.js";

process.env.IPI_ROM_BIN = join(__dirname, "ipi-rom");
app.enableSandbox();
app.setPath("userData", join(app.getPath("appData"), "ipi-wallet-virtual-lab"));
const local = (file: string) => pathToFileURL(join(__dirname, file)).href;
const entry = local("index.html");
const error = (message: string): Reply => ({ kind: "error", message });
const cancelled: Reply = { kind: "cancelled" };

const filters = [{ name: "Karta IPI", extensions: ["ipicard"] }];
const valid = (value: string) => typeof value === "string" && value.length <= 256 && !!value.trim() &&
  Array.from(value).length >= 12 && Array.from(value).length <= 128;

function installActions(window: BrowserWindow) {
  let active: LabSession | undefined;
  let pilot: Pilot | undefined;
  let busy = false;

  async function run(request: Request): Promise<Reply> {
    if (request.action === "pilot") {
      active?.cancel();
      if (!active || !pilot || !contractEnabled()) return error("Otwórz kartę w profilu z kontraktem.");
      return { kind: "pilot", result: await pilot.run(request) };
    }
    pilot?.cancel();
    if (request.action === "transfer") {
      if (!active || !valid(request.cardPassword) || !valid(request.nftPassword)) {
        active?.cancel();
        return error("Podaj oba hasła. Każde musi mieć od 12 do 128 znaków.");
      }
      return active.transfer(request.id, request.cardPassword, request.nftPassword);
    }
    active?.cancel();
    if (request.action === "cancel") return cancelled;
    if (request.action === "close") {
      active = undefined;
      pilot = undefined;
      return { kind: "closed" };
    }
    const { password } = request;
    if (!valid(password)) return error("Hasło musi mieć od 12 do 128 znaków.");
    const profile = app.getPath("userData");
    if (request.action === "create") {
      const file = await generateCard(request.name, password);
      const account = await authenticate(file, password);
      const result = await dialog.showSaveDialog(window, {
        filters, defaultPath: "ipi-" + randomBytes(5).toString("hex") + ".ipicard", title: "Zapisz nową kartę w prywatnym katalogu",
      });
      if (result.canceled || !result.filePath) return cancelled;
      if (!result.filePath.endsWith(".ipicard")) return error("Użyj rozszerzenia .ipicard.");
      await saveCard(result.filePath, file);
      active = new LabSession(profile, account, result.filePath, file);
      pilot = new Pilot(window, profile, account.address, result.filePath, file);
      return { kind: "card", account, contract: contractEnabled() };
    }
    if (request.action === "open" || request.action === "recipient") {
      const recipient = request.action === "recipient";
      if (recipient && !active?.canTransfer()) return error("Najpierw sprawdź pakiet w kontrakcie v2.");
      const result = await dialog.showOpenDialog(window, {
        filters, properties: ["openFile"], title: recipient ? "Wybierz kartę odbiorcy" : "Otwórz kartę IPI",
      });
      const path = result.filePaths[0];
      if (result.canceled || !path) return cancelled;
      if (recipient && active) return active.chooseRecipient(path, password);
      const file = await loadCard(path);
      const account = await authenticate(file, password);
      active = new LabSession(profile, account, path, file);
      pilot = new Pilot(window, profile, account.address, path, file);
      return { kind: "card", account, contract: contractEnabled() };
    }
    if (!active) return error("Najpierw otwórz kartę.");
    if (request.action !== "prepare" && request.action !== "check") return error("Nieznana operacja.");
    const creating = request.action === "prepare";
    const result = await dialog.showOpenDialog(window, {
      title: creating ? "Wybierz miejsce na nowy folder NFT" : "Wybierz folder NFT z katalogami private i public",
      properties: ["openDirectory"],
    });
    let directory = result.filePaths[0];
    if (result.canceled || !directory) return cancelled;
    if (creating) {
      const image = request.image ?? await readFile(join(__dirname, "icon.png"));
      const data = await prepareNft(active.address, request.tokenId, request.name, image, password);
      directory = await saveBundle(directory, { ...data, image });
      try { return await active.open(directory, password); }
      catch { return error("Pakiet zapisano, ale nie udało się go sprawdzić. Otwórz folder " + directory); }
    }
    return active.open(directory, password);
  }

  ipcMain.handle("virtual:action", async (event, request: Request): Promise<Reply> => {
    if (window.isDestroyed() || event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame || event.senderFrame.url !== entry || busy) {
      return error("Operacja niedostępna.");
    }
    busy = true;
    try {
      return await run(request);
    } catch (reason) {
      if (request?.action === "create" && (reason as NodeJS.ErrnoException)?.code === "EEXIST") return error("Plik już istnieje. Wybierz nową nazwę.");
      switch (request?.action) {
        case "pilot": return error(pilotError(request.op));
        case "transfer": return error("Sprawdź oba hasła, pliki kart i pakiet. Wybierz odbiorcę ponownie.");
        case "recipient": return error("Sprawdź hasło odbiorcy i jego plik .ipicard.");
        case "open": return error("Nie udało się otworzyć karty. Sprawdź hasło i plik .ipicard.");
        case "create": return error("Nie zapisano karty. Sprawdź nazwę i uprawnienia do katalogu.");
        case "prepare": return error("Nie utworzono pakietu. Sprawdź dane, plik PNG i prawa zapisu.");
        default: return error("Nie można potwierdzić NFT. Sprawdź folder, hasło i lokalną historię.");
      }
    } finally { busy = false; }
  });
}

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  const isolated = session.fromPartition("virtual-lab");
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.on("will-download", event => event.preventDefault());
  const files = new Set(["index.html", "renderer.js", "styles.css", "icon.png", "ipi-logo.svg"].map(local));
  isolated.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !files.has(details.url) && !details.url.startsWith("blob:file:///") && !details.url.startsWith("blob:null/") });
  });
  const window = new BrowserWindow({
    title: "IPI Wallet · Laboratorium", width: 1020, height: 790, minWidth: 760, minHeight: 610,
    backgroundColor: "#111118", icon: join(__dirname, "icon.png"),
    webPreferences: {
      preload: join(__dirname, "preload.cjs"), session: isolated, nodeIntegration: false,
      contextIsolation: true, sandbox: true, devTools: false, spellcheck: false, webviewTag: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", event => event.preventDefault());
  window.webContents.on("will-attach-webview", event => event.preventDefault());
  installActions(window);
  await window.loadURL(entry);
});
app.on("window-all-closed", () => app.quit());
