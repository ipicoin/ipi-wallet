// Keep the full 18-decimal precision in reviews and receipts, including a single aipi.
export const formatIpi = (amount: string): string => {
  const padded = amount.padStart(19, "0");
  const whole = padded.slice(0, -18).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(-18).replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""} IPI`;
};

export function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? "").replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character]!);
}

export function formatNative(asset: "ethereum" | "bitcoin", units: string): string {
  const decimals = asset === "ethereum" ? 18 : 8;
  const padded = units.padStart(decimals + 1, "0");
  const fraction = padded.slice(-decimals).replace(/0+$/, "");
  return padded.slice(0, -decimals) + (fraction ? "." + fraction : "") + (asset === "ethereum" ? " ETH" : " BTC");
}
