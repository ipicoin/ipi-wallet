import { afterEach, describe, expect, it, vi } from "vitest";
import { relayProof, verifiedRelaySlot, verifiedRelaySlots, verifyContractInfo } from "./contract-info.js";

describe("wallet contract configuration", () => {
  it("requires the queried address, exact code ID and no administrator", () => {
    const address = "contract";
    verifyContractInfo({ address, contract_info: { code_id: "12", admin: null } }, address, "12");
    verifyContractInfo({ address, contractInfo: { codeId: 12, admin: "" } }, address, "12");
    const contract_info = { code_id: "12" };
    for (const data of [
      { contract_info },
      { address: "another", contract_info },
      { address, contract_info: { code_id: "13" } },
      { address, contract_info: { code_id: ["12"] } },
      { address, contract_info: { code_id: "12", codeId: "13" } },
      { address, contract_info: { code_id: "12", admin: "someone" } },
      { address, contract_info, contractInfo: { codeId: 12, admin: "someone" } },
    ]) expect(() => verifyContractInfo(data, address, "12")).toThrow();
  });

  it("only accepts explicit valid slots and the correct denomination and hop count", () => {
    const config = { denom: "aipi", relay_count: 5, slot: 0 };
    expect(verifiedRelaySlot(config)).toBe(0);
    expect(verifiedRelaySlot({ ...config, relay_count: "5", slot: "4" })).toBe(4);
    for (const slot of [null, undefined, "", false, true, "00", " 1", "0.0", "0e1", [1], 0.1, -1, 5]) {
      expect(() => verifiedRelaySlot({ ...config, slot })).toThrow();
    }
    expect(() => verifiedRelaySlot({ ...config, denom: "other" })).toThrow();
    for (const relay_count of ["05", 4, 6, [5]]) expect(() => verifiedRelaySlot({ ...config, relay_count })).toThrow();
  });

  it("checks all five addresses and binds the reviewed slot order to the live pool", () => {
    expect(() => relayProof("pool", { count: 4, distinct: 4 })).toThrow("Exactly 5");
    expect(() => relayProof("pool", { count: 5, distinct: 4 })).toThrow("unique");
    relayProof("pool", { count: 5, distinct: 5 });
    const slots = [3, 1, 0, 4, 2];
    const rows = slots.map(slot => ({ slot, denom: "aipi", relay_count: 5 }));
    expect(verifiedRelaySlots(rows, null)).toEqual(slots);
    expect(verifiedRelaySlots(rows, slots)).toEqual(slots);
    expect(() => verifiedRelaySlots(rows.toReversed(), slots)).toThrow("changed after review");
    expect(() => verifiedRelaySlots([...rows.slice(1), rows[1]], null)).toThrow("exactly once");
    expect(() => verifiedRelaySlots([{ ...rows[0], slot: "03" }, ...rows.slice(1)], null)).toThrow("config");
  });
});

describe("environment contract pins", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it.each([undefined, "2", "7", "18446744073709551616"])("never adopts retired contract IDs from the environment (%s)", async id => {
    vi.stubEnv("IPI_CARD_VAULT_CODE_ID", id).stubEnv("IPI_PAYMENT_RELAY_CODE_ID", id);
    vi.resetModules();
    const { CHAIN, CARD_VAULT, PAYMENT_RELAY, CHECKOUT_AVAILABLE } = await import("./config.js");
    expect(CHAIN.cosmosChainId).toBe("ipi-r1-finance-37905100-1");
    expect(CARD_VAULT.codeId).toBeNull();
    expect(PAYMENT_RELAY.codeId).toBeNull();
    expect(CHECKOUT_AVAILABLE).toBe(false);
  });

  it.each(["https://rest-testnet.ipi.io", "http://127.0.0.1:1317", "http://localhost:11317",
    "https://user@finance.example", "https://node.invalid/any"])("rejects an invalid IPI REST origin %s", async endpoint => {
    vi.stubEnv("IPI_REST_ENDPOINT", endpoint);
    vi.resetModules();
    await expect(import("./config.js")).rejects.toThrow(/IPI_REST_ENDPOINT/);
  });

  it.each(["?", "#"])("rejects an empty REST suffix %s", async (suffix) => {
    vi.stubEnv("IPI_REST_ENDPOINT", "https://node.invalid/" + suffix);
    vi.resetModules();
    await expect(import("./config.js")).rejects.toThrow(/IPI_REST_ENDPOINT/);
  });
});
