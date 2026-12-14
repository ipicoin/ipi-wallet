import "./assets.css";
import QRCode from "qrcode";
import { NATIVE_COINS, type NativeCoin, type NativeAddresses } from "../electron/native-coins";
import type { AssetCatalog, EvmCurrency } from "../electron/evm-types";
import { escapeHtml as html, formatUnits } from "./format";
import { bindMainnet, mainnetPanel } from "./payments";
import { paymentError } from "./recipients";

type CardNetwork = AssetCatalog["evm"][number];
type Network = CardNetwork | AssetCatalog["watch"][number];
type Token = AssetCatalog["tokens"][number];
type Snapshot = { network: Network; currency: string; input: string; amount: string; time: string };
// Bitcoin has a dedicated applet and balance API. It is never a watch target.
const bitcoin = { id: "bitcoin", name: "Bitcoin", symbol: "BTC", decimals: 8, exampleHint: "bc1q…" };
const key = (n: Network) => "chainId" in n ? "evm-" + n.chainId : n.id;
const nativeFor = (network: Network) => "chainId" in network || network === bitcoin ? undefined
  : NATIVE_COINS.find(coin => coin.id === network.id);
const hasTransfers = (network: Network) => "chainId" in network ? network.transfers : network === bitcoin || !!nativeFor(network);

export function supportsReview(profile: ChainAccountStatus): boolean {
  return profile.initialized && !!profile.publicKey && !!profile.address && !!profile.credentialSalt &&
    profile.profile === profile.chain + "-mainnet-v2" && profile.security.supported &&
    profile.security.recoverySupported && profile.security.state !== "blocked";
}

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
  root: HTMLElement, owner: string | null, profiles: Record<"ethereum" | "bitcoin", ChainAccountStatus>, connected: boolean, openCard: () => void,
) {
  const api = window.ipiDesktop.assets;
  let catalog: AssetCatalog;
  let addresses: NativeAddresses = {};
  try {
    catalog = await api.catalog();
    if (!catalog.evm.length) throw new Error("Missing network catalogue");
  } catch {
    root.textContent = "Network list unavailable. Open the desktop wallet and try again.";
    return;
  }
  if (!root.isConnected) return;
  if (owner) {
    try { addresses = await api.nativeAddresses(owner); }
    catch { /* The dedicated Bitcoin and Ethereum accounts remain available. */ }
    if (!root.isConnected) return;
  }
  const networks: Network[] = [catalog.evm[0], bitcoin, ...catalog.evm.slice(1), ...catalog.watch];
  const previews = new Set(networks.filter(hasTransfers));
  const ethereum = profiles.ethereum;
  let chosen: Network = catalog.evm[0];
  let selected = "native";
  let filter = "all";
  let query = "";
  let snapshots: Snapshot[] = [];

  function openTransfer(profile: ChainAccountStatus, address: string, asset?: EvmCurrency | NativeCoin) {
    if (!owner || !address) return;
    const account = { ...profile, address };
    root.innerHTML = `<button type="button" class="text-button" id="assets-back">← Networks &amp; tokens</button>
      ${mainnetPanel(profile.chain, connected && supportsReview(profile), asset)}`;
    root.querySelector<HTMLButtonElement>("#assets-back")!.onclick = () => explore();
    void bindMainnet(owner, account, explore, () => { snapshots = []; }, asset);
    root.scrollIntoView({ block: "nearest" });
  }

  function recent() {
    const section = root.querySelector<HTMLElement>("[data-snapshots]")!;
    section.hidden = !snapshots.length;
    section.innerHTML = `<div><strong>Recent checks</strong><button class="text-button" type="button">Clear all</button></div>
      <p>These snapshots clear when you leave this page. Select one to check it again.</p>
      ${snapshots.map((s, i) => `<button type="button" data-check="${i}">
        <span>${html(s.network.name)}<small>${html(s.time)}</small></span>
        <span>${html(s.amount)}<small>${html(s.input || (s.currency === "native" ? "Card account" : s.currency))}</small></span>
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
    const coin = nativeFor(network);
    const card = coin && selected !== "watch" ? coin : undefined;
    const profile = evm ? ethereum : network === bitcoin ? profiles.bitcoin : card ? profiles[card.profile] : undefined;
    const address = owner && profile?.initialized ? card ? addresses[card.id] : profile.address : null;
    const payable = evm ? network.transfers && (selected === "native" || !!preset) : !!profile;
    const ready = profile && supportsReview(profile);
    const needsCard = !owner || (!!profile && !address);
    const symbol = preset?.symbol ?? network.symbol;
    const panel = root.querySelector<HTMLElement>("[data-network-details]")!;
    panel.innerHTML = `
      <div class="network-heading"><h2>${html(network.name)}</h2>
      <span class="tag">${evm ? "CHAIN ID " + network.chainId : profile ? "CARD ACCOUNT" : "WATCH ONLY"}</span></div>
      <form autocomplete="off">
      ${evm ? assetPicker(network, tokens, selected) : coin ? `<label>Account<select id="native-mode">
        <option value="native" ${card ? "selected" : ""}>My card · ${html(coin.symbol)}</option>
        <option value="watch" ${card ? "" : "selected"}>Watch an external address</option>
      </select></label>` : ""}
      ${preset ? `<div class="network-address"><span>Token contract</span><code>${html(preset.contract)}</code></div>` : ""}
      ${custom ? `<label>ERC-20 contract address<input id="asset-contract" spellcheck="false" placeholder="0x…" maxlength="42" required></label>
        <p>Verify the contract with the issuer. Anyone can copy a token symbol.</p>` : ""}
      ${profile ? `<div class="network-address card-address"><span>${custom ? "Account" : html(symbol)} address · ${profile.chain === "ethereum" ? "Ethereum" : "Bitcoin"} card profile</span>
          <code id="native-address">${html(address ?? "Open the matching card profile first.")}</code>
          ${address ? `<div class="native-tools">
            <button type="button" class="text-button" id="native-copy">Copy address</button>
            <button type="button" class="text-button" id="native-show" aria-expanded="false">Show QR</button>
          </div><div class="native-qr" hidden><canvas role="img" aria-label="${html(network.name)} card address"></canvas>
            <p>${html(network.name)} · Address only. Confirm the network independently before use.</p></div>` : ""}</div>
          ${card ? `<p>${html(card.instructions)}</p>` : network === bitcoin
            ? "<p>Use Bitcoin Mainnet. Transfers require one confirmed input and a native SegWit recipient.</p>" : ""}
          ${payable ? '<p class="asset-caution" role="status" data-enabled>Check transfer availability before receiving funds.</p>'
          : '<p class="asset-caution">Balance only. Wallet cannot send this asset. Avoid deposits.</p>'}`
        : `<p>Check an existing ${html(network.symbol)} account. Wallet cannot sign for an external address.</p>
        <label>Public address<input id="watch-address" spellcheck="false" placeholder="${html("exampleHint" in network ? network.exampleHint : "")}" maxlength="128" required></label>
        <p class="asset-caution">Only paste a public address. Never enter private keys or recovery words.</p>`}
      <div id="asset-balance" role="status"></div>
      ${needsCard ? `<p>${profile ? "Open an initialized IPI Card or set up all three profiles."
        : "Connect an initialized IPI Card to check external balances."}</p>` : ""}
      <div class="asset-actions">
        <button id="asset-check" class="button primary" ${needsCard ? "disabled" : ""}>Check balance</button>
        ${needsCard ? '<button type="button" class="button secondary" id="asset-card">Open IPI Card →</button>' : ""}
        ${!evm && network.id === "solana" ? `<button id="solana-tokens" class="button secondary" type="button" ${needsCard ? "disabled" : ""}>Check SPL tokens</button>` : ""}
        ${payable && ready && address ? '<button type="button" id="asset-transfer" class="button secondary">Transfer details →</button>' : ""}
      </div>
      <p class="asset-privacy">${profile ? "Reusing a card key links activity across networks. " : ""}Checking shares this public address with the selected network provider.</p>
      </form>`;
    const form = panel.querySelector("form")!;
    if (address && owner) {
      const copy = form.querySelector<HTMLButtonElement>("#native-copy")!;
      const show = form.querySelector<HTMLButtonElement>("#native-show")!;
      const holder = form.querySelector<HTMLElement>(".native-qr")!;
      copy.onclick = async () => {
        try {
          if (card) await api.copyNative(owner, card.id, address);
          else await window.ipiDesktop.copyAddress(address);
          copy.textContent = "Address copied";
        } catch { copy.textContent = "Copy unavailable"; }
      };
      show.onclick = async () => {
        show.disabled = true;
        try {
          if (holder.hidden) await QRCode.toCanvas(holder.querySelector("canvas")!, address, { width: 202, margin: 4 });
          holder.hidden = !holder.hidden;
          show.textContent = holder.hidden ? "Show QR" : "Hide QR";
          show.setAttribute("aria-expanded", String(!holder.hidden));
        } catch { show.textContent = "QR unavailable"; }
        finally { show.disabled = false; }
      };
    }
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
    if (payable && address && !ready) {
      form.querySelector("[data-enabled]")!.textContent =
        "This profile cannot sign. Check its recovery support and status on IPI Card. Avoid deposits.";
    }
    const transfer = form.querySelector<HTMLButtonElement>("#asset-transfer");
    if (transfer && payable && address && profile) {
      const asset = evm ? currency(network, preset) : card;
      const selection = card ? { native: card.id } : evm ? { chainId: network.chainId, contract: preset?.contract ?? null } : undefined;
      transfer.onclick = () => openTransfer(profile, address, asset);
      const mode = form.querySelector<HTMLElement>("[data-enabled]")!;
      void window.ipiDesktop.payments.mainnetEnabled(selection)
        .then(enabled => {
          if (!form.isConnected) return;
          if (!connected) {
            mode.textContent = "Connect the matching card to prepare a transfer.";
            transfer.textContent = "Session activity →";
          } else if (!enabled) {
            mode.textContent = "Preview only. Sending this asset is disabled on this installation.";
            transfer.textContent = "Preview transfer →";
          } else {
            mode.textContent = "Real funds. Verify the network and asset before transferring.";
          }
        }).catch(() => { mode.textContent = "Transfer status unavailable. Avoid deposits."; });
    }
    const spl = form.querySelector<HTMLButtonElement>("#solana-tokens");
    let version = 0;
    function loading(busy: boolean) {
      check.disabled = busy || needsCard;
      if (spl) spl.disabled = busy || needsCard;
    }
    if (field) {
      field.value = input;
      field.oninput = () => {
        version++;
        result.textContent = "";
        loading(false);
      };
    }

    async function read(tokensOnly: boolean) {
      if (check.disabled || !owner || !form.reportValidity()) return;
      const request = ++version;
      const raw = field?.value.trim() ?? address ?? "";
      const active = () => form.isConnected && request === version;
      loading(true);
      result.textContent = "Checking…";
      try {
        if (tokensOnly) {
          if (evm || network.id !== "solana") return;
          const rows = await api.solanaTokens(owner, raw);
          if (!active()) return;
          result.innerHTML = rows.length ? `<small>Token balances · verify each mint independently</small>
            <code>${html(raw)}</code>` + rows.map(row => `<div class="spl-balance"><strong>${html(formatUnits(row.balance, row.decimals, row.program))}</strong>
              <code>${html(row.mint)}</code></div>`).join("") : "No nonzero SPL token balances found.";
          return;
        }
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
        } else if (network === bitcoin) {
          if (!address) throw new Error("Bitcoin profile unavailable");
          const row = await window.ipiDesktop.getChainBalance("bitcoin", address);
          if (row.chain !== "bitcoin" || row.address !== address) throw new Error("Unexpected Bitcoin response");
          amount = formatUnits(row.amount, bitcoin.decimals, bitcoin.symbol);
          reference = row.address;
        } else {
          const row = await api.watchBalance(owner, network.id, raw);
          if (row.id !== network.id || (card && row.address !== address)) throw new Error("Unexpected network response");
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
        if (active()) loading(false);
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      void read(false);
    };
    if (spl) spl.onclick = () => void read(true);
  }

  function explore(input = "") {
    root.innerHTML = `<div class="network-layout"><section class="form-panel network-browser">
      <label>Find a network or token<input type="search" id="network-search" autocomplete="off" spellcheck="false" placeholder="Name, symbol or chain ID"></label>
      <div class="network-filters">
        <button data-filter="all">All ${networks.length}</button>
        <button data-filter="preview" title="Networks with transfer previews">Preview ${previews.size}</button>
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
        const native = !evm && NATIVE_COINS.some(c => c.id === network.id);
        if (filter === "preview" ? !previews.has(network) : filter !== "all" && (network === bitcoin || filter !== (evm ? "evm" : "watch"))) continue;
        const label = [network.name, network.symbol, evm ? String(network.chainId) : network.id];
        const match = label.some(value => value.toLowerCase().includes(term));
        const exact = label.some(value => value.toLowerCase() === term);
        const tokens = term && evm && !exact ? tokensFor(catalog, network) : [];
        const token = tokens.find(t => t.symbol.toLowerCase() === term || t.contract.toLowerCase() === term)
          ?? (match ? undefined : tokens.find(t => t.symbol.toLowerCase().includes(term)));
        if (!match && !token) continue;
        if (chosen === network && (!token || token.contract === selected) &&
            (!native || filter !== "watch" || selected === "watch") &&
            (filter !== "preview" || (selected !== "watch" && selected !== "custom"))) matchesCurrent = true;
        const button = document.createElement("button");
        button.dataset.network = key(network);
        button.setAttribute("aria-pressed", String(chosen === network));
        button.innerHTML = `<span>${html(network.name)}<small>${evm ? "EVM · " + network.chainId : native ? "Card or watch" : network === bitcoin ? "Card" : "Watch only"}</small></span>
          <strong>${html(token?.symbol ?? network.symbol)}</strong>`;
        button.onclick = () => {
          chosen = network;
          selected = native && filter === "watch" ? "watch" : token?.contract ?? "native";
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
