export const MAX_PORTFOLIO_BACKUP_BYTES = 256 * 1024;

export function downloadPortfolio(text: string) {
  const blob = new Blob([text], { type: "application/json" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = "ipi-account-list.json";
  window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  link.click();
}
