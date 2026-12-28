import { NATIVE_COINS, nativeCoin } from "../electron/native-coins";
import type { EvmCurrency } from "../electron/evm-types";
import type { MainnetReview } from "../electron/mainnet-types";
import { describe, expect, it } from "vitest";
import { render } from "svelte/server";
import { formatUnits } from "./format";
import { mainnetPanel, mainnetReview as verifyReview, mainnetReceipt } from "./payments";
import MainnetSummary from "./MainnetSummary.svelte";
import MainnetReceipt from "./MainnetReceipt.svelte";

function mainnetReview(...request: Parameters<typeof verifyReview>) {
  const summary = verifyReview(...request);
  return render(MainnetSummary, { props: { summary } }).body;
}

describe("asset display units", () => {
  it.each([
    ["000", 0, "ZERO", "0 ZERO"],
    ["000120", 0, "BAR", "120 BAR"],
    ["125", 2, "EURS", "1.25 EURS"],
    ["1000100", 6, "USDC", "1.0001 USDC"],
    ["1", 8, "WBTC", "0.00000001 WBTC"],
    ["12340000000000000001", 18, "POL", "12.340000000000000001 POL"],
    ["1", 255, "ERC", "0." + "0".repeat(254) + "1 ERC"],
    [(2n ** 256n - 1n).toString(), 18, "TOKEN", "115792089237316195423570985008687907853269984665640564039457.584007913129639935 TOKEN"],
  ] as const)("formats %s at precision %i exactly", (units, decimals, symbol, expected) => {
    expect(formatUnits(units, decimals, symbol)).toBe(expected);
  });

  it("rejects malformed or out-of-range data", () => {
    for (const units of ["", " ", "+1", "-2", "1.00", "1e9", "0x12"]) {
      expect(() => formatUnits(units, 6, "USDC")).toThrow("base units");
    }
    for (const decimals of [-1, 0.1, 256, Infinity, NaN]) {
      expect(() => formatUnits("1", decimals, "USDC")).toThrow("precision");
    }
  });
});

describe("mainnet review display", () => {
  const polygon: EvmCurrency = {
    name: "Polygon PoS", chainId: 137, nativeSymbol: "POL", contract: "0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359",
    symbol: "USDC", decimals: 6,
  };
  const profile = { chain: "ethereum", address: "0x" + "12".repeat(20) } as const;
  const recipient = "0x" + "34".repeat(20);
  const review: MainnetReview = {
    chain: profile.chain, sender: profile.address, reviewId: "review", asset: polygon,
    expiresAt: new Date(Date.now() + 90_000).toISOString(), recipient, amount: "1234567",
    fee: "6700000000000000", total: "6700000000000000", details: ["<script>"],
  };

  it("shows a token's exact contract, quantity and independent native fee", () => {
    const panel = mainnetPanel("ethereum", polygon);
    expect(panel.submit).toContain("Review USDC transfer");
    expect(panel.instructions).toContain("Fees are paid in POL");
    const html = mainnetReview(review, profile, recipient, "1.234567", polygon);
    for (const output of [panel.name + " " + panel.contract, html]) {
      expect(output).toContain("Polygon PoS Mainnet · Chain ID 137");
      expect(output).toContain(polygon.contract);
    }
    expect(html).toContain("1.234567 USDC");
    expect(html).toContain("0.0067 POL");
    expect(html).not.toContain("ETH");
    expect(html).not.toContain("<script>");
  });

  it.each(["submitted", "unknown"] as const)("shows %s receipts with exact asset and escaped transaction data", state => {
    const receipt = mainnetReceipt({ ...review, state, txHash: "<external-id>" });
    const html = render(MainnetReceipt, { props: { receipt } }).body;
    expect(html).toContain(state === "submitted" ? "Submitted · Awaiting confirmation" : "Submission uncertain");
    expect(html).toContain(polygon.contract);
    expect(html).toContain("1.234567 USDC");
    expect(html).toContain(recipient);
    expect(html).toContain("&lt;external-id>");
    expect(html).not.toContain("<external-id>");
  });

  it("refuses a different chain, sender, contract, precision, recipient, amount or fee total", () => {
    for (const patch of [
      { chain: "bitcoin" as const }, { sender: recipient }, { asset: undefined },
      { asset: { ...polygon, chainId: 1 } }, { asset: { ...polygon, contract: null } },
      { asset: { ...polygon, contract: recipient } }, { asset: { ...polygon, decimals: 18 } },
      { asset: { ...polygon, nativeSymbol: "ETH" } }, { asset: { ...polygon, symbol: "DAI" } },
      { recipient: profile.address }, { amount: "1234568" }, { total: "6700000001234567" },
    ]) {
      expect(() => mainnetReview({ ...review, ...patch }, profile, recipient, "1.234567", polygon))
        .toThrow("does not match");
    }
    expect(() => mainnetReview(review, profile, recipient, "1.234567")).toThrow("does not match");
  });

  it("adds the maximum fee to native coin transfers and keeps the ETH default", () => {
    const native = { ...polygon, contract: null, symbol: "POL", decimals: 18 };
    const transfer = { ...review, asset: native, amount: "1000000000000000000", total: "1006700000000000000" };
    const output = mainnetReview(transfer, profile, recipient, "01.00", native);
    expect(output).toContain("1.0067 POL");
    expect(output).not.toContain("Token contract");
    const eth = mainnetReview({ ...transfer, asset: undefined }, profile, recipient, "1");
    expect(eth).toContain("Ethereum Mainnet · Chain ID 1");
    expect(eth).toContain("1.0067 ETH");
  });

  it("keeps Bitcoin fees and amounts denominated in BTC", () => {
    const btc = { chain: "bitcoin", address: "bc1qsender" } as const;
    const output = mainnetReview({
      ...review, chain: btc.chain, sender: btc.address, recipient: "bc1qrecipient", asset: undefined,
      amount: "1000000", fee: "210", total: "1000210",
    }, btc, "bc1qrecipient", "0.01");
    expect(output).toContain("Bitcoin Mainnet");
    expect(output).toContain("0.0000021 BTC");
    expect(output).toContain("0.0100021 BTC");
  });
});

describe("native payments", () => {
  const xrp = nativeCoin("xrp");
  const account = { chain: xrp.profile, address: "rSender" };
  const payment: MainnetReview = {
    sender: "rSender", chain: "ethereum", recipient: "rShop", reviewId: "test",
    expiresAt: new Date(Date.now() + 90_000).toISOString(), amount: "1234567", fee: "12",
    total: "1234579", coin: { native: "xrp", tag: 0 }, details: [],
  };
  it("distinguishes a zero tag and an omitted tag, with XRP amounts in drops", () => {
    const display = mainnetReview(payment, account, "rShop", "1.234567", xrp, 0);
    expect(display).toContain("1.234567 XRP");
    expect(display).toContain("1.234579 XRP");
    expect(display).toContain("Destination tag</span><strong>0");
    for (const tag of [undefined, 1]) {
      expect(() => mainnetReview(payment, account, "rShop", "1.234567", xrp, tag)).toThrow("match");
    }
    expect(mainnetReview({ ...payment, coin: { native: "xrp" } }, account, "rShop", "1.234567", xrp))
      .toContain("Destination tag</span><strong>None");
  });
  it("never substitutes a native review for the underlying card network", () => {
    expect(() => mainnetReview(payment, account, "rShop", "1.234567", undefined, 0)).toThrow();
    expect(() => mainnetReview(payment, account, "rshop", "1.234567", xrp, 0)).toThrow();
    expect(() => mainnetReview(payment, account, "rShop", "1.234567", nativeCoin("tron"), 0)).toThrow();
    expect(() => mainnetReview({ ...payment, chain: "bitcoin" }, { ...account, chain: "bitcoin" },
      "rShop", "1.234567", xrp, 0)).toThrow();
  });
  it("binds the exact public memo to the review and escapes its contents", () => {
    const coin = nativeCoin("cosmos");
    const memo = "Shop  <42>";
    const row = { ...payment, coin: { native: coin.id, memo } };
    expect(mainnetReview(row, account, "rShop", "1.234567", coin, undefined, memo))
      .toContain('"Shop  &lt;42>"');
    for (const changed of [undefined, "Shop <42>", "Shop  <43>"]) {
      expect(() => mainnetReview(row, account, "rShop", "1.234567", coin, undefined, changed)).toThrow("match");
    }
  });
  it("uses the ledger's units and distinguishes bandwidth estimates from maximum fees", () => {
    for (const coin of NATIVE_COINS) {
      const row = { ...payment, chain: coin.profile, coin: { native: coin.id } };
      const amount = coin.decimals === 6 ? "1.234567" : "0." + "1234567".padStart(coin.decimals, "0");
      const result = mainnetReview(row, { ...account, chain: coin.profile }, "rShop", amount, coin);
      expect(result).toContain(amount + " " + coin.symbol);
      expect(result).toContain(coin.id === "tron" ? "Estimated fee" : "Maximum fee");
      const form = mainnetPanel(coin.profile, coin);
      expect(form.tag).toBe(coin.id === "xrp");
      expect(form.memo).toBe(!!coin.cosmosChain);
    }
  });
});
