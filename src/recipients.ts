import type { Asset, Contact, IncomingPage } from "../electron/wallet-types";
import { escapeHtml as html, formatIpi } from "./format";

const networks = { ipi: "IPI Testnet", ethereum: "Ethereum", bitcoin: "Bitcoin" };
export type OpenSend = (asset: Asset, recipient: string, amount?: string) => void;

export const contactsView = `<div class="send-layout recipients-layout">
  <section class="book"><h2>Saved recipients</h2>
    <label class="sr-only" for="find-contact">Search contacts</label>
    <input type="search" id="find-contact" placeholder="Search by name or address" autocomplete="off">
    <div id="book-list">Loading contacts…</div>
  </section>
  <form class="form-panel" id="edit-contact">
    <h3>Add a recipient</h3>
    <label>Name<input name="name" maxlength="64" required autocomplete="off"></label>
    <label>Network<select name="asset"><option value="ipi">IPI Testnet</option><option value="ethereum">Ethereum Mainnet</option><option value="bitcoin">Bitcoin Mainnet</option></select></label>
    <label>Address<input name="address" maxlength="90" autocomplete="off" spellcheck="false" required></label>
    <p>Names and addresses stay on this computer in an unencrypted file for this IPI account.</p>
    <div class="inline-actions"><button class="button primary">Save recipient</button><button type="reset" class="button secondary" hidden>Cancel</button></div>
    <p role="status"></p>
  </form>
</div>`;

export async function bindContacts(owner: string, send: OpenSend): Promise<void> {
  const form = document.querySelector<HTMLFormElement>("#edit-contact")!;
  if (!form) return;
  const list = document.querySelector<HTMLElement>("#book-list")!;
  const search = document.querySelector<HTMLInputElement>("#find-contact")!;
  const name = form.querySelector<HTMLInputElement>('[name="name"]')!;
  const asset = form.querySelector<HTMLSelectElement>("select")!;
  const address = form.querySelector<HTMLInputElement>('[name="address"]')!;
  const feedback = form.querySelector("p[role]")!;
  const submit = form.querySelector("button")!;
  const cancel = form.querySelector<HTMLButtonElement>('[type="reset"]')!;
  const title = form.querySelector("h3")!;
  let editing: string | undefined;
  let removing: string | undefined;
  let rows: Contact[] = [];
  let busy = false;

  function render(): void {
    const query = search.value.toLowerCase().trim();
    const matches = rows.filter(row => [row.name, row.address, networks[row.asset]].some(text => text.toLowerCase().includes(query)));
    list.innerHTML = matches.map(row => `<article class="contact-row">
      <div><strong>${html(row.name)}</strong><small>${networks[row.asset]}</small></div>
      <code>${html(row.address)}</code>
      <div class="inline-actions" data-id="${html(row.id)}">${removing === row.id
        ? '<button class="button secondary danger" data-action="remove">Confirm removal</button><button class="text-button" data-action="keep">Cancel</button>'
        : '<button class="button secondary" data-action="send">Send</button><button class="text-button" data-action="edit">Edit</button><button class="text-button" data-action="ask">Remove</button>'}
      </div></article>`).join("") || (rows.length ? "No matching contacts." : "No recipients saved for this card yet.");
  }
  async function change(operation: () => Promise<Contact[]>, message: string): Promise<void> {
    if (busy) return;
    busy = submit.disabled = true;
    try {
      rows = await operation();
      if (!form.isConnected) return;
      if (message) { form.reset(); search.value = ""; }
      removing = undefined;
      feedback.textContent = message;
      render();
    } catch (error) {
      feedback.textContent = paymentError(error);
      if (!message) list.textContent = "Address book unavailable.";
    } finally { busy = submit.disabled = false; }
  }
  search.addEventListener("input", () => { removing = undefined; render(); });
  list.addEventListener("click", event => {
    const button = (event.target as Element).closest("button");
    if (busy || !button) return;
    const row = rows.find(item => item.id === button.parentElement?.dataset.id);
    if (!row) return;
    const action = button.dataset.action;
    if (action === "send") return send(row.asset, row.address);
    if (action === "remove" && removing === row.id) {
      void change(() => window.ipiDesktop.payments.removeContact(owner, row.id), "Recipient removed.");
      return;
    }
    removing = action === "ask" ? row.id : undefined;
    if (action === "edit") {
      editing = row.id;
      name.value = row.name;
      address.value = row.address;
      asset.value = row.asset;
      title.textContent = "Edit recipient";
      cancel.hidden = false;
      feedback.textContent = "";
      name.focus();
    }
    render();
  });
  form.addEventListener("reset", () => {
    editing = undefined;
    title.textContent = "Add a recipient";
    cancel.hidden = true;
    feedback.textContent = "";
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    void change(() => window.ipiDesktop.payments.saveContact(owner, {
      id: editing, name: name.value, asset: asset.value as Asset, address: address.value,
    }), "Recipient saved.");
  });
  await change(() => window.ipiDesktop.payments.contacts(owner), "");
}

export function paymentError(error: unknown): string {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, "") : "Operation unavailable. Please try again.";
}

export async function attachRecipients(form: HTMLFormElement, owner: string, asset: Asset): Promise<void> {
  const recipient = form.querySelector<HTMLInputElement>("#send-recipient");
  if (!recipient) return;
  try {
    const matches = (await window.ipiDesktop.payments.contacts(owner)).filter(row => row.asset === asset);
    if (!form.isConnected || !matches.length) return;
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Saved recipients");
    select.add(new Option("Choose a saved recipient", ""));
    for (const row of matches) select.add(new Option(row.name + " · " + row.address.slice(-8), row.address));
    select.addEventListener("change", () => {
      if (select.value && !recipient.readOnly && !recipient.disabled) {
        recipient.value = select.value;
        recipient.dispatchEvent(new Event("input", { bubbles: true }));
      }
      select.value = "";
    });
    const label = document.createElement("label");
    label.textContent = "Address book";
    label.append(select);
    recipient.closest("label")!.before(label);
  } catch { /* The full address can still be entered manually. */ }
}

export function bindIncoming(owner: string): void {
  const panel = document.querySelector<HTMLElement>("#incoming-payments");
  if (!panel) return;
  const view = panel.querySelector<HTMLElement>("[data-incoming]")!;
  let revision = 0;
  async function load(page: number): Promise<void> {
    const current = ++revision;
    view.textContent = "Looking up transfers on IPI Testnet…";
    let result: IncomingPage;
    try {
      result = await window.ipiDesktop.payments.incoming(owner, page);
    } catch {
      if (current !== revision || !panel!.isConnected) return;
      view.innerHTML = '<p>Transfer index unavailable. Your balance is queried separately.</p><button class="button secondary">Try again</button>';
      view.querySelector("button")!.onclick = () => void load(page);
      return;
    }
    if (current !== revision || !panel!.isConnected) return;
    view.innerHTML = result.payments.map(row => `<details class="transfer-row">
      <summary><span class="transfer-target">From ${html(row.sender.slice(0, 8))}…${html(row.sender.slice(-6))}</span>
      <strong>+${formatIpi(row.amount)}</strong><time>${html(new Date(row.timestamp).toLocaleString())}</time>
      <span class="transfer-state confirmed">Received</span></summary>
      <div class="transfer-detail"><dl><dt>Sender</dt><dd><code>${html(row.sender)}</code></dd>
        <dt>Block</dt><dd>${html(row.height)}</dd><dt>Transaction hash</dt><dd><code>${html(row.txHash)}</code></dd></dl></div></details>`
    ).join("") || "No incoming IPI transfers on this page.";
    const actions = document.createElement("div");
    actions.className = "inline-actions";
    for (const [label, target] of [["Newer", page - 1], ["Refresh", 1], ["Older", page + 1]] as const) {
      if (target < 1 || (target > page && !result.more)) continue;
      const button = document.createElement("button");
      button.className = "button secondary";
      button.textContent = label;
      button.onclick = () => void load(target);
      actions.append(button);
    }
    view.append(actions);
  }
  panel.addEventListener("toggle", () => {
    if (panel.hasAttribute("open") && !revision) void load(1);
  });
}
