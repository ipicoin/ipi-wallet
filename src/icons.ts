// Fixed 24px line art. No icon fonts or external renderer requests.
const paths = {
  plus: "M5 12h14M12 5v14",
  token: "M12 2a10 10 0 1 1 0 20 10 10 0 1 1 0-20Zm0 5 5 5-5 5-5-5Z",
  overview: "M3 4a1 1 0 0 1 1-1h5v8H3ZM15 3h5a1 1 0 0 1 1 1v4h-6ZM3 16h6v5H4a1 1 0 0 1-1-1ZM15 13h6v7a1 1 0 0 1-1 1h-5Z",
  assets: "m2 7 10-5 10 5-10 5Zm0 5 10 5 10-5M2 17l10 5 10-5",
  nfts: "M12 2 21 7v10l-9 5-9-5V7ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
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

// Use the same outlines in the account list and on the balance panel.
const assetMarks = {
  ipi: '<span class="ipi-mark"></span>',
  ethereum: `<svg viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 1 5.2 12.2 12 9.1Z"/>
    <path opacity=".68" d="M12 1v8.1l6.8 3.1Z"/>
    <path opacity=".82" d="M12 9.1 5.2 12.2 12 16.2Z"/>
    <path opacity=".45" d="M12 9.1v7.1l6.8-4Z"/>
    <path d="M5.2 13.6 12 23v-5.4Z"/>
    <path opacity=".68" d="M12 17.6V23l6.8-9.4Z"/>
  </svg>`,
  bitcoin: `<svg viewBox="0 0 24 24" fill="currentColor">
    <path transform="rotate(14 12 12)" fill-rule="evenodd"
      d="M9.6 1.8h1.9v2.8h1.6V1.8H15v3c2.6.4 4 1.6 4 3.7 0 1.5-.7 2.5-2.1 3.1 1.9.4 3 1.6 3 3.4 0 2.8-1.6 4.1-4.9 4.5v2.8h-1.9v-2.7h-1.6v2.7H9.6v-2.7H5l.4-2.4h1.4q.8 0 .8-.9V7.9q0-1-.9-1H5V4.6h4.6Z
         M11 7v3.8h1.5q3 0 3-1.9T12.5 7Zm0 6v4.2h1.9q3.4 0 3.4-2.1T12.9 13Z"/>
  </svg>`,
};

export type AssetSelector = keyof typeof assetMarks;

export function assetIcon(asset: AssetSelector): string {
  return `<span aria-hidden="true" class="asset-icon ${asset}">${assetMarks[asset]}</span>`;
}

const catalogPaths = {
  xrp: "M3 5h2l4 4q3 3 6 0l4-4h2M3 19h2l4-4q3-3 6 0l4 4h2",
  polygon: "M10 10V7L6 4.7 2 7v5l4 2.3L18 8l4 2.3v5l-4 2.3-4-2.3v-3",
  usdc: "M8 3a10 10 0 0 0 0 18M16 3a10 10 0 0 1 0 18M15 9c0-3-6-3-6 .1s6 2 6 5.5-6 3.2-6 .4M12 5v2m0 10v2",
  usdt: "M5 5h14M12 5v15M3 11c0-2.5 18-2.5 18 0s-18 2.5-18 0Z",
};

export function catalogIcon(id: keyof typeof catalogPaths): string {
  return `<span aria-hidden="true" class="asset-icon ${id}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="${id === "usdc" ? 1.6 : 2.2}" stroke-linejoin="round" stroke-linecap="round"><path d="${catalogPaths[id]}"/></svg></span>`;
}

const traces = `<svg viewBox="0 0 460 260" stroke="currentColor" fill="none" stroke-width="1.25" stroke-linejoin="round" stroke-linecap="round">
    <g opacity=".36">
      <path d="M182 100V58l30-30h78l30 30v42m0 60v42l-30 30h-78l-30-30v-42"/>
      <path d="M0 94h97l26-26h25l58-58h90l58 58h42l27-27h37M0 166h97l26 26h25l58 58h90l58-58h42l27 27h37"/>
      <path d="M0 132h95l28-28h39v-28l38-38h102l38 38v28h39l28 28h53"/>
      <path d="M0 146h86l29 29h46l42 42h96l42-42h46l29-29h44"/>
      <path d="M0 70h52l29-29h58L180 0M0 208h52l29 29h58l23 23M460 98h-30l-14-14h-47M460 178h-30l-14 14h-11"/>
      <circle cx="251" cy="130" r="79"/>
    </g>
    <g opacity=".74">
      <path d="M0 111h84l26-26h59l33-33h23m52 0h23l33 33h15l56-56h56M0 185h96l36 36h48l28 28M460 159h-35l-50-50h-43M0 155h124l25-25h29m146 0h22l33 33h23l33 33h25"/>
      <path d="M191 95V77l16-16h18m52 0h18l16 16v18m0 70v18l-16 16h-18m-52 0h-18l-16-16v-18"/>
      <path d="M0 197h72l42-42h35l53 53h98l53-53h9M460 62h-22l-40 40h-13"/>
    </g>
    <g fill="currentColor" stroke="none">
      <circle cx="84" cy="111" r="3"/><circle cx="169" cy="85" r="3"/><circle cx="149" cy="155" r="3"/>
      <circle cx="225" cy="52" r="3"/><circle cx="277" cy="52" r="3"/><circle cx="362" cy="155" r="3"/>
      <circle cx="348" cy="85" r="3"/><circle cx="385" cy="102" r="3"/><circle cx="402" cy="163" r="3"/>
    </g>
    <circle cx="251" cy="130" r="67" opacity=".48"/>
    <path d="M239 52h.1M251 52h.1M263 52h.1M239 208h.1M251 208h.1M263 208h.1" stroke-width="4" class="contacts"/>
  </svg>`;

export function cardTraces(asset: AssetSelector): string {
  return `<div class="card-traces" aria-hidden="true">
    ${traces}
    <span class="card-emblem ${asset}">${assetMarks[asset]}</span>
  </div>`;
}
