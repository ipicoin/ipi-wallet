import "./assets.css";
import { icon } from "./icons";
import QRCode from "qrcode";
import { NATIVE_COINS, type NativeCoin, type NativeAddresses } from "../electron/native-coins";
import type { AssetCatalog, EvmCurrency } from "../electron/evm-types";
import { escapeHtml as html, formatUnits } from "./format";
import { bindMainnet, mainnetPanel } from "./payments";
import { paymentError } from "./recipients";
import type { PortfolioEntry, ResolvedPortfolioEntry } from "./portfolio-accounts";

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
  return profile.installed && profile.initialized && !!profile.publicKey && !!profile.address && !!profile.credentialSalt &&
    profile.profile === profile.chain + "-mainnet-v2" && profile.security.supported &&
    profile.security.recoverySupported && profile.security.state !== "blocked";
}

function tokensFor(catalog: AssetCatalog, network: CardNetwork) {
  return catalog.tokens.filter(t => t.chainId === network.chainId).sort((a, b) => a.symbol.localeCompare(b.symbol));
}

type Filter = "all" | "preview" | "evm" | "watch";
type Result = { network: Network; mode: "card" | "balance" | "watch"; token?: Token; rank: number };
type PortfolioActions = {
  catalog: AssetCatalog;
  initial?: ResolvedPortfolioEntry;
  has: (entry: PortfolioEntry) => boolean;
  change: (entry: PortfolioEntry, add: boolean) => void;
  checked: (entry: PortfolioEntry, amount: string, time: string) => void;
  clearChecks: (entry?: PortfolioEntry) => void;
};

// Keep native account matches ahead of wrapped tokens (BTC vs WBTC) and
// chain IDs ahead of substring matches. A search never queries a provider.
export function networkResults(catalog: AssetCatalog, filter: Filter, query: string): Result[] {
  const term = query.trim().toLowerCase();
  const networks = [...catalog.evm.filter(n => n.chainId === 1), bitcoin, ...catalog.watch, ...catalog.evm.filter(n => n.chainId !== 1)];
  const results: Result[] = [];
  for (const network of networks) {
    const evm = "chainId" in network;
    const transfers = hasTransfers(network);
    if ((filter === "preview" && !transfers) || (filter === "evm" && !evm) ||
      (filter === "watch" && (evm || network === bitcoin))) continue;
    const mode = filter === "watch" ? "watch" : transfers ? "card" : evm ? "balance" : "watch";
    const labels = [network.name, network.symbol, evm ? String(network.chainId) : network.id].map(v => v.toLowerCase());
    const cosmosChain = nativeFor(network)?.cosmosChain;
    if (cosmosChain) labels.push(cosmosChain.toLowerCase());
    const exact = !!term && labels.includes(term);
    const match = labels.some(value => value.includes(term));
    const tokens = term && evm && !exact ? tokensFor(catalog, network) : [];
    const exactToken = tokens.find(t => t.symbol.toLowerCase() === term || t.contract.toLowerCase() === term);
    const token = exactToken ?? (match ? undefined : tokens.find(t => t.symbol.toLowerCase().includes(term)));
    if (!match && !token) continue;
    const rank = (exact ? 0 : exactToken ? 3 : match ? 6 : 9) + (mode === "card" ? 0 : mode === "balance" ? 1 : 2);
    results.push({ network, mode, token, rank });
  }
  return results.sort((a, b) => a.rank - b.rank);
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
  portfolio: PortfolioActions,
) {
  const api = window.ipiDesktop.assets;
  const { catalog, initial } = portfolio;
  const addresses: NativeAddresses = {};
  const networks = networkResults(catalog, "all", "");
  const previews = networks.filter(row => row.mode === "card").length;
  const ethereum = profiles.ethereum;
  const entry = initial ? networks.find(row => key(row.network) === initial.entry.networkKey) : networks[0];
  if (!entry) {
    root.textContent = "Account unavailable. Close this panel and try again.";
    return;
  }
  let chosen = entry.network;
  let selected = initial?.custom ? "custom" : initial?.entry.contract ?? "native";
  let filter: Filter = "all";
  let query = "";
  let snapshots: Snapshot[] = [];

  function openTransfer(profile: ChainAccountStatus, address: string, asset?: EvmCurrency | NativeCoin) {
    if (!owner || !address) return;
    const account = { ...profile, address };
    root.innerHTML = `<button type="button" class="text-button" id="assets-back">← Back to account</button>
      ${mainnetPanel(profile.chain, connected && supportsReview(profile), asset)}`;
    root.querySelector<HTMLButtonElement>("#assets-back")!.onclick = () => explore();
    void bindMainnet(owner, account, () => explore(), () => { snapshots = []; portfolio.clearChecks(); }, asset);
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
    section.querySelector("button")!.onclick = () => { snapshots = []; portfolio.clearChecks(); recent(); };
    section.querySelectorAll<HTMLButtonElement>("[data-check]").forEach((button, i) => {
      button.onclick = () => {
        const row = snapshots[i];
        chosen = row.network;
        selected = row.currency;
        filter = selected === "watch" ? "watch" : "all";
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
    const panel = root.querySelector<HTMLElement>("[data-network-details]")!;
    if (card && owner && profile?.initialized && !Object.hasOwn(addresses, card.id)) {
      // Only derive the selected address. A second selection or a card event
      // removes this pending node, so an older result cannot replace it.
      const pending = document.createElement("p");
      pending.textContent = "Reading card address…";
      panel.replaceChildren(pending);
      void api.nativeAddresses(owner, [card.id]).then(result => result[card.id], () => undefined).then(value => {
        if (!pending.isConnected) return;
        addresses[card.id] = value;
        details(input);
      });
      return;
    }
    const address = owner && profile?.installed && profile.initialized && profile.address && profile.publicKey
      ? card ? addresses[card.id] : profile.address : null;
    const payable = evm ? network.transfers && (selected === "native" || !!preset) : !!profile;
    const ready = profile && supportsReview(profile);
    const needsCard = !owner || (!!profile && !address);
    const unavailable = card && owner && profile?.initialized && !address;
    panel.innerHTML = `
      <div class="network-heading"><h2>${html(initial?.entry.contract ? initial.symbol + " · " + network.name : network.name)}</h2>
      <span class="tag">MAINNET · ${evm ? "CHAIN ID " + network.chainId : profile ? "CARD ACCOUNT" : "WATCH ONLY"}</span></div>
      <form autocomplete="off">
      ${initial ? "" : evm ? assetPicker(network, tokens, selected) : coin ? `<label>Account<select id="native-mode">
        <option value="native" ${card ? "selected" : ""}>My card · ${html(coin.symbol)}</option>
        <option value="watch" ${card ? "" : "selected"}>Watch an external address</option>
      </select></label>` : ""}
      ${preset ? `<div class="network-address"><span>Token contract</span><code>${html(preset.contract)}</code></div>` : ""}
      ${custom ? `<label>ERC-20 contract address<input id="asset-contract" spellcheck="false" placeholder="0x…" maxlength="42" ${initial ? "readonly" : ""} required></label>
        <p>Verify the contract with the issuer. Anyone can copy a token symbol.</p>` : ""}
      ${profile ? '<div data-membership></div>' : ""}
      ${profile ? `<div class="network-address card-address"><span>${html(card ? card.symbol + " address" : "Your address")} · ${profile.chain === "ethereum" ? "Ethereum" : "Bitcoin"} card profile</span>
          <code id="native-address">${html(address ?? (unavailable ? "Card address unavailable." : "Open the matching card profile first."))}</code>
          ${address ? `<div class="native-tools">
            <button type="button" class="text-button" id="native-copy">Copy address</button>
            <button type="button" class="text-button" id="native-show" aria-expanded="false">Show QR</button>
          </div><div class="native-qr" hidden><canvas role="img" aria-label="${html(network.name)} mainnet card address"></canvas>
            <p>${html(network.name)} Mainnet · Address only. Confirm the network independently before use.</p></div>` : ""}</div>
          ${card ? `<p>${html(card.instructions)}</p>` : network === bitcoin
            ? "<p>Use Bitcoin Mainnet. Transfers require one confirmed input and a native SegWit recipient.</p>" : ""}
          ${payable ? '<p class="asset-caution" role="status" data-enabled>Check transfer availability before receiving funds.</p>'
          : '<p class="asset-caution">Balance only. Wallet cannot send this asset. Avoid deposits.</p>'}`
        : `<p>Check an existing ${html(network.symbol)} account. Wallet cannot sign for an external address.</p>
        <label>Public address<input id="watch-address" spellcheck="false" placeholder="${html("exampleHint" in network ? network.exampleHint : "")}" maxlength="128" required></label>
        <p class="asset-caution">Only paste a public address. Never enter private keys or recovery words.</p>`}
      <div id="asset-balance" role="status"></div>
      ${needsCard ? `<p>${unavailable ? "Check the connected card and reopen this account."
        : profile ? "Open an initialized IPI Card or set up all three profiles."
        : "Connect an initialized IPI Card to check external balances."}</p>` : ""}
      <div class="asset-actions">
        <button id="asset-check" class="button primary" ${needsCard ? "disabled" : ""}>Check balance</button>
        ${needsCard ? '<button type="button" class="button secondary" id="asset-card">Open IPI Card →</button>' : ""}
        ${!evm && network.id === "solana" ? `<button id="solana-tokens" class="button secondary" type="button" ${needsCard ? "disabled" : ""}>Check SPL tokens</button>` : ""}
        ${payable && ready && address ? '<button type="button" id="asset-transfer" class="button secondary" disabled>Checking access…</button>' : ""}
      </div>
      <p class="asset-privacy">${profile ? "Reusing a card key links activity across networks. " : ""}Checking shares this public address with the selected network provider.</p>
      </form>`;
    const form = panel.querySelector("form")!;
    if (address && owner) {
      const copy = form.querySelector<HTMLButtonElement>("#native-copy")!;
      const show = form.querySelector<HTMLButtonElement>("#native-show")!;
      const holder = form.querySelector<HTMLElement>(".native-qr")!;
      copy.onclick = async () => {
        if (!form.isConnected) return;
        copy.disabled = true;
        try {
          if (card) await api.copyNative(owner, card.id, address);
          else await window.ipiDesktop.copyAddress(address);
          copy.textContent = "Address copied";
        } catch { copy.textContent = "Copy unavailable"; }
        finally { copy.disabled = false; }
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
    const membership = form.querySelector<HTMLElement>("[data-membership]");
    function showMembership(verified?: PortfolioEntry) {
      if (!membership) return;
      if (network === bitcoin || (evm && network.chainId === 1 && selected === "native")) {
        membership.textContent = "Included in Card accounts";
        return;
      }
      const target = initial?.entry ?? (custom ? verified : { networkKey: key(network), contract: preset?.contract });
      if (!target) {
        membership.textContent = "Check the balance to validate this contract before adding it.";
        return;
      }
      const added = portfolio.has(target);
      if (added && !initial) {
        membership.textContent = "Already in Card accounts";
        return;
      }
      membership.innerHTML = added
        ? '<button type="button" class="text-button" id="portfolio-remove">Hide from Overview</button><small>Your keys and funds stay unchanged.</small>'
        : `<button type="button" class="button primary" id="portfolio-add" ${needsCard ? "disabled" : ""}>+ Add to Overview</button>
           <small>${owner ? "Saved for this card on this computer." : "Connect an initialized card to save this account."}</small>`;
      membership.querySelector("button")!.onclick = () => {
        if (!form.isConnected || !owner || (!added && needsCard)) return;
        if (custom && !added && field?.value.trim().toLowerCase() !== target.contract?.toLowerCase()) return;
        portfolio.change(target, !added);
      };
    }
    showMembership();
    const picker = form.querySelector("select");
    if (picker) picker.onchange = () => {
      selected = picker.value;
      if (selected === "watch") filter = "watch";
      else if (filter === "watch" || (selected === "custom" && filter === "preview")) filter = "all";
      // The dropdown may have replaced a token or contract selected by search.
      if (evm) query = "";
      explore();
      root.querySelector<HTMLSelectElement>("[data-network-details] select")?.focus({ preventScroll: true });
    };
    if (payable && address && !ready) {
      form.querySelector("[data-enabled]")!.textContent =
        "This profile cannot sign. Check its recovery support and status on IPI Card. Avoid deposits.";
    }
    const transfer = form.querySelector<HTMLButtonElement>("#asset-transfer");
    if (transfer && payable && address && profile) {
      const asset = evm ? currency(network, preset) : card;
      const selection = card ? { native: card.id } : evm ? { chainId: network.chainId, contract: preset?.contract ?? null } : undefined;
      transfer.onclick = () => {
        if (form.isConnected && !transfer.disabled) openTransfer(profile, address, asset);
      };
      const mode = form.querySelector<HTMLElement>("[data-enabled]")!;
      void window.ipiDesktop.payments.mainnetEnabled(selection)
        .then(enabled => {
          if (!form.isConnected) return;
          transfer.disabled = false;
          if (!connected) {
            mode.textContent = "Card disconnected. Connect the matching card to prepare a transfer.";
            transfer.textContent = "Session activity →";
          } else if (enabled !== true) {
            mode.textContent = "Preview only. Sending this asset is disabled on this installation.";
            transfer.textContent = "Preview transfer →";
          } else {
            mode.textContent = "Real funds. Verify the network and asset before transferring.";
            transfer.textContent = "Prepare transfer →";
          }
        }).catch(() => {
          if (!form.isConnected) return;
          mode.textContent = "Transfer status unavailable. Avoid deposits.";
          transfer.textContent = "Transfer unavailable";
        });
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
        if (custom) showMembership();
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
      if (evm || card) portfolio.clearChecks({ networkKey: key(network), contract: custom ? raw : preset?.contract });
      if (custom) showMembership();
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
        let target: PortfolioEntry | undefined;
        if (evm) {
          if (!address) throw new Error("Ethereum profile unavailable");
          const contract = custom ? raw : preset?.contract ?? null;
          const row = await api.evmBalance(owner, address, { chainId: network.chainId, contract });
          if (row.address !== address || row.chainId !== network.chainId ||
              row.contract?.toLowerCase() !== contract?.toLowerCase()) throw new Error("Unexpected asset response");
          amount = formatUnits(row.balance, row.decimals, row.symbol) + (row.known ? "" : " · Unverified token");
          reference = row.contract ?? "";
          target = { networkKey: key(network), contract: row.contract ?? undefined };
          if (custom && !row.known) target.customSymbol = row.symbol;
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
          if (card) target = { networkKey: card.id };
        }
        if (!active()) return;
        const time = new Date().toLocaleTimeString();
        if (target) {
          portfolio.checked(target, amount, time);
          if (custom) showMembership(target);
        }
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
    if (initial) {
      root.innerHTML = `<div class="network-layout saved-account"><section class="form-panel" data-network-details></section>
        <section data-snapshots hidden></section></div>`;
      details(initial.custom ? initial.entry.contract : "");
      return;
    }
    root.innerHTML = `<div class="network-layout"><section class="form-panel network-browser">
      <label>Find a network or token
        <span class="network-search-field">${icon("search")}<input type="search" id="network-search" autocomplete="off" spellcheck="false" placeholder="Name, ticker, ID or contract" title="Search by name, symbol, chain ID or contract"></span>
      </label>
      <div class="network-filters" role="group" aria-label="Filter networks">
        <button data-filter="all">All ${networks.length}</button>
        <button data-filter="preview" title="Card accounts with transfer previews">Card ${previews}</button>
        <button data-filter="evm">EVM ${catalog.evm.length}</button>
        <button data-filter="watch" title="Check external public addresses">Watch ${catalog.watch.length}</button>
      </div>
      <div class="network-count" role="status"></div>
      <div class="network-list" role="group" aria-label="Networks"></div>
      </section>
      <div><section class="form-panel" data-network-details></section>
      <section data-snapshots hidden></section></div></div>`;
    const search = root.querySelector<HTMLInputElement>("#network-search")!;
    const list = root.querySelector<HTMLElement>(".network-list")!;
    const count = root.querySelector<HTMLElement>(".network-count")!;
    const filters = root.querySelectorAll<HTMLButtonElement>("[data-filter]");
    function draw(changed = false) {
      filters.forEach(button => button.setAttribute("aria-pressed", String(button.dataset.filter === filter)));
      let results = networkResults(catalog, filter, query);
      // An unknown contract does not identify a chain. Keep its original
      // checksum and require an explicit network before offering a lookup.
      const contract = !results.length && (filter === "all" || filter === "evm") &&
        /^0x[0-9a-fA-F]{40}$/.test(query.trim()) ? query.trim() : "";
      if (contract) results = networkResults(catalog, "evm", "");
      count.textContent = contract ? "Choose a network for this contract" : query.trim() ? `${results.length} matching network${results.length === 1 ? "" : "s"}`
        : { all: "Card accounts first", preview: "Card accounts with transfer previews",
          evm: "Ethereum card profile", watch: "External public addresses" }[filter];
      list.replaceChildren();
      for (const { network, mode, token } of results) {
        const evm = "chainId" in network;
        const included = !contract && mode !== "watch" && (network === bitcoin || (evm && network.chainId === 1 && !token) ||
          portfolio.has({ networkKey: key(network), contract: token?.contract }));
        const label = included ? "In Overview" : mode === "watch" ? "Watch only" : contract || mode === "balance" ? "Balance only" : "Card";
        const coin = nativeFor(network);
        const profile = evm ? "EVM " + network.chainId : coin?.cosmosChain ??
          (network === bitcoin || coin?.profile === "bitcoin" ? "BTC key" : "ETH key");
        const button = document.createElement("button");
        button.dataset.network = key(network);
        button.dataset.mode = mode;
        button.setAttribute("aria-pressed", String(!contract && chosen === network));
        button.innerHTML = `<span>${html(network.name)}<small>${label}${mode === "watch" ? "" : " · " + html(profile)}</small></span>
          <strong>${html(token?.symbol ?? network.symbol)}</strong>`;
        button.onclick = () => {
          chosen = network;
          selected = contract ? "custom" : mode === "watch" ? "watch" : token?.contract ?? "native";
          list.querySelector('[aria-pressed="true"]')?.setAttribute("aria-pressed", "false");
          button.setAttribute("aria-pressed", "true");
          details(contract);
        };
        list.append(button);
      }
      const first = list.querySelector("button");
      if (contract) {
        root.querySelector("[data-network-details]")!.textContent = "Select the network where this ERC-20 contract is deployed. Custom tokens support balance checks only.";
      } else if (!first) {
        list.textContent = "No matching networks.";
        root.querySelector("[data-network-details]")!.textContent = "Try another name, ticker or chain ID.";
      } else if (changed) {
        const current = results.find(row => row.network === chosen);
        const keep = current && (!query.trim() || current.rank === results[0].rank);
        const next = keep ? current : results[0];
        const nextCurrency = next.mode === "watch" ? "watch" : next.token?.contract ?? "native";
        if (next.network !== chosen || selected !== nextCurrency || !root.querySelector("#asset-check")) {
          list.querySelectorAll("button")[results.indexOf(next)].click();
        }
        list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
      }
    }
    search.value = query;
    search.oninput = () => { query = search.value; draw(true); };
    filters.forEach(button => {
      button.onclick = () => { filter = button.dataset.filter as Filter; draw(true); };
    });
    draw();
    details(input);
    recent();
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }
  explore();
}
