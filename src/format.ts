// Keep all 256 bits of a token balance without converting through floating point.
export function formatUnits(units: string, decimals: number, symbol: string): string {
  if (typeof units !== "string" || !/^\d+$/.test(units)) throw new Error("Invalid base units");
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 255) throw new Error("Invalid asset precision");
  const padded = units.padStart(decimals + 1, "0");
  const point = padded.length - decimals;
  const whole = padded.slice(0, point).replace(/^0+(?=\d)/, "");
  const fraction = padded.slice(point).replace(/0+$/, "");
  return `${whole}${fraction ? `.${fraction}` : ""} ${symbol}`;
}

export const formatIpi = (amount: string): string => formatUnits(amount, 18, "IPI");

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
  return asset === "ethereum" ? formatUnits(units, 18, "ETH") : formatUnits(units, 8, "BTC");
}
