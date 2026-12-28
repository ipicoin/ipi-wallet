<script lang="ts">
  import { flushSync, onMount, tick, untrack } from "svelte";
  import { Button, Input } from "rom-ui/controls";
  import type { NativeAddresses } from "../electron/native-coins";
  import type { Selection } from "./payments";
  import { icon } from "./icons";
  import { bitcoin, key, nativeFor, networkResults, type Choice, type Filter, type PortfolioActions, type Result, type Snapshot } from "./assets";
  import AssetDetails from "./AssetDetails.svelte";
  import Mainnet from "./Mainnet.svelte";
  import "./assets.css";

  const props: PortfolioActions = $props();
  const { owner, catalog, initial, portfolio, connected } = untrack(() => props);
  // This component is keyed to the current editor. Never reuse another card’s derived addresses.
  const addresses: NativeAddresses = {};
  const networks = networkResults(catalog, "all", "");
  const previews = networks.filter(row => row.mode === "card").length;
  const entry = initial ? networks.find(row => key(row.network) === initial.entry.networkKey) : networks[0];
  const filters = [
    { id: "all", label: "All " + networks.length, caption: "Card accounts first" },
    { id: "preview", label: "Card " + previews, caption: "Card accounts with transfer previews", title: "Card accounts with transfer previews" },
    { id: "evm", label: "EVM " + catalog.evm.length, caption: "Ethereum card profile" },
    { id: "watch", label: "Watch " + catalog.watch.length, caption: "External public addresses", title: "Check external public addresses" },
  ] as const;
  let filter = $state<Filter>("all");
  let query = $state("");
  let search = $state<HTMLInputElement | null>(null);
  let browser = $state<HTMLDivElement>();
  let list = $state<HTMLDivElement>();
  let choice = $state.raw<Choice | undefined>(entry && {
    network: entry.network,
    currency: initial?.custom ? "custom" : initial?.entry.contract ?? "native",
    input: initial?.custom ? initial.entry.contract! : "",
  });
  let snapshots = $state.raw<Snapshot[]>([]);
  let payment = $state.raw<{ profile: ChainAccountStatus; asset?: Selection; ready: boolean }>();
  const matches = $derived(networkResults(catalog, filter, query));
  // An unknown contract never identifies a network. Preserve the checksum until the user chooses one.
  const contract = $derived(!matches.length && (filter === "all" || filter === "evm") &&
    /^0x[0-9a-fA-F]{40}$/.test(query.trim()) ? query.trim() : "");
  const results = $derived(contract ? networkResults(catalog, "evm", "") : matches);
  const caption = $derived(contract ? "Choose a network for this contract" : query.trim()
    ? results.length + " matching network" + (results.length === 1 ? "" : "s") : filters.find(f => f.id === filter)?.caption);

  onMount(() => search?.focus({ preventScroll: true }));

  function describe({ network, mode, token }: Result) {
    const evm = "chainId" in network;
    const included = !contract && mode !== "watch" && ((catalog.base.includes(key(network)) && !token) ||
      portfolio.has({ networkKey: key(network), contract: token?.contract }));
    const label = included ? "In Overview" : mode === "watch" ? "Watch only" : contract || mode === "balance" ? "Balance only" : "Card";
    const coin = nativeFor(network);
    const profile = evm ? "EVM " + network.chainId : coin?.cosmosChain ?? (network === bitcoin || coin?.profile === "bitcoin" ? "BTC key" : "ETH key");
    return mode === "watch" ? label : label + " · " + profile;
  }
  function select({ network, mode, token }: Result) {
    return { network, input: contract, currency: contract ? "custom" : mode === "watch" ? "watch" : token?.contract ?? "native" };
  }
  async function searchFor(term: string, mode = filter) {
    filter = mode;
    query = term;
    if (contract || !results.length) {
      choice = undefined;
      return;
    }
    const current = results.find(row => row.network === choice?.network);
    const next = select(current && (!query.trim() || current.rank === results[0].rank) ? current : results[0]);
    if (choice?.network !== next.network || choice.currency !== next.currency) choice = next;
    await tick();
    scrollToChoice();
  }
  function scrollToChoice() {
    list?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: "nearest" });
  }
  async function changeCurrency(currency: string) {
    if (!choice) return;
    if (currency === "watch") filter = "watch";
    else if (filter === "watch" || (currency === "custom" && filter === "preview")) filter = "all";
    if ("chainId" in choice.network) query = "";
    choice = { network: choice.network, currency, input: "" };
    await tick();
    scrollToChoice();
    browser?.querySelector<HTMLButtonElement>("[data-network-details] button[role=combobox]")?.focus({ preventScroll: true });
  }
  function remember(snapshot: Snapshot) {
    snapshots = [snapshot, ...snapshots.filter(s => s.network !== snapshot.network ||
      s.currency !== snapshot.currency || s.input !== snapshot.input)].slice(0, 20);
  }
  function clearChecks() {
    snapshots = [];
    portfolio.clearChecks();
  }
  async function restore(row: Snapshot) {
    choice = { ...row };
    filter = row.currency === "watch" ? "watch" : "all";
    query = "";
    await tick();
    scrollToChoice();
    browser?.scrollIntoView({ block: "start" });
  }
  function transfer(profile: ChainAccountStatus, address: string, asset?: Selection) {
    if (!owner || !address || !browser?.isConnected) return;
    browser.parentElement?.scrollIntoView({ block: "nearest" });
    payment = { profile: { ...profile, address }, asset, ready: connected && catalog.reviews[profile.chain] };
  }
  async function back() {
    payment = undefined;
    await tick();
    scrollToChoice();
  }
</script>

{#if !entry}
  Account unavailable. Close this panel and try again.
{:else if payment && owner}
  <Mainnet {owner} {...payment} back restart={back} refresh={clearChecks} />
{:else}
  <div class="network-layout" class:saved-account={initial} bind:this={browser}>
    {#if !initial}
      <section class="form-panel network-browser">
        <label for="network-search">Find a network or token
          <span class="network-search-field">{@html icon("search")}
            <Input type="search" id="network-search" autocomplete="off" spellcheck="false" placeholder="Name, ticker, ID or contract"
              title="Search by name, symbol, chain ID or contract" bind:ref={search} value={query} oninput={event => searchFor(event.currentTarget.value)} />
          </span>
        </label>
        <div class="network-filters" role="group" aria-label="Filter networks">
          {#each filters as item}
            <Button size="content" variant="ghost" data-filter={item.id} title={"title" in item ? item.title : undefined}
              aria-pressed={item.id === filter} onclick={() => searchFor(query, item.id)}>{item.label}</Button>
          {/each}
        </div>
        <div class="network-count" role="status">{caption}</div>
        <div class="network-list" role="group" aria-label="Networks" bind:this={list}>
          {#each results as result (key(result.network))}
            <Button size="content" variant="ghost" data-network={key(result.network)} data-mode={result.mode}
              aria-pressed={choice?.network === result.network} onclick={() => flushSync(() => { choice = select(result); })}>
              <span>{result.network.name}<small>{describe(result)}</small></span>
              <strong>{result.token?.symbol ?? result.network.symbol}</strong>
            </Button>
          {:else}
            No matching networks.
          {/each}
        </div>
      </section>
    {/if}
    <div>
      <section class="form-panel" data-network-details>
        {#if choice}
          {#key choice}<AssetDetails {...props} {addresses} {choice} {changeCurrency} {remember} {transfer} />{/key}
        {:else if contract}
          Select the network where this ERC-20 contract is deployed. Custom tokens support balance checks only.
        {:else}
          Try another name, ticker or chain ID.
        {/if}
      </section>
      <section data-snapshots hidden={!snapshots.length}>
        <div><strong>Recent checks</strong><Button class="text-button" variant="ghost" onclick={clearChecks}>Clear all</Button></div>
        <p>These snapshots clear when you leave this page. Select one to check it again.</p>
        {#each snapshots as row, i}
          <Button size="content" variant="ghost" data-check={i} onclick={() => restore(row)}>
            <span>{row.network.name}<small>{row.time}</small></span>
            <span>{row.amount}<small>{row.input || (row.currency === "native" ? "Card account" : row.currency)}</small></span>
          </Button>
        {/each}
      </section>
    </div>
  </div>
{/if}
