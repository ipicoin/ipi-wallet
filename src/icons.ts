// Fixed 24px line art. No icon fonts or external renderer requests.
const paths = {
  overview: "M3 4a1 1 0 0 1 1-1h5v8H3ZM15 3h5a1 1 0 0 1 1 1v4h-6ZM3 16h6v5H4a1 1 0 0 1-1-1ZM15 13h6v7a1 1 0 0 1-1 1h-5Z",
  assets: "m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5",
  "send-card": "M5 19 19 5M6 5h13v13",
  "receive-card": "M19 5 5 19M5 6v13h13",
  vault: "M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2ZM8 12a4 4 0 1 0 8 0 4 4 0 0 0-8 0M12 6v2m0 8v2m-6-6h2m8 0h2",
  "send-vault": "M12 4H5q-2 0-2 2v12q0 2 2 2h7M9 12h13m-5-5 5 5-5 5",
  "receive-vault": "M12 4h7q2 0 2 2v12q0 2-2 2h-7M2 12h13M10 7l5 5-5 5",
  cards: "M3 6V5q0-2 2-2h13M2 10q0-2 2-2h16q2 0 2 2v9q0 2-2 2H4q-2 0-2-2ZM2 13h20M6 17h3",
  contacts: "M5 5a2 2 0 0 1 2-2h12v18H7a2 2 0 0 1-2-2ZM3 8h3m-3 8h3m4-6a2 2 0 1 1 4 0 2 2 0 0 1-4 0Zm-1 6q3-4 6 0",
  checkout: "M3 3h7v7H3Zm11 0h7v7h-7ZM3 14h7v7H3ZM14 14h3v3h-3v4m7-7v3m-3 4h3",
  hardware: "M2 6q0-2 2-2h16q2 0 2 2v12q0 2-2 2H4q-2 0-2-2ZM6 10h5v5H6Zm9-1q2 3 0 6m3-8q3 5 0 10",
  security: "m12 2 8 3v6q0 7-8 11-8-4-8-11V5Zm-4 10 3 3 5-6",
  settings: "m10 2-1 2.6-2 .95-2.7-.35-2 3.5L4 11v2l-1.7 2.3 2 3.5L7 18.45l2 .95 1 2.6h4l1-2.6 2-.95 2.7.35 2-3.5L20 13v-2l1.7-2.3-2-3.5-2.7.35-2-.95L14 2ZM8.5 12a3.5 3.5 0 1 0 7 0 3.5 3.5 0 1 0-7 0",
  moon: "M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10Z",
  sun: "M8 12a4 4 0 1 1 8 0 4 4 0 1 1-8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  refresh: "M20 5v6h-6m6 0a8 8 0 1 0-1.2 5.3",
  external: "M6 18 18 6M8 6h10v10",
  arrow: "M3 12h18m-6-6 6 6-6 6",
  copy: "M7 6V4a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-2M2 9a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z",
  search: "M3 10a7 7 0 1 1 14 0 7 7 0 1 1-14 0Zm12 5 6 6",
  minimize: "M4 12h16",
  maximize: "M5 5h14v14H5Z",
  restore: "M4 8h12v12H4Zm4 0V4h12v12h-4",
  close: "m5 5 14 14M19 5 5 19",
  check: "m4 12 5 5L20 6",
};

export function icon(name: keyof typeof paths): string {
  return `<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`;
}
