export async function outgoing(owner: string, page: number, latest?: CardTransfer) {
  let entries: CardTransfer[];
  try {
    entries = await window.ipiDesktop.listCardTransfers(owner, page);
  } catch (reason) {
    if (!latest) throw reason;
    entries = [latest];
  }
  return entries.filter(entry => entry.sender === owner);
}

// A full page may be the last one. Only probe local history, never the network.
export function hasOlder(owner: string, page: number) {
  return window.ipiDesktop.listCardTransfers(owner, page + 1)
    .then(rows => rows.some(row => row.sender === owner), () => true);
}
