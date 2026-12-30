import { reviewDeadline, reviewValid } from "../electron/reviews.js";
import { randomBytes } from "node:crypto";
import { dialog, type BrowserWindow } from "electron";
import type { PilotRequest, PilotResult } from "./pilot-api.js";
import { Groups, type Group, type GroupAction } from "./groups.js";
import { exportBackup, previewBackup, restoreBackup, type BackupPreview } from "./backup.js";
import { inspectCard, verifyCard } from "./card.js";
import { loadCard, saveCard } from "./storage.js";
import { contractEnabled, runVault } from "./rehearsal.js";

type Import = { id: string; expires: number; file: string; directory?: string; data: BackupPreview };
const cancelled: PilotResult = { view: "cancelled" };
const actions: GroupAction[] = ["instantiate", "invite_card", "accept_invitation", "remove_card", "cancel_invitation"];

export class Pilot {
  private readonly groups: Groups;
  private group?: Group;
  private pending?: Import;

  constructor(private readonly window: BrowserWindow, private readonly profile: string,
              private readonly address: string, private readonly path: string, file: string) {
    this.groups = new Groups(profile, path, file, runVault);
  }

  cancel() {
    this.pending = undefined;
    this.groups.cancel();
  }

  private async choose(title: string, ...extensions: string[]) {
    const selection = await dialog.showOpenDialog(this.window, {
      title, properties: [extensions.length ? "openFile" : "openDirectory"],
      filters: extensions.length ? [{ name: "IPI", extensions }] : undefined,
    });
    if (!selection.canceled) return selection.filePaths[0];
  }

  private async save(title: string, suffix: string) {
    const selection = await dialog.showSaveDialog(this.window, {
      title, defaultPath: "ipi-" + randomBytes(5).toString("hex") + "." + suffix,
      filters: [{ name: "IPI", extensions: [suffix] }],
    });
    if (selection.canceled || !selection.filePath) return;
    if (!selection.filePath.endsWith("." + suffix)) throw new Error("Wrong file type");
    return selection.filePath;
  }

  async run(request: PilotRequest): Promise<PilotResult> {
    if (!contractEnabled()) throw new Error("Contract required");
    const pending = this.pending;
    this.pending = undefined;
    if (request.op !== "sign" && request.op !== "apply-group") this.groups.cancel();
    if ("password" in request && (typeof request.password !== "string" ||
        request.password.length < 12 || request.password.length > 256)) throw new Error("Invalid password");
    switch (request.op) {
      case "clear": return cancelled;
      case "copy-card": {
        const text = await loadCard(this.path);
        const verified = await verifyCard(text, request.password);
        if (verified.address !== this.address) throw new Error("Card changed");
        const path = await this.save("Wybierz miejsce na prywatną kopię karty", "ipicard");
        if (!path) return cancelled;
        await saveCard(path, text);
        return { view: "card-copy", path };
      }
      case "list": return { view: "list", groups: await this.groups.list() };
      case "local": {
        this.group = await this.groups.openLocal(request.vault);
        return { view: "group", group: this.group };
      }
      case "open": {
        const path = await this.choose("Wybierz zapis grupy Vault V2", "ipivault");
        if (!path) return cancelled;
        this.group = undefined;
        return { view: "group-preview", data: await this.groups.preview(path) };
      }
      case "apply-group": {
        this.group = await this.groups.confirmImport(request.id);
        return { view: "group", group: this.group };
      }
      case "review": {
        if (!actions.includes(request.change)) throw new Error("Unknown action");
        let target = request.address ?? "";
        if (request.change === "invite_card" && !target) {
          const path = await this.choose("Odczytaj adres z własnej drugiej karty testowej", "ipicard");
          if (!path) return cancelled;
          // The address is a hint. Review the full address before inviting.
          // Only acceptance signed with that card can grant membership.
          target = inspectCard(await loadCard(path)).address;
        }
        return { view: "review", review: this.groups.review(request.change, target) };
      }
      case "sign": {
        this.group = await this.groups.confirm(request.id, request.password);
        return { view: "group", group: this.group, signed: true };
      }
      case "save": {
        if (!this.group) throw new Error("No group selected");
        const path = await this.save("Zapisz podpisaną historię grupy", "ipivault");
        if (!path) return cancelled;
        const saved = await this.groups.save(path);
        return { view: "group", group: this.group, saved };
      }
      case "export": {
        if (!["full", "sync"].includes(request.mode)) throw new Error("Unknown mode");
        const sync = request.mode === "sync";
        const directory = await this.choose("Wybierz folder NFT z katalogami private i public");
        if (!directory) return cancelled;
        const path = await this.save(sync ? "Zapisz historię bez kluczy" : "Zapisz prywatną kopię NFT", sync ? "ipisync" : "ipibackup");
        if (!path) return cancelled;
        const result = await exportBackup(this.profile, this.address, directory, request.password, path);
        return { view: "saved", sync, path, count: result.count };
      }
      case "preview": {
        const file = await this.choose("Wybierz kopię NFT lub historię", "ipibackup", "ipisync");
        if (!file) return cancelled;
        const sync = file.endsWith(".ipisync");
        const directory = sync ? await this.choose("Wybierz pasujący lokalny folder NFT") : undefined;
        if (sync && !directory) return cancelled;
        const data = await previewBackup(this.profile, this.address, file, request.password, directory);
        const id = randomBytes(24).toString("hex");
        this.pending = { id, file, directory, expires: reviewDeadline("lab"), data };
        return { view: "preview", id, sync, data };
      }
      case "restore": {
        if (!pending || !reviewValid(pending.expires, true, request.id === pending.id)) throw new Error("Review expired");
        const directory = pending.directory ?? await this.choose("Wybierz miejsce na nowy folder NFT");
        if (!directory) {
          // Cancelling the folder picker leaves the reviewed file unchanged.
          this.pending = pending;
          return cancelled;
        }
        if (!reviewValid(pending.expires)) throw new Error("Review expired");
        const path = await restoreBackup(this.profile, this.address, pending.file, request.password, pending.data, directory);
        return { view: "restored", sync: !!pending.directory, path, count: pending.data.count };
      }
      default: throw new Error("Unknown operation");
    }
  }
}

export function pilotError(op: PilotRequest["op"]): string {
  switch (op) {
    case "review": return "Nie można przygotować operacji. Sprawdź adres, skład grupy i swoje uprawnienia.";
    case "copy-card": return "Sprawdź hasło i plik karty. Zapisz kopię pod nową nazwą.";
    case "sign": return "Nie potwierdzono operacji. Otwórz ponownie grupę i sprawdź stan przed kolejną próbą.";
    case "apply-group": return "Wybierz plik ponownie. Podgląd wygasł lub zmienił się plik, karta albo historia grupy.";
    case "open": case "local": case "list":
      return "Nie udało się potwierdzić grupy. Sprawdź podpisy i zgodność z lokalną historią.";
    case "preview": return "Nie potwierdzono kopii. Sprawdź kartę, hasło NFT, plik i wybrany folder.";
    case "restore": return "Nie potwierdzono przywrócenia. Sprawdź lokalny stan i ponownie otwórz kopię.";
    case "export": return "Nie potwierdzono zapisu. Sprawdź folder docelowy, właściciela i hasło NFT przed kolejną próbą.";
    default: return "Nie udało się zapisać pliku. Wybierz nową nazwę w prywatnym katalogu.";
  }
}
