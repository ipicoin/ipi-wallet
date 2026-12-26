import { IPI_NETWORK_NAME } from "../electron/ipi-network";
import "./contacts.css";
import type { Asset, CardBook, CardContactsInfo, Contact, IncomingPage, NewContact } from "../electron/wallet-types";
import { deriveCardCredential, deriveContactsCredential, normalizeCardPassword } from "./card-kdf";
import { escapeHtml as html, formatIpi } from "./format";
import { icon } from "./icons";

const networks = { ipi: IPI_NETWORK_NAME, ethereum: "Ethereum Mainnet", bitcoin: "Bitcoin Mainnet" };
const limit = 200;
export type OpenSend = (asset: Asset, recipient: string, amount?: string) => void;

export const contactsView = `<div id="contacts-view">
  <div class="book-tabs" role="tablist" aria-label="Contact storage">
    <button id="book-card" role="tab" aria-controls="contacts-panel">${icon("hardware")} On card</button>
    <button id="book-local" role="tab" aria-controls="contacts-panel">${icon("contacts")} Local</button>
  </div>
  <div id="contacts-panel" role="tabpanel"></div>
</div>`;

type Book = {
  rows: Contact[];
  save(item: NewContact): Promise<Contact[]>;
  remove(id: string): Promise<Contact[]>;
  lock?: () => void;
};

function unavailable(panel: HTMLElement, title: string, explanation: string): void {
  panel.innerHTML = `<div class="contact-notice" role="status">${icon("hardware")}
    <div><h2>${html(title)}</h2><p>${html(explanation)}</p></div></div>`;
}

export async function bindContacts(account: AccountStatus, send: OpenSend): Promise<void> {
  const view = document.querySelector<HTMLElement>("#contacts-view");
  if (!view || !account.address) return;
  const owner = account.address;
  const { cardContacts: card, payments } = window.ipiDesktop;
  const onCard = view.querySelector<HTMLButtonElement>("#book-card")!;
  const local = view.querySelector<HTMLButtonElement>("#book-local")!;
  const container = view.querySelector<HTMLElement>("#contacts-panel")!;
  if (!card) onCard.hidden = true;

  // Each selection owns a fresh panel. Late replies cannot repopulate the
  // replaced view after a lock, card change or navigation.
  const select = async (tab: HTMLButtonElement, lock = false): Promise<void> => {
    const isCard = tab === onCard;
    view.dataset.storage = isCard ? "card" : "local";
    for (const button of [onCard, local]) {
      button.setAttribute("aria-selected", String(tab === button));
      button.tabIndex = tab === button ? 0 : -1;
    }
    container.setAttribute("aria-labelledby", tab.id);
    const panel = document.createElement("div");
    panel.innerHTML = '<p class="book-wait" role="status">Opening contacts…</p>';
    container.replaceChildren(panel);
    if (lock) {
      try { await card.lock(); }
      catch {
        if (panel.isConnected) unavailable(panel, "Lock could not be confirmed", "Remove the card and close Wallet before continuing.");
        return;
      }
    }
    if (!panel.isConnected) return;
    if (isCard) {
      if (!account.cardConnected) {
        unavailable(panel, "Card disconnected", "Insert the matching IPI Card into a trusted contact reader to open encrypted contacts.");
        return;
      }
      await openCard(panel, account, owner, send, () => void select(onCard, true));
    } else {
      try {
        const rows = await payments.contacts(owner);
        if (panel.isConnected) renderBook(panel, send, {
          rows, save: item => payments.saveContact(owner, item), remove: id => payments.removeContact(owner, id),
        });
      } catch (error) {
        if (panel.isConnected) unavailable(panel, "Local contacts unavailable", paymentError(error));
      }
    }
  };

  for (const tab of [onCard, local]) {
    tab.onclick = () => {
      if (tab.getAttribute("aria-selected") !== "true") void select(tab, tab === local && account.cardConnected && !!card);
    };
    tab.onkeydown = event => {
      if (!card || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const next = event.key === "Home" ? onCard : event.key === "End" ? local : tab === local ? onCard : local;
      next.focus();
      next.click();
    };
  }
  await select(card ? onCard : local);
}

async function openCard(
  panel: HTMLElement, account: AccountStatus, owner: string, send: OpenSend, lock: () => void, errorMessage = "",
): Promise<void> {
  const card = window.ipiDesktop.cardContacts;
  let info: CardContactsInfo;
  try { info = await card.info(owner); }
  catch {
    if (panel.isConnected) unavailable(panel, "Card contacts unavailable", "Check the card and reader. Reopen Contacts to try again.");
    return;
  }
  if (!panel.isConnected) return;
  if (info.state === "missing") {
    unavailable(panel, "Contacts applet unavailable", "This card needs a compatible Contacts applet. Local contacts are stored separately and remain unencrypted.");
    return;
  }
  if (info.contactless) {
    unavailable(panel, "Insert your card", "Use a trusted contact reader. Contactless access to the encrypted address book is disabled.");
    return;
  }
  if (info.state === "blocked" || (info.state === "active" && !info.tries)) {
    unavailable(panel, "Contacts blocked", "No Contacts Password attempts remain. The wallet cannot recover this address book.");
    return;
  }
  const setup = info.state === "factory";
  const ipiSalt = account.credentialSalt;
  if (setup && (!ipiSalt || account.security.state === "blocked" || !account.security.supported)) {
    unavailable(panel, "Card verification required", "Open Security and check the IPI card profile before setting up contacts.");
    return;
  }
  const salt = info.salt;
  panel.innerHTML = `<div class="contact-gate">
    <section class="book-intro">
      <span class="book-seal">${icon("security")}</span>
      <h2>Encrypted contacts</h2>
      <p>Keep up to ${limit} recipients on this IPI Card. The local address book stays separate.</p>
      <p>Insert your card into a trusted contact reader and leave it in place while using Contacts.</p>
      <p class="book-warning"><strong>No password recovery.</strong> Ten consecutive failed attempts permanently block contacts. The Card Password and Recovery Password cannot restore them.</p>
    </section>
    <form class="form-panel" id="card-contact-auth" autocomplete="off">
      <h3>${setup ? "Set up card contacts" : "Unlock card contacts"}</h3>
      ${setup ? `<p>Verify the existing Card Password once, then choose a separate Contacts Password with 10 to 128 characters.</p>
        <label>Card Password<input type="password" id="book-verify" autocomplete="off" required></label>`
        : `<p>${info.tries} ${info.tries === 1 ? "attempt" : "attempts"} remaining</p>`}
      <label>Contacts Password<input type="password" id="book-password" autocomplete="off" required></label>
      ${setup ? '<label>Repeat Contacts Password<input type="password" id="book-repeat" autocomplete="off" required></label>' : ""}
      <button class="button primary wide">${setup ? "Set up contacts" : "Unlock contacts"}</button>
      <div role="alert" class="dialog-error">${html(errorMessage)}</div>
    </form>
  </div>`;
  const form = panel.querySelector<HTMLFormElement>("form")!;
  const submit = form.querySelector("button")!;
  const feedback = form.querySelector<HTMLElement>("[role=alert]")!;
  const password = form.querySelector<HTMLInputElement>("#book-password")!;
  if (errorMessage) password.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled || !form.isConnected) return;
    const raw = password.value;
    const repeated = form.querySelector<HTMLInputElement>("#book-repeat")?.value;
    const verify = form.querySelector<HTMLInputElement>("#book-verify")?.value ?? "";
    form.reset();
    submit.disabled = true;
    feedback.textContent = "";
    let submitted = false;
    try {
      if (setup && raw !== repeated) throw new Error("Contacts Passwords do not match.");
      if (setup && normalizeCardPassword(raw) === normalizeCardPassword(verify)) {
        throw new Error("Choose a Contacts Password different from your Card Password.");
      }
      const credential = await deriveContactsCredential(raw, salt);
      if (!form.isConnected) return;
      let snapshot: CardBook;
      if (setup) {
        if (!ipiSalt) throw new Error("Missing IPI credential salt.");
        const ipi = await deriveCardCredential(verify, account.profile, ipiSalt);
        if (!form.isConnected) return;
        submitted = true;
        snapshot = await card.initialize(owner, salt, credential, ipi, ipiSalt);
      } else {
        submitted = true;
        snapshot = await card.unlock(owner, salt, credential);
      }
      if (form.isConnected) renderBook(panel, send, cardBook(owner, snapshot, lock));
    } catch (error) {
      if (!form.isConnected) return;
      if (submitted) {
        await openCard(panel, account, owner, send, lock, paymentError(error));
      } else {
        submit.disabled = false;
        feedback.textContent = paymentError(error);
        password.focus();
      }
    }
  };
}

function cardBook(owner: string, { session, rows }: CardBook, lock: () => void): Book {
  const card = window.ipiDesktop.cardContacts;
  const update = (snapshot: CardBook): Contact[] => {
    session = snapshot.session;
    return snapshot.rows;
  };
  return {
    rows, lock,
    async save(item) { return update(await card.save(owner, session, item)); },
    async remove(id) { return update(await card.remove(owner, session, id)); },
  };
}

function renderBook(panel: HTMLElement, send: OpenSend, book: Book): void {
  panel.innerHTML = `<div class="book-bar">
    <div><strong>${book.lock ? "Encrypted on card" : "Local contacts"}</strong>
      <span id="book-count" role="status"></span></div>
    ${book.lock ? '<button type="button" class="button secondary" id="book-lock">Lock contacts</button>' : ""}
  </div>
  <p class="book-storage">${book.lock
    ? "Contacts lock when you leave this page or 3 minutes after opening or saving. Select Send to use an address."
    : "These names and addresses are saved unencrypted on this computer for this IPI account."}</p>
  <div class="send-layout recipients-layout">
  <section class="book"><h2>Saved recipients</h2>
    <label class="sr-only" for="find-contact">Search contacts</label>
    <input type="search" id="find-contact" placeholder="Search by name or address" autocomplete="off" spellcheck="false">
    <div id="book-list"></div>
  </section>
  <form class="form-panel" id="edit-contact" autocomplete="off">
    <h3>Add a recipient</h3>
    <label>Name<input name="name" maxlength="64" required autocomplete="off" spellcheck="false"></label>
    <label>Network<select name="asset"><option value="ipi">${IPI_NETWORK_NAME}</option><option value="ethereum">Ethereum Mainnet</option><option value="bitcoin">Bitcoin Mainnet</option></select></label>
    <label>Address<input name="address" autocomplete="off" spellcheck="false" required></label>
    <div class="inline-actions"><button class="button primary">Save recipient</button><button type="reset" class="button secondary" hidden>Cancel</button></div>
    <p role="status"></p>
  </form>
</div>`;
  if (book.lock) panel.querySelector<HTMLButtonElement>("#book-lock")!.onclick = book.lock;
  const count = panel.querySelector<HTMLElement>("#book-count")!;
  const form = panel.querySelector<HTMLFormElement>("#edit-contact")!;
  const list = panel.querySelector<HTMLElement>("#book-list")!;
  const search = panel.querySelector<HTMLInputElement>("#find-contact")!;
  const name = form.querySelector<HTMLInputElement>('[name="name"]')!;
  const asset = form.querySelector<HTMLSelectElement>("select")!;
  const address = form.querySelector<HTMLInputElement>('[name="address"]')!;
  const feedback = form.querySelector("p[role]")!;
  const submit = form.querySelector("button")!;
  const cancel = form.querySelector<HTMLButtonElement>('[type="reset"]')!;
  const title = form.querySelector("h3")!;
  let editing: string | undefined;
  let removing: string | undefined;
  let busy = false;

  function updateCapacity(): void {
    count.textContent = book.rows.length + " / " + limit;
    const full = !editing && book.rows.length >= limit;
    submit.disabled = busy || full;
    if (full) feedback.textContent = "All 200 slots are in use. Edit or remove an existing recipient.";
  }
  function render(): void {
    updateCapacity();
    const rows = book.rows;
    const query = search.value.toLowerCase().trim();
    const matches = rows.filter(row => [row.name, row.address, networks[row.asset]].some(text => text.toLowerCase().includes(query)));
    list.innerHTML = matches.map(row => `<article class="contact-row">
      <div><strong>${html(row.name)}</strong><small>${networks[row.asset]}</small></div>
      <code>${html(row.address)}</code>
      <div class="inline-actions" data-id="${html(row.id)}">${removing === row.id
        ? '<button class="button secondary danger" data-action="remove">Confirm removal</button><button class="text-button" data-action="keep">Cancel</button>'
        : '<button class="button secondary" data-action="send">Send</button><button class="text-button" data-action="edit">Edit</button><button class="text-button" data-action="ask">Remove</button>'}
      </div></article>`).join("") || (rows.length ? "No matching contacts." : "No recipients saved here yet.");
  }
  async function change(operation: () => Promise<Contact[]>, message: string): Promise<void> {
    if (busy || !form.isConnected) return;
    busy = submit.disabled = true;
    form.setAttribute("aria-busy", "true");
    try {
      const updated = await operation();
      if (!form.isConnected) return;
      book.rows = updated;
      form.reset(); search.value = "";
      removing = undefined;
      feedback.textContent = message;
      render();
    } catch (error) {
      feedback.textContent = paymentError(error);
    } finally { form.removeAttribute("aria-busy"); busy = false; updateCapacity(); }
  }
  search.addEventListener("input", () => { removing = undefined; render(); });
  list.addEventListener("click", event => {
    const button = (event.target as Element).closest("button");
    if (busy || !button || !form.isConnected) return;
    const row = book.rows.find(item => item.id === button.parentElement?.dataset.id);
    if (!row) return;
    const action = button.dataset.action;
    if (action === "send") return send(row.asset, row.address);
    if (action === "remove" && removing === row.id) {
      void change(() => book.remove(row.id), "Recipient removed.");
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
    updateCapacity();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (submit.disabled) return;
    void change(() => book.save({
      id: editing, name: name.value, asset: asset.value as Asset, address: address.value,
    }), "Recipient saved.");
  });
  render();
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
    label.textContent = "Local address book";
    label.append(select);
    recipient.closest("label")!.before(label);
  } catch { /* The full address can still be entered manually. */ }
}

export function bindIncoming(owner: string, shared?: { digital: string; load(page: number): Promise<IncomingPage> }): void {
  const panel = document.querySelector<HTMLElement>("#incoming-payments");
  if (!panel) return;
  const view = panel.querySelector<HTMLElement>("[data-incoming]")!;
  let revision = 0;
  async function load(page: number): Promise<void> {
    const current = ++revision;
    view.textContent = `Looking up ${shared ? "wallet " : ""}transfers on ${IPI_NETWORK_NAME}…`;
    let result: IncomingPage;
    try {
      result = shared ? await shared.load(page) : await window.ipiDesktop.payments.incoming(owner, page);
    } catch {
      if (current !== revision || !panel!.isConnected) return;
      view.innerHTML = '<p>Transfer index unavailable. Your balance is queried separately.</p><button class="button secondary">Try again</button>';
      view.querySelector("button")!.onclick = () => void load(page);
      return;
    }
    if (current !== revision || !panel!.isConnected) return;
    view.innerHTML = result.payments.map(row => `<details class="transfer-row">
      <summary><span class="transfer-target">${row.sender === shared?.digital ? "From IPI Digital" : `From ${html(row.sender.slice(0, 8))}…${html(row.sender.slice(-6))}`}</span>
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
