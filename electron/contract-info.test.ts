import { afterEach, describe, expect, it, vi } from "vitest";
import { verifiedRelaySlot, verifyContractInfo } from "./contract-info.js";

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
});

describe("environment contract pins", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("keeps the relay disabled by default and supports the full uint64 range", async () => {
    vi.stubEnv("IPI_CARD_VAULT_CODE_ID", "").stubEnv("IPI_PAYMENT_RELAY_CODE_ID", "");
    vi.resetModules();
    const defaults = await import("./config.js");
    expect(defaults.CARD_VAULT.codeId).toBe("2");
    expect(defaults.PAYMENT_RELAY.codeId).toBeNull();
    vi.stubEnv("IPI_PAYMENT_RELAY_CODE_ID", "18446744073709551615");
    vi.resetModules();
    expect((await import("./config.js")).PAYMENT_RELAY.codeId).toBe("18446744073709551615");
  });

  it.each(["0", "01", "2", "18446744073709551616"])("rejects unsafe relay config %s", async (codeId) => {
    vi.stubEnv("IPI_CARD_VAULT_CODE_ID", "2").stubEnv("IPI_PAYMENT_RELAY_CODE_ID", codeId);
    vi.resetModules();
    await expect(import("./config.js")).rejects.toThrow(/IPI_PAYMENT_RELAY_CODE_ID/);
  });

  it("applies the uint64 limit to Vault too", async () => {
    vi.stubEnv("IPI_CARD_VAULT_CODE_ID", "18446744073709551616");
    vi.resetModules();
    await expect(import("./config.js")).rejects.toThrow(/IPI_CARD_VAULT_CODE_ID/);
  });

  it.each(["?", "#"])("rejects an empty REST suffix %s", async (suffix) => {
    vi.stubEnv("IPI_REST_ENDPOINT", "https://node.invalid/" + suffix);
    vi.resetModules();
    await expect(import("./config.js")).rejects.toThrow(/IPI_REST_ENDPOINT/);
  });
});
