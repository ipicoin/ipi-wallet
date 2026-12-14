import "./assets.css";
import type { AssetCatalog, EvmCurrency } from "../electron/evm-types";
import { escapeHtml as html, formatUnits } from "./format";
import { bindMainnet, mainnetPanel } from "./payments";
import { paymentError } from "./recipients";

type CardNetwork = AssetCatalog["evm"][number];
type Network = CardNetwork | AssetCatalog["watch"][number];
type Token = AssetCatalog["tokens"][number];
type Snapshot = { network: Network; currency: string; input: string; amount: string; time: string };
const key = (n: Network) => "chainId" in n ? "evm-" + n.chainId : n.id;

function tokensFor(catalog: AssetCatalog, network: CardNetwork) {
  return catalog.tokens.filter(t => t.chainId === network.chainId).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

function currency(network: CardNetwork, token?: Token): EvmCurrency {
  return {
    name: network.name, chainId: network.chainId, nativeSymbol: network.symbol,
    contract: token?.contract ?? null, symbol: token?.symbol ?? network.symbol, decimals: token?.decimals ?? 18,
  };
}

function assetPicker(network: CardNetwork, tokens: Token[], selected: string) {
  return `<label>Asset on ${html(network.name)}
    <select id="asset-currency">
      <option value="native">${html(network.symbol)} · Native coin</option>
      ${tokens.map(t => `<option value="${html(t.contract)}" ${selected === t.contract ? "selected" : ""}>${html(t.symbol)} · ${html(t.contract.slice(0, 8))}…${html(t.contract.slice(-6))}</option>`).join("")}
      <option value="custom" ${selected === "custom" ? "selected" : ""}>Other ERC-20 contract…</option>
    </select></label>`;
}

export async function bindAssets(
  root: HTMLElement, owner: string | null, profile: ChainAccountStatus, connected: boolean, openCard: () => void,
) {
  const api = window.ipiDesktop.assets;
  let catalog: AssetCatalog;
  try {
    catalog = await api.catalog();
    if (!catalog.evm.length) throw new Error("Missing network catalogue");
  } catch {
    root.textContent = "Network list unavailable. Open the desktop wallet and try again.";
    return;
  }
  if (!root.isConnected) return;
  const networks: Network[] = [...catalog.evm, ...catalog.watch];
  const address = owner && profile.initialized ? profile.address : null;
  let chosen: Network = catalog.evm[0];
  let selected = "native";
  let filter = "all";
  let query = "";
  let snapshots: Snapshot[] = [];

  function openTransfer(asset: EvmCurrency) {
    if (!owner || !address) return;
    root.innerHTML = `<button type="button" class="text-button" id="assets-back">← Networks &amp; tokens</button>
      ${mainnetPanel("ethereum", connected && !!address, asset)}`;
    root.querySelector<HTMLButtonElement>("#assets-back")!.onclick = () => explore();
    void bindMainnet(owner, profile, explore, () => { snapshots = []; }, asset);
    root.scrollIntoView({ block: "nearest" });
  }

  function recent() {
    const section = root.querySelector<HTMLElement>("[data-snapshots]")!;
    section.hidden = !snapshots.length;
    section.innerHTML = `<div><strong>Recent checks</strong><button class="text-button" type="button">Clear all</button></div>
      <p>These snapshots clear when you leave this page. Select one to check it again.</p>
      ${snapshots.map((s, i) => `<button type="button" data-check="${i}">
        <span>${html(s.network.name)}<small>${html(s.time)}</small></span>
        <span>${html(s.amount)}<small>${html(s.input || (s.currency === "native" ? "Native coin" : s.currency))}</small></span>
      </button>`).join("")}`;
    section.querySelector("button")!.onclick = () => { snapshots = []; recent(); };
    section.querySelectorAll<HTMLButtonElement>("[data-check]").forEach((button, i) => {
      button.onclick = () => {
        const row = snapshots[i];
        chosen = row.network;
        selected = row.currency;
        filter = "all";
        query = "";
        explore(row.input);
        root.scrollIntoView({ block: "start" });
      };
    });
  }

  function details(input = "") {
    const network = chosen;
    const evm = "chainId" in network;
    const tokens = evm ? tokensFor(catalog, network) : [];
    const preset = tokens.find(t => t.contract === selected);
    const custom = evm && selected === "custom";
    const payable = evm && network.transfers && (selected === "native" || !!preset);
    const panel = root.querySelector<HTMLElement>("[data-network-details]")!;
    panel.innerHTML = `
      <div class="network-heading"><h2>${html(network.name)}</h2>
      <span class="tag">${evm ? "CHAIN ID " + network.chainId : "WATCH ONLY"}</span></div>
      <form autocomplete="off">
      ${evm ? assetPicker(network, tokens, selected) : ""}
      ${preset ? `<div class="network-address"><span>Token contract</span><code>${html(preset.contract)}</code></div>` : ""}
      ${custom ? `<label>ERC-20 contract address<input id="asset-contract" spellcheck="false" placeholder="0x…" maxlength="42" required></label>
        <p>Verify the contract with the issuer. Anyone can copy a token symbol.</p>` : ""}
      ${evm ? `<div class="network-address"><span>Card address · Ethereum profile</span>
        <code>${html(address ?? "Initialize your Ethereum card profile first.")}</code></div>
        <p>The same public address links your activity across EVM networks.</p>
        ${payable ? '<p class="asset-caution" data-enabled>Check transfer availability before receiving funds.</p>'
        : '<p class="asset-caution">Balance only. Wallet cannot send this asset. Avoid deposits.</p>'}`
        : `<p>Check an existing ${html(network.symbol)} account. Your card cannot create or sign for this address.</p>
        <label>Public address<input id="watch-address" spellcheck="false" placeholder="${html(network.exampleHint)}" maxlength="128" required></label>
        <p class="asset-caution">Only paste a public address. Never enter private keys or recovery words.</p>`}
      <div id="asset-balance" role="status"></div>
      ${!owner || (evm && !address) ? `<p>${evm
        ? "Open an initialized IPI Card or set up all three profiles. One Ethereum key provides your address across EVM networks."
        : "Connect an initialized IPI Card to check external balances."}</p>` : ""}
      <div class="asset-actions">
        <button id="asset-check" class="button primary" ${!owner || (evm && !address) ? "disabled" : ""}>Check balance</button>
        ${!owner || (evm && !address) ? '<button type="button" class="button secondary" id="asset-card">Open IPI Card →</button>' : ""}
        ${payable && address ? '<button type="button" id="asset-transfer" class="button secondary">Transfer details →</button>' : ""}
      </div>
      <p class="asset-privacy">Checking shares this public address with the selected network provider.</p>
      </form>`;
    const form = panel.querySelector("form")!;
    const setup = form.querySelector<HTMLButtonElement>("#asset-card");
    if (setup) setup.onclick = openCard;
    const field = form.querySelector("input");
    const result = form.querySelector<HTMLElement>("#asset-balance")!;
    const check = form.querySelector<HTMLButtonElement>("#asset-check")!;
    const picker = form.querySelector("select");
    if (picker) picker.onchange = () => {
      selected = picker.value;
      details();
      panel.querySelector("select")?.focus();
    };
    const transfer = form.querySelector<HTMLButtonElement>("#asset-transfer");
    if (transfer && payable) {
      const asset = currency(network, preset);
      transfer.onclick = () => openTransfer(asset);
      const mode = form.querySelector<HTMLElement>("[data-enabled]")!;
      void window.ipiDesktop.payments.mainnetEnabled({ chainId: asset.chainId, contract: asset.contract })
        .then(enabled => {
          if (!form.isConnected) return;
          if (!enabled) {
            mode.textContent = "Preview only. Sending this asset is disabled on this installation.";
            transfer.textContent = "Preview transfer →";
          } else if (!connected) {
            mode.textContent = "Connect the matching card to prepare a transfer.";
          } else {
            mode.textContent = "Real funds. Verify the network and asset before transferring.";
          }
        }).catch(() => { mode.textContent = "Transfer status unavailable. Avoid deposits."; });
    }
    let version = 0;
    if (field) {
      field.value = input;
      field.oninput = () => {
        version++;
        result.textContent = "";
        check.disabled = !owner || (evm && !address);
      };
    }

    form.onsubmit = async event => {
      event.preventDefault();
      if (check.disabled || !owner) return;
      const request = ++version;
      const raw = field?.value.trim() ?? "";
      const active = () => form.isConnected && request === version;
      check.disabled = true;
      result.textContent = "Checking…";
      try {
        let amount: string;
        let reference: string;
        if (evm) {
          if (!address) throw new Error("Ethereum profile unavailable");
          const contract = custom ? raw : preset?.contract ?? null;
          const row = await api.evmBalance(owner, address, { chainId: network.chainId, contract });
          if (row.address !== address || row.chainId !== network.chainId ||
              row.contract?.toLowerCase() !== contract?.toLowerCase()) throw new Error("Unexpected asset response");
          amount = formatUnits(row.balance, row.decimals, row.symbol) + (row.known ? "" : " · Unverified token");
          reference = row.contract ?? "";
        } else {
          const row = await api.watchBalance(owner, network.id, raw);
          if (row.id !== network.id) throw new Error("Unexpected network response");
          amount = formatUnits(row.balance, network.decimals, network.symbol);
          reference = row.address;
        }
        if (!active()) return;
        const time = new Date().toLocaleTimeString();
        result.innerHTML = `<small>Balance at ${html(time)}</small><strong>${html(amount)}</strong>
          ${field ? `<code>${html(reference)}</code>` : ""}`;
        const snapshot = { network, currency: selected, input: field ? reference : "", amount, time };
        snapshots = [snapshot, ...snapshots.filter(s => s.network !== network || s.currency !== selected || s.input !== snapshot.input)].slice(0, 20);
        recent();
      } catch (error) {
        if (active()) result.textContent = "Balance unavailable. " + paymentError(error);
      } finally {
        if (active()) check.disabled = false;
      }
    };
  }

  function explore(input = "") {
    root.innerHTML = `<div class="network-layout"><section class="form-panel network-browser">
      <label>Find a network or token<input type="search" id="network-search" autocomplete="off" spellcheck="false" placeholder="Name, symbol or chain ID"></label>
      <div class="network-filters">
        <button data-filter="all">All ${networks.length}</button>
        <button data-filter="evm">EVM ${catalog.evm.length}</button>
        <button data-filter="watch">Watch ${catalog.watch.length}</button>
      </div>
      <div class="network-list" aria-label="Networks"></div>
      </section>
      <div><section class="form-panel" data-network-details></section>
      <section data-snapshots hidden></section></div></div>`;
    const search = root.querySelector<HTMLInputElement>("#network-search")!;
    const list = root.querySelector<HTMLElement>(".network-list")!;
    const filters = root.querySelectorAll<HTMLButtonElement>("[data-filter]");
    function draw(changed = false) {
      filters.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === filter)));
      const term = query.trim().toLowerCase();
      list.replaceChildren();
      let matchesCurrent = false;
      for (const network of networks) {
        const evm = "chainId" in network;
        if (filter !== "all" && filter !== (evm ? "evm" : "watch")) continue;
        const label = [network.name, network.symbol, evm ? String(network.chainId) : network.id];
        const match = label.some(value => value.toLowerCase().includes(term));
        const exact = label.some(value => value.toLowerCase() === term);
        const tokens = term && evm && !exact ? tokensFor(catalog, network) : [];
        const token = tokens.find(t => t.symbol.toLowerCase() === term || t.contract.toLowerCase() === term)
          ?? (match ? undefined : tokens.find(t => t.symbol.toLowerCase().includes(term)));
        if (!match && !token) continue;
        if (chosen === network && (!token || token.contract === selected)) matchesCurrent = true;
        const button = document.createElement("button");
        button.dataset.network = key(network);
        button.setAttribute("aria-pressed", String(chosen === network));
        button.innerHTML = `<span>${html(network.name)}<small>${evm ? "EVM · " + network.chainId : "Watch only"}</small></span>
          <strong>${html(token?.symbol ?? network.symbol)}</strong>`;
        button.onclick = () => {
          chosen = network;
          selected = token?.contract ?? "native";
          list.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
          button.setAttribute("aria-pressed", "true");
          details();
        };
        list.append(button);
      }
      const first = list.querySelector("button");
      if (!first) {
        list.textContent = "No matching networks.";
        root.querySelector("[data-network-details]")!.textContent = "Try another name, ticker or chain ID.";
      } else if (changed && (!matchesCurrent || !root.querySelector("#asset-check"))) {
        first.click();
      }
    }
    search.value = query;
    search.oninput = () => { query = search.value; draw(true); };
    filters.forEach(button => {
      button.onclick = () => { filter = button.dataset.filter!; draw(true); };
    });
    draw();
    details(input);
    recent();
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }
  explore();
}
