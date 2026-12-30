import { profilePlan, type ProfileFacts } from "../electron/profile-plan";
import { describe, expect, it, vi } from "vitest";
import { cardIndicator, initializeProfiles, type WalletStatus } from "./card-initialization";

vi.mock(import("./card-kdf"), async (importOriginal) => ({
  ...await importOriginal(),
  deriveCardCredential: async (input: string, profile: string, salt: string | null, purpose = "primary") =>
    [input, profile, salt, purpose].join("/"),
}));

const assets = ["ipi", "ethereum", "bitcoin"] as const;
type Asset = (typeof assets)[number];
const profiles = { ipi: "secure-v3", ethereum: "ethereum-mainnet-v2", bitcoin: "bitcoin-mainnet-v2" };
const password = "test-card-password";
const recovery = "test-recovery-password";
const salt = (asset: Asset) => String(assets.indexOf(asset) + 1).repeat(32);

function wallet(active: Asset[]): WalletStatus {
  const profile = (asset: Asset) => ({
    installed: true, unlocked: false, credentialSalt: salt(asset), reader: "Fixture reader", profile: profiles[asset],
    address: active.includes(asset) ? asset : null,
    publicKey: active.includes(asset) ? `test-key-${asset}` : null,
    security: {
      supported: true, recoverySupported: true, state: active.includes(asset) ? "locked" : "factory",
      triesRemaining: 10, retryLimit: 10, recoveryTriesRemaining: 10, recoveryRetryLimit: 10,
    },
  });
  return {
    account: { ...profile("ipi"), cardConnected: true, exists: active.includes("ipi") },
    chains: {
      ethereum: { ...profile("ethereum"), chain: "ethereum", initialized: active.includes("ethereum"), authCounter: 0 },
      bitcoin: { ...profile("bitcoin"), chain: "bitcoin", initialized: active.includes("bitcoin"), authCounter: 0 },
    },
  };
}

function fixture(active: Asset[]) {
  const review = wallet(active);
  const calls: string[] = [];
  const check = (asset: Asset, primary: string, expectedSalt: string | null, backup?: string) => {
    expect(expectedSalt).toBe(salt(asset));
    expect(primary).toBe([password, profiles[asset], salt(asset), "primary"].join("/"));
    if (backup !== undefined) expect(backup).toBe([recovery, profiles[asset], salt(asset), "recovery"].join("/"));
  };
  const api = {
    planProfiles: async (facts: ProfileFacts) => profilePlan(facts),
    getWalletStatus: vi.fn(async () => structuredClone(review)),
    lockCard: vi.fn(async () => review.account),
    verifyProfile: vi.fn(async (asset: Asset, primary: string, expectedSalt: string) => {
      calls.push(`verify ${asset}`);
      check(asset, primary, expectedSalt);
    }),
    initializeCard: vi.fn(async (primary: string, backup: string, expectedSalt: string | null) => {
      calls.push("initialize ipi");
      check("ipi", primary, expectedSalt, backup);
      return wallet(["ipi"]).account;
    }),
    initializeChain: vi.fn(async (asset: "ethereum" | "bitcoin", primary: string, backup: string, expectedSalt: string | null) => {
      calls.push(`initialize ${asset}`);
      check(asset, primary, expectedSalt, backup);
      return wallet([asset]).chains[asset];
    }),
  };
  return { review, api, calls, run: (confirmed = true) => initializeProfiles(api, review, password, recovery, confirmed) };
}

describe("Wallet v3 initialization", () => {
  for (let mask = 0; mask < 7; mask += 1) {
    const active = assets.filter((_, i) => mask & (1 << i));
    it(`verifies all active profiles before any factory write (${active.join(", ") || "first run"})`, async () => {
      const { run, calls } = fixture(active);
      await run(active.length > 0);
      expect(calls).toEqual([
        ...active.map((asset) => `verify ${asset}`),
        ...assets.filter((asset) => !active.includes(asset)).map((asset) => `initialize ${asset}`),
      ]);
    });
  }

  it("refuses to proceed without the original recovery confirmation", async () => {
    const { run, calls } = fixture(["ipi"]);
    await expect(run(false)).rejects.toThrow(/original Recovery Password/);
    expect(calls).toEqual([]);
  });

  it("rejects invalid recovery input before spending a Card Password attempt", async () => {
    const { review, api, calls } = fixture(["ipi"]);
    await expect(initializeProfiles(api, review, password, "short", true)).rejects.toThrow(/normalized/);
    await expect(initializeProfiles(api, review, password, "ｔest-card-password", true)).rejects.toThrow(/different/);
    expect(calls).toEqual([]);
  });

  it("never initializes a completed card", async () => {
    const { run, calls } = fixture([...assets]);
    await expect(run()).rejects.toThrow(/already initialized/);
    expect(calls).toEqual([]);
  });

  for (const active of [["ipi"], ["ipi", "ethereum"], ["ethereum", "bitcoin"]] as Asset[][]) {
    it(`stops on an incorrect Card Password at ${active.at(-1)} without any writes`, async () => {
      const { run, calls, api } = fixture(active);
      if (active.length > 1) api.verifyProfile.mockResolvedValueOnce(undefined);
      api.verifyProfile.mockRejectedValueOnce(new Error("Incorrect password"));
      await expect(run()).rejects.toThrow(/Incorrect password/);
      expect(api.verifyProfile).toHaveBeenCalledTimes(active.length);
      expect(calls).toEqual([]);
    });
  }

  it("checks all profiles for a blocked password before spending an attempt", async () => {
    const { review, calls, run } = fixture(["ipi", "bitcoin"]);
    review.chains.bitcoin.security.triesRemaining = 0;
    review.chains.bitcoin.security.state = "blocked";
    await expect(run()).rejects.toThrow(/blocked/);
    expect(calls).toEqual([]);
  });

  it("rejects a stale factory review after an interrupted initialization", async () => {
    const { api, calls, run } = fixture([]);
    api.getWalletStatus.mockResolvedValueOnce(wallet(["ipi"]));
    await expect(run()).rejects.toThrow(/changed/);
    expect(calls).toEqual([]);
  });

  it("rejects a different card after verification and before any factory write", async () => {
    const { api, calls, review, run } = fixture(["ipi"]);
    const replacement = structuredClone(review);
    replacement.chains.bitcoin.credentialSalt = "f".repeat(32);
    api.getWalletStatus.mockResolvedValueOnce(review).mockResolvedValueOnce(replacement);
    await expect(run()).rejects.toThrow(/changed/);
    expect(calls).toEqual(["verify ipi"]);
  });

  it("stops before verification if two existing profiles share one public key", async () => {
    const { review, api, run, calls } = fixture(["ipi", "ethereum"]);
    review.chains.ethereum.publicKey = review.account.publicKey;
    await expect(run()).rejects.toThrow(/same public key/);
    expect(api.lockCard).toHaveBeenCalledOnce();
    expect(calls).toEqual([]);
  });

  it.each([true, false])("stops after a duplicate new key, resumed=%s", async resumed => {
    const { api, run, calls } = fixture(resumed ? ["ipi"] : []);
    api.initializeChain.mockResolvedValueOnce({ ...wallet(["ethereum"]).chains.ethereum,
      publicKey: wallet(["ipi"]).account.publicKey });
    await expect(run()).rejects.toThrow(/same public key/);
    expect(api.lockCard).toHaveBeenCalledOnce();
    expect(calls).toEqual([resumed ? "verify ipi" : "initialize ipi"]);
    expect(api.initializeChain).toHaveBeenCalledOnce();
    expect(api.initializeChain.mock.calls[0][0]).toBe("ethereum");
  });

  it("keeps a duplicate warning after the third write and a fresh status read", async () => {
    const { api, run } = fixture(["ipi", "ethereum"]);
    const complete = wallet([...assets]);
    expect(cardIndicator(complete)).toEqual({ warning: false, text: "Card connected · 3/3 keys" });
    complete.chains.bitcoin.publicKey = complete.chains.ethereum.publicKey;
    api.initializeChain.mockResolvedValueOnce(complete.chains.bitcoin);
    await expect(run()).rejects.toThrow(/same public key/);
    expect(api.lockCard).toHaveBeenCalledOnce();
    expect(api.initializeChain).toHaveBeenCalledOnce();
    expect(cardIndicator(structuredClone(complete))).toEqual({ warning: true, text: "Duplicate key · Check card" });
  });

  it("stops if initialization cannot be confirmed after a card disconnect", async () => {
    const { api, run } = fixture([]);
    api.initializeCard.mockResolvedValueOnce({ ...wallet(["ipi"]).account, cardConnected: false });
    await expect(run()).rejects.toThrow(/could not be confirmed/);
    expect(api.initializeChain).not.toHaveBeenCalled();
  });
});
