import { expect, it } from "vitest";
import { supportsReview } from "./assets";

it.each(["ethereum", "bitcoin"] as const)("requires a usable recovery-enabled %s profile", chain => {
  const account: ChainAccountStatus = {
    chain, address: "test", reader: "mock", publicKey: "02" + "11".repeat(32), credentialSalt: "10".repeat(16),
    profile: chain + "-mainnet-v2", authCounter: 1, installed: true, unlocked: false, initialized: true,
    security: { supported: true, state: "locked", triesRemaining: 10, retryLimit: 10,
      recoverySupported: true, recoveryTriesRemaining: 10, recoveryRetryLimit: 10 },
  };
  expect(supportsReview(account)).toBe(true);
  for (const change of [{ publicKey: null }, { credentialSalt: null }, { initialized: false }, { address: null },
    { profile: chain + "-mainnet-v1" }, { security: { ...account.security, state: "blocked" } },
    { security: { ...account.security, recoverySupported: false } }, { security: { ...account.security, supported: false } }]) {
    expect(supportsReview({ ...account, ...change })).toBe(false);
  }
});
