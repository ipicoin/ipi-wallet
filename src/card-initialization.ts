import { deriveCardCredential, normalizeCardPassword } from "./card-kdf";

type InitializationApi = Pick<Window["ipiDesktop"], "getWalletStatus" | "verifyProfile" | "initializeCard" | "initializeChain">;
export type WalletStatus = Awaited<ReturnType<InitializationApi["getWalletStatus"]>>;
const assets = ["ipi", "ethereum", "bitcoin"] as const;
const profiles = { ipi: "secure-v3", ethereum: "ethereum-mainnet-v2", bitcoin: "bitcoin-mainnet-v2" };

function targets({ account, chains }: WalletStatus) {
  if (!account.cardConnected) throw new Error("Insert the card being initialized");
  return assets.map((asset) => {
    const status = asset === "ipi" ? account : chains[asset];
    const { profile, reader, credentialSalt, publicKey, security } = status;
    const initialized = "exists" in status ? status.exists : status.initialized;
    if (!status.installed || reader !== account.reader || profile !== profiles[asset] || !security.recoverySupported
      || !credentialSalt || !/^[0-9a-f]{32}$/i.test(credentialSalt)) {
      throw new Error("Initialization requires three Wallet v3 profiles on the same reader");
    }
    if (initialized && (security.state === "blocked" || !security.triesRemaining)) {
      throw new Error("Card Password blocked. Open Security to review recovery options");
    }
    if (initialized !== Boolean(publicKey) || security.state !== (initialized ? "locked" : "factory")) {
      throw new Error("Inconsistent card profile state");
    }
    return { asset, reader, profile, credentialSalt, publicKey, initialized };
  });
}

function checkSnapshot(expected: ReturnType<typeof targets>, live: WalletStatus) {
  targets(live).forEach(({ credentialSalt, reader, publicKey }, index) => {
    const previous = expected[index];
    if (reader !== previous.reader || credentialSalt !== previous.credentialSalt || publicKey !== previous.publicKey) {
      throw new Error("Card or profile changed. Review the card again");
    }
  });
}

export async function initializeProfiles(
  api: InitializationApi, reviewed: WalletStatus, password: string, recoveryPassword: string, originalRecoveryConfirmed: boolean,
): Promise<void> {
  const plan = targets(reviewed);
  if (plan.every((item) => item.initialized)) throw new Error("Every profile is already initialized");
  const existing = plan.filter((item) => item.initialized);
  if (existing.length && !originalRecoveryConfirmed) throw new Error("Confirm the original Recovery Password before resuming");
  if (normalizeCardPassword(password) === normalizeCardPassword(recoveryPassword)) throw new Error("Recovery Password and Card Password must be different");

  checkSnapshot(plan, await api.getWalletStatus());
  // VERIFY checks only the Card Password. v3 RECOVER would replace it.
  for (const { asset, profile, credentialSalt } of existing) {
    const credential = await deriveCardCredential(password, profile, credentialSalt);
    await api.verifyProfile(asset, credential, credentialSalt);
  }
  if (existing.length) checkSnapshot(plan, await api.getWalletStatus());

  for (const { asset, profile, credentialSalt, reader, initialized } of plan) {
    if (initialized) continue;
    const [credential, recovery] = await Promise.all([
      deriveCardCredential(password, profile, credentialSalt),
      deriveCardCredential(recoveryPassword, profile, credentialSalt, "recovery"),
    ]);
    const result = asset === "ipi"
      ? await api.initializeCard(credential, recovery, credentialSalt)
      : await api.initializeChain(asset, credential, recovery, credentialSalt);
    if (!result.publicKey || result.reader !== reader || result.profile !== profile || result.credentialSalt !== credentialSalt
      || !("exists" in result ? result.exists && result.cardConnected : result.initialized)) {
      throw new Error("Profile initialization could not be confirmed. Check the card before continuing");
    }
  }
}
