<script lang="ts">
  import { onMount, tick } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { Button, ChoiceField, Input } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import type { ReviewedCatalog } from "../electron/portfolio";
  import { NATIVE_COINS } from "../electron/native-coins";
  import { assetIcon, cardTraces, catalogIcon, icon } from "./icons";
  import type { ViewName, AssetDetails } from "./main";
  import { type PortfolioEntry, type ResolvedPortfolioEntry, type PortfolioResult, openPortfolio } from "./portfolio-accounts";
  import PortfolioTransfer from "./PortfolioTransfer.svelte";
  import Assets from "./Assets.svelte";

  const { assets, active, account, profiles, caption, blockHeight, initialize, navigate, chooseAsset, ready, canInitialize }: {
    assets: AssetDetails[]; active: AssetDetails; account: AccountStatus;
    profiles: Record<"ethereum" | "bitcoin", ChainAccountStatus>;
    caption: string; blockHeight: string; initialize: () => void; navigate: (view: ViewName) => void;
    chooseAsset: (asset: AssetDetails["asset"]) => void; ready: boolean; canInitialize: boolean;
  } = $props();
  const blocked = $derived(active.security.state === "blocked");
  const owner = $derived(account.address);
  const api = window.ipiDesktop.assets;
  const identifier = (entry: PortfolioEntry) => entry.networkKey + (entry.contract ? ":" + entry.contract.toLowerCase() : "");
  const short = (value: string) => value.slice(0, 8) + "…" + value.slice(-6);
  let grid: HTMLDivElement;
  let catalog = $state.raw<ReviewedCatalog>();
  let records = $state.raw<ResolvedPortfolioEntry[]>([]);
  let addresses = $state.raw<Record<string, string | undefined>>({});
  let filter = $state("");
  let status = $state("");
  let editor = $state.raw<{ initial?: ResolvedPortfolioEntry }>();
  let error = $state("");
  let loading = false;
  const current = $derived(editor?.initial ? identifier(editor.initial.entry) : active.asset);
  const checked = new SvelteMap<string, { amount: string; time: string }>();
  let pending: { id: string; amount: string; time: string } | undefined;

  function row(item: ResolvedPortfolioEntry) {
    const { entry, name, symbol, network, custom } = item;
    const hint = catalog!.evm.find(row => entry.networkKey === "evm-" + row.chainId);
    const profile = NATIVE_COINS.find(coin => coin.id === entry.networkKey)?.profile ?? "ethereum";
    const address = hint ? profiles.ethereum.address : addresses[entry.networkKey];
    return {
      item, id: identifier(entry), network: entry.networkKey, symbol,
      label: entry.contract ? symbol : name,
      detail: entry.contract ? network + " · " + short(entry.contract) : "Mainnet",
      hint: !profiles[profile].initialized ? "Profile unavailable" : custom || hint?.transfers === false ? "Balance only"
        : address ? short(address) : hint ? "View account" : "Address unavailable",
    };
  }
  const rows = $derived(records.map(row));
  const groups = $derived.by(() => {
    const groups = new Map<string, typeof rows>([["evm-1", []]]);
    for (const row of rows) if (!row.item.entry.contract) groups.set(row.network, [row]);
    const loose: typeof rows = [];
    for (const row of rows) if (row.item.entry.contract) (groups.get(row.network) ?? loose).push(row);
    return { eth: groups.get("evm-1")!, extra: [...groups.entries()].filter(([id]) => id !== "evm-1").flatMap(([, group]) => group).concat(loose) };
  });
  const matches = (text: string) => text.toLowerCase().includes(filter.trim().toLowerCase());
  const visible = $derived(new Set([
    ...assets.filter(a => matches([a.name, a.symbol, a.network, a.address, a.formattedBalance].join(" "))).map(a => a.asset),
    ...rows.filter(r => matches([r.id, r.label, r.symbol, r.detail, r.hint, r.item.custom ? "unverified" : "", checked.get(r.id)?.amount].join(" "))).map(r => r.id),
  ]));

  onMount(() => { if (owner) void load(); });
  async function load() {
    const card = owner;
    if (loading || catalog) return;
    loading = true;
    try {
      const active = () => grid?.isConnected && card === owner;
      const [result, list] = await Promise.all([api.catalog(), card && openPortfolio(card, active)({ operation: "read" })]);
      if (!active()) return;
      if (!result.evm.length) throw new Error("Missing catalogue");
      catalog = result;
      if (list) redraw(list);
    } catch {
      status = "Could not load additional accounts for this card.";
      error = "Account details unavailable. Close this panel and try again.";
    } finally { loading = false; }
  }

  function redraw(list: PortfolioResult) {
    if (!grid?.isConnected || !owner) return;
    records = list.accounts;
    filter = "";
    status = rows.length !== list.entries.length ? "Some saved accounts are unavailable in this version." : "";
    const ids = rows.map(r => r.network).filter(id => !id.startsWith("evm-"));
    const snapshot = records;
    if (ids.length) void api.nativeAddresses(owner, ids).catch(() => ({})).then(result => {
      if (grid?.isConnected && snapshot === records) addresses = result;
    });
  }

  async function close(focus?: string) {
    editor = pending = undefined;
    await tick();
    const button = grid?.querySelector<HTMLButtonElement>(focus ? '[data-portfolio-key="' + focus + '"]' : "#open-assets");
    button?.focus({ preventScroll: true });
    button?.scrollIntoView({ block: "nearest" });
  }
  async function open(initial?: ResolvedPortfolioEntry) {
    pending = undefined;
    editor = { initial };
    error = "";
    void load();
    await tick();
    grid?.querySelector<HTMLButtonElement>("#close-assets")?.focus({ preventScroll: true });
    grid?.closest(".content")?.scrollTo(0, 0);
  }

  const portfolio = {
    has(entry: PortfolioEntry) { return rows.some(row => row.id === identifier(entry)); },
    checked(entry: PortfolioEntry, amount: string, time: string) {
      const id = identifier(entry);
      if (portfolio.has(entry)) checked.set(id, { amount, time });
      else pending = { id, amount, time };
    },
    clearChecks(entry?: PortfolioEntry) {
      pending = undefined;
      if (entry) checked.delete(identifier(entry));
      else checked.clear();
    },
    async change(entry: PortfolioEntry, adding: boolean) {
      const card = owner;
      const selection = editor;
      if (!card || !selection || !catalog) return;
      const active = () => grid?.isConnected && card === owner && selection === editor;
      const id = identifier(entry);
      try {
        const list = await openPortfolio(card, active)({ operation: adding ? "add" : "remove", entry });
        if (!active()) return;
        if (adding && pending?.id === id) checked.set(id, pending);
        else checked.delete(id);
        redraw(list);
        void close(adding ? id : undefined);
      } catch {
        if (active()) error = "Could not save your accounts. Check local storage and try again.";
      }
    },
  };

  function mark({ entry, custom }: ResolvedPortfolioEntry): string {
    if (!entry.contract && entry.networkKey === "xrp") return catalogIcon("xrp");
    if (!entry.contract && entry.networkKey === "evm-137") return catalogIcon("polygon");
    if (entry.networkKey === "evm-1" && !custom) {
      if (entry.contract === "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48") return catalogIcon("usdc");
      if (entry.contract === "0xdAC17F958D2ee523a2206206994597C13D831ec7") return catalogIcon("usdt");
    }
    return `<span aria-hidden="true" class="asset-icon additional">${icon(entry.contract ? "token" : "assets")}</span>`;
  }
</script>

{#snippet extra(r: ReturnType<typeof row>)}
  {@const selected = current === r.id}
  {@const balance = checked.get(r.id)}
  <Button size="content" variant="ghost" data-portfolio-key={r.id} data-symbol={r.symbol} data-hint={r.hint}
    class={["asset-row", selected && "selected", r.item.entry.contract && (r.network === "evm-1" || rows.some(item => item.id === r.network)) && "network-token"]}
    hidden={!visible.has(r.id)} aria-pressed={selected} onclick={() => open(r.item)}>
    {@html mark(r.item)}
    <div><strong>{r.label}</strong><small>{r.item.custom ? "Unverified · " : ""}{r.detail}</small></div>
    <div><strong data-amount>{balance?.amount ?? "— " + r.symbol}</strong><small data-caption>{balance ? "Checked " + balance.time : r.hint}</small></div>
  </Button>
{/snippet}

<div class="portfolio-card personal">
  {@html cardTraces(active.asset)}
  <div class="portfolio-top">
    <div class="asset-picker">
      <ChoiceField id="asset-select" label="Select asset" value={current} options={[
        { value: "ipi", label: IPI_NETWORK_NAME },
        { value: "ethereum", label: "ETH · Mainnet" },
        { value: "bitcoin", label: "BTC · Mainnet" },
        ...rows.map(row => ({ value: row.id, label: row.label + " · " +
          (row.item.entry.contract ? row.detail : row.symbol) + (row.item.custom ? " · Unverified" : "") })),
      ]} onchange={value => {
        const profile = assets.find(item => item.asset === value);
        if (profile) return chooseAsset(profile.asset);
        const target = rows.find(row => row.id === value);
        if (target) void open(target.item);
      }} />
    </div>
    {#if ready}
      <div class="portfolio-value" id="wallet-balance">{active.formattedBalance}</div>
      {#if active.asset === "ipi"}<div class="valuation"><strong id="wallet-balance-caption">{caption}</strong></div>
      {:else}<small>No fiat valuation for this asset</small>{/if}
    {:else}
      <h2>{!account.cardConnected ? "Connect your IPI Card" : canInitialize ? "Set up your card" : "Check your card"}</h2>
      <p>{!account.cardConnected ? "Insert or tap your card to see your balance and wallet address."
        : canInitialize ? "Initialize the remaining profiles to create your card addresses." : "Open IPI Card to check which applets are available."}</p>
    {/if}
    <div class="portfolio-actions">
      {#if !ready}
        {#if canInitialize}<Button class="button primary" id="initialize-selected" onclick={initialize}>Initialize entire card</Button>
        {:else}<Button class="button primary" id="open-card" onclick={() => navigate("hardware")}>{@html icon("hardware")} Open IPI Card</Button>{/if}
      {/if}
      <Button class={["button", ready ? "primary" : "secondary"]} variant={ready ? "default" : "secondary"} id="portfolio-receive" onclick={() => navigate("receive-card")} disabled={!ready}>
        {@html icon("receive-card")} Receive {active.symbol}
      </Button>
      <Button class="button secondary" variant="secondary" id="portfolio-send" onclick={() => navigate("send-card")} disabled={!ready}>{@html icon("send-card")} Send {active.symbol}</Button>
    </div>
  </div>
  {#if ready}
    <div class="portfolio-account">
      <div class="account-address"><span>{active.symbol} address</span><code id="wallet-address">{active.address}</code>
        <Button id="copy-wallet" class="text-button" variant="ghost" title="Copy address" aria-live="polite">{@html icon("copy")}<span>Copy</span></Button>
      </div>
      <span class="card-state" class:blocked class:online={!blocked && account.cardConnected}>{@html icon("security")}{blocked ? "Card blocked" : !account.cardConnected ? "Insert card to sign" : "Isolated key ready"}</span>
    </div>
  {/if}
</div>
<div class="portfolio-grid" bind:this={grid} data-mode={editor ? editor.initial ? "detail" : "add" : undefined}>
  <section class="asset-list">
    <div class="account-list-heading">
      <h2>Card accounts</h2>
      <Button class="text-button" variant="ghost" id="open-assets" aria-expanded={!!editor && !editor.initial} onclick={() => open()} aria-controls="account-editor">{@html icon("plus")} Add account</Button>
    </div>
    <Input id="filter-accounts" type="search" aria-label="Filter card accounts" placeholder="Find an account or token" autocomplete="off" hidden={!rows.length} bind:value={filter} />
    <div class="portfolio-status" role="status">{visible.size ? status : "No matching accounts."}</div>
    {#each assets as detail}
      <Button size="content" variant="ghost" class={["asset-row", current === detail.asset && "selected"]} hidden={!visible.has(detail.asset)} data-asset={detail.asset} aria-pressed={current === detail.asset}>
        {@html assetIcon(detail.asset)}
        <div><strong>{detail.name}</strong><small>{detail.asset === "ipi" ? IPI_NETWORK_NAME : detail.network}</small></div>
        <div><strong id="asset-balance-{detail.asset}">{detail.formattedBalance}</strong>
          <small>{detail.initialized ? detail.address ? detail.address.slice(0, 10) + "…" + detail.address.slice(-7) : "No account connected" : detail.installed ? "Ready to initialize" : account.cardConnected ? "Applet unavailable" : "Card disconnected"}</small></div>
      </Button>
      {#if detail.asset === "ethereum"}{#each groups.eth as r}{@render extra(r)}{/each}{/if}
    {/each}
    <div data-added-accounts>{#each groups.extra as r}{@render extra(r)}{/each}</div>
    <div data-transfer-list>
      {#if owner && catalog}
        {#key records}<PortfolioTransfer {owner} onMerged={redraw} />{/key}
      {/if}
    </div>
  </section>
  <section class="network-summary">
    <h2>Network details</h2>
    <div><span>Network</span><strong>{active.network}</strong></div>
    <div><span>Chain</span><strong>{active.chain}</strong></div>
    <div><span>Custody</span><strong>Dedicated card applet</strong></div>
    {#if active.asset === "ipi"}<div><span>Latest block</span><strong id="cosmos-height">{blockHeight}</strong></div>{/if}
  </section>
  <section id="account-editor" hidden={!editor}>
    {#if editor}
      <div class="account-editor-heading">
        <h2>{editor.initial ? "Account details" : "Add account or token"}</h2>
        <Button class="text-button" variant="ghost" id="close-assets" onclick={() => close(editor?.initial && current)}>{@html icon("close")} Close</Button>
      </div>
      <div role="alert" class="portfolio-error">{error}</div>
      <div id="assets">
        {#if catalog}
          {#key editor}
            <Assets {catalog} {portfolio} {owner} {profiles} connected={account.cardConnected} initial={editor.initial} openCard={() => navigate("hardware")} />
          {/key}
        {:else if !error}
          Loading…
        {/if}
      </div>
    {/if}
  </section>
</div>
