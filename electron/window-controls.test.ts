import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { ModuleKind, ScriptTarget, transpileModule } from "typescript";
import { expect, it, onTestFinished, vi } from "vitest";

// Vite does not transform .cts files. Compile the current preload in memory
// so the test never uses a stale build or a real Electron renderer.
const preload = transpileModule(readFileSync(new URL("./preload.cts", import.meta.url), "utf8"), {
  compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 },
}).outputText;

// Connect the real preload to the main handlers without starting Electron or
// loading the page that starts PC/SC.
async function desktop(shared = false) {
  vi.stubEnv("IPI_WALLET_SHARED_DEPLOYMENT", shared ? "/offline/shared.json" : undefined);
  vi.resetModules();
  vi.stubEnv("NODE_ENV", "development");
  const home = mkdtempSync(join(tmpdir(), "wallet-window-"));
  const app = Object.assign(new EventEmitter(), {
    getPath: () => home, isPackaged: false, requestSingleInstanceLock: () => true,
    enableSandbox: vi.fn(), whenReady: () => Promise.resolve(),
  });
  onTestFinished(() => {
    app.emit("before-quit");
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  const frame = { url: "http://127.0.0.1:5173/" };
  const handlers = new Map<string, (event: unknown) => unknown>();
  const ipcRenderer = Object.assign(new EventEmitter(), {
    invoke: async (name: string) => handlers.get(name)!(event),
  });
  const contents = Object.assign(new EventEmitter(), {
    mainFrame: frame, setWindowOpenHandler: vi.fn(), isDestroyed: vi.fn(() => false),
    send: (name: string, value: unknown) => ipcRenderer.emit(name, { sender: ipcRenderer }, value),
  });
  const event = { sender: contents, senderFrame: frame };
  const window = Object.assign(new EventEmitter(), {
    webContents: contents, removeMenu: vi.fn(), loadURL: vi.fn(), isDestroyed: vi.fn(() => false),
    isMaximized: vi.fn(() => false), isFullScreen: vi.fn(() => false), setFullScreen: vi.fn(),
    minimize: vi.fn(), maximize: vi.fn(), unmaximize: vi.fn(), close: vi.fn(),
  });
  const create = vi.fn();
  const exposeInMainWorld = vi.fn();
  vi.doMock("electron", () => ({
    app, BrowserWindow: class { constructor(options: unknown) { create(options); return window; } },
    powerMonitor: new EventEmitter(), ipcMain: { handle: handlers.set.bind(handlers) },
    session: { defaultSession: { setPermissionCheckHandler: vi.fn(), setPermissionRequestHandler: vi.fn() } },
  }));
  await import("./main.js");
  runInNewContext(preload, {
    exports: {},
    process: { argv: create.mock.calls[0][0].webPreferences.additionalArguments },
    require(name: string) {
      if (name !== "electron") throw new Error("Unexpected preload dependency");
      return { contextBridge: { exposeInMainWorld }, ipcRenderer };
    },
  });
  expect(exposeInMainWorld.mock.calls[0][0]).toBe("ipiDesktop");
  const controls = exposeInMainWorld.mock.calls[0][1].windowControls;
  return { window, create, controls, event, contents, frame, bridge: exposeInMainWorld.mock.calls[0][1] };
}

it("keeps a resizable sandboxed wallet and controls only its native window", async () => {
  const { window, create, controls } = await desktop();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({
    frame: false, resizable: true, backgroundColor: "#100f19",
    webPreferences: expect.objectContaining({ sandbox: true, webSecurity: true, nodeIntegration: false, contextIsolation: true }),
  }));
  expect(Object.isFrozen(controls)).toBe(true);
  expect(Object.keys(controls).sort()).toEqual(["close", "getState", "minimize", "onStateChanged", "toggleMaximize"]);
  await expect(controls.getState()).resolves.toEqual({ maximized: false, fullScreen: false });
  await controls.toggleMaximize();
  expect(window.maximize).toHaveBeenCalledOnce();
  window.isMaximized.mockReturnValue(true);
  window.isFullScreen.mockReturnValue(true);
  await controls.toggleMaximize();
  expect(window.setFullScreen).toHaveBeenCalledWith(false);
  expect(window.unmaximize).not.toHaveBeenCalled();
  window.isFullScreen.mockReturnValue(false);
  await controls.toggleMaximize();
  expect(window.unmaximize).toHaveBeenCalledOnce();
  await controls.minimize();
  await controls.close();
  expect(window.minimize).toHaveBeenCalledOnce();
  expect(window.close).toHaveBeenCalledOnce();
});

it("reports native state changes without exposing IPC events and unsubscribes", async () => {
  const { controls, window } = await desktop();
  const changed = vi.fn();
  const unsubscribe = controls.onStateChanged(changed);
  for (const [name, maximized, fullScreen] of [
    ["maximize", true, false], ["enter-full-screen", true, true], ["leave-full-screen", true, false],
    ["unmaximize", false, false], ["restore", false, false],
  ] as const) {
    window.isMaximized.mockReturnValue(maximized);
    window.isFullScreen.mockReturnValue(fullScreen);
    window.emit(name);
    expect(changed).toHaveBeenLastCalledWith({ maximized, fullScreen });
    expect(await controls.getState()).toEqual({ maximized, fullScreen });
  }
  unsubscribe();
  window.emit("restore");
  expect(changed).toHaveBeenCalledTimes(5);
});

it("rejects child frames, foreign origins, other windows and calls after close", async () => {
  const { contents, frame, controls, event, window } = await desktop();
  event.senderFrame = { ...frame };
  await expect(controls.close()).rejects.toThrow(/untrusted frame/);
  event.senderFrame = frame;
  frame.url = "https://example.invalid/";
  await expect(controls.toggleMaximize()).rejects.toThrow(/untrusted origin/);
  frame.url = "http://127.0.0.1:5173/";
  event.sender = Object.assign(new EventEmitter(), { ...contents });
  await expect(controls.minimize()).rejects.toThrow(/wallet window/);
  event.sender = contents;
  contents.isDestroyed.mockReturnValue(true);
  await expect(controls.getState()).rejects.toThrow(/wallet window/);
  contents.isDestroyed.mockReturnValue(false);
  const listener = vi.fn();
  controls.onStateChanged(listener);
  window.emit("closed");
  window.emit("restore");
  await expect(controls.close()).rejects.toThrow(/wallet window/);
  expect(listener).not.toHaveBeenCalled();
  expect(window.minimize).not.toHaveBeenCalled();
  expect(window.maximize).not.toHaveBeenCalled();
  expect(window.close).not.toHaveBeenCalled();
});

it.each([false, true])("exposes the shared bridge only when launched with the configured profile (%s)", async enabled => {
  const { bridge } = await desktop(enabled);
  expect(Boolean(bridge.shared)).toBe(enabled);
  if (enabled) {
    expect(Object.isFrozen(bridge.shared)).toBe(true);
    await expect(bridge.shared.discover("wrong-card")).rejects.toThrow("changed");
    await expect(bridge.shared.status("wrong-card")).rejects.toThrow("changed");
  }
});
