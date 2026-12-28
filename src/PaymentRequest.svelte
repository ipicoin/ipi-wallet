<script lang="ts">
  import { Button, Input, Textarea } from "rom-ui/controls";
  import { IPI_NETWORK_NAME } from "../electron/ipi-network";
  import { parseIpiRequest, readQrImage } from "./payment-qr";
  import { type OpenSend, paymentError } from "./recipients";

  const { openSend }: { openSend: OpenSend } = $props();
  let image = $state<HTMLInputElement | null>(null);
  let text = $state("");
  let busy = $state(false);
  let error = $state("");
  let revision = 0;

  function clear() {
    revision++;
    busy = false;
    error = text = "";
  }

  async function read(event: SubmitEvent & { currentTarget: HTMLFormElement }) {
    event.preventDefault();
    event.stopPropagation();
    const form = event.currentTarget;
    if (busy || !form.isConnected) return;
    const current = ++revision;
    const file = image?.files?.[0];
    const raw = text.trim();
    busy = true;
    error = "";
    try {
      if (!!file === !!raw) throw new Error("Choose one QR image or enter one payment request");
      const value = file ? (await readQrImage(file)).trim() : raw;
      if (current !== revision || !form.isConnected) return;
      const { address, amount } = parseIpiRequest(value);
      openSend("ipi", address, amount);
    } catch (cause) {
      if (current === revision && form.isConnected) error = paymentError(cause);
    } finally {
      if (current === revision) busy = false;
    }
  }
</script>

<form id="read-qr" class="form-panel" onreset={clear} onsubmit={read}>
  <h3>Payment request</h3>
  <p>Use a payment code for {IPI_NETWORK_NAME}. For a plain address, enter it in Send.</p>
  <label for="qr-files">QR image<Input type="file" id="qr-files" accept="image/png,image/jpeg,image/webp" disabled={busy} bind:ref={image} /></label>
  <label for="qr-text">Or paste the QR contents<Textarea id="qr-text" spellcheck="false" rows={3} maxlength={512} placeholder="ipi:ipi1…?chain=…" disabled={busy} bind:value={text} /></label>
  <div class="inline-actions">
    <Button type="submit" class="button primary" disabled={busy}>Read request</Button>
    <Button type="reset" class="button secondary" variant="secondary">Clear</Button>
  </div>
  <p role="status">{busy ? "Reading request…" : ""}</p>
  <div class="dialog-error" role="alert">{error}</div>
</form>
