import { contextBridge, ipcRenderer } from "electron";
import type { Request } from "./api.js";

contextBridge.exposeInMainWorld("virtualWallet", {
  run: (request: Request) => ipcRenderer.invoke("virtual:action", request),
});
