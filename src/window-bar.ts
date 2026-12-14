import { icon } from "./icons";

export function windowBar(): string {
  const controls = window.ipiDesktop.windowControls;
  return `<header class="topbar">
    <div class="brand"><span class="ipi-mark" aria-hidden="true"></span>IPI Wallet</div>
    <div class="window-drag">
      <div class="card-indicator">${icon("hardware")}<span id="card-status" role="status">Checking card</span></div>
    </div>
    <div class="top-actions">
      <button class="tool" id="refresh" title="Refresh network" aria-label="Refresh network">${icon("refresh")}</button>
      <button class="tool" id="theme-toggle" title="Change appearance" aria-label="Change appearance">
        ${icon("sun")}${icon("moon")}
      </button>
      <button id="wallet-home" title="Wallet overview" aria-label="Wallet overview">
        <img src="./ipi-wallet.png" width="36" height="36" alt="" draggable="false">
      </button>
    </div>
    ${controls ? `<div class="window-controls" role="group" aria-label="Window controls">
      <button data-window-action="minimize" title="Minimize" aria-label="Minimize">${icon("minimize")}</button>
      <button data-window-action="maximize" title="Maximize" aria-label="Maximize">${icon("maximize")}</button>
      <button data-window-action="close" title="Close window" aria-label="Close window">${icon("close")}</button>
    </div>` : ""}
  </header>`;
}

export function bindWindowBar() {
  const controls = window.ipiDesktop.windowControls;
  if (!controls) return;
  const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-window-action="${action}"]`)!;
  const maximize = button("maximize");
  button("minimize").onclick = () => controls.minimize();
  button("close").onclick = () => controls.close();
  maximize.onclick = () => controls.toggleMaximize();

  type WindowState = Awaited<ReturnType<typeof controls.getState>>;
  function update({ maximized, fullScreen }: WindowState) {
    const restore = maximized || fullScreen;
    maximize.title = fullScreen ? "Exit full screen" : restore ? "Restore" : "Maximize";
    maximize.setAttribute("aria-label", maximize.title);
    maximize.innerHTML = icon(restore ? "restore" : "maximize");
  }

  let receivedState = false;
  const remove = controls.onStateChanged(state => {
    receivedState = true;
    update(state);
  });
  // An event from the window manager may arrive before the first IPC reply.
  void controls.getState().then(state => { if (!receivedState) update(state); });
  window.addEventListener("pagehide", remove, { once: true });
}
