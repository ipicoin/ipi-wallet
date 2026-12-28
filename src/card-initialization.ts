import { deriveCardCredential, normalizeCardPassword } from "./card-kdf";

type InitializationApi = Pick<Window["ipiDesktop"], "getWalletStatus" | "planProfiles" | "verifyProfile" | "initializeCard" | "initializeChain">;
export type WalletStatus = Awaited<ReturnType<InitializationApi["getWalletStatus"]>>;
const assets = ["ipi", "ethereum", "bitcoin"] as const;

function targets({ account, chains }: WalletStatus) {
  return assets.map(asset => {
    const status = asset === "ipi" ? account : chains[asset];
    return { ...status, asset, initialized: "exists" in status ? status.exists : status.initialized };
  });
}

// Keep reader IDs, salts and key bytes out of the decision request.
export async function planProfiles(api: Pick<InitializationApi, "planProfiles">, snapshot: WalletStatus,
    operation: "initialize" | "change" | "recover", original = false, expected?: WalletStatus) {
  const rows = targets(snapshot);
  const prior = expected && targets(expected);
  const { verify, write } = await api.planProfiles({
    operation, original, connected: snapshot.account.cardConnected, installed: rows.map(p => p.installed),
    readers: rows.map(p => p.reader === snapshot.account.reader), profiles: rows.map(p => p.profile),
    recovery: rows.map(p => p.security.recoverySupported),
    salts: rows.map(p => !!p.credentialSalt && /^[0-9a-f]{32}$/i.test(p.credentialSalt)),
    initialized: rows.map(p => p.initialized), keys: rows.map(p => !!p.publicKey),
    states: rows.map(p => p.security.state), attempts: rows.map(p => !!p.security.triesRemaining),
    unchanged: !prior || rows.every((p,i) => p.reader === prior[i].reader &&
      p.credentialSalt === prior[i].credentialSalt && p.publicKey === prior[i].publicKey),
  });
  return { verify: verify.map(i => rows[i]), write: write.map(i => rows[i]) };
}

export async function initializeProfiles(
  api: InitializationApi, reviewed: WalletStatus, password: string, recoveryPassword: string, originalRecoveryConfirmed: boolean,
): Promise<void> {
  const { verify, write } = await planProfiles(api, reviewed, "initialize", originalRecoveryConfirmed);
  if (normalizeCardPassword(password) === normalizeCardPassword(recoveryPassword)) throw new Error("Recovery Password and Card Password must be different");

  const check = async () => planProfiles(api, await api.getWalletStatus(), "initialize", originalRecoveryConfirmed, reviewed);
  await check();
  // VERIFY checks only the Card Password. v3 RECOVER would replace it.
  for (const { asset, profile, credentialSalt } of verify) {
    const credential = await deriveCardCredential(password, profile, credentialSalt);
    await api.verifyProfile(asset, credential, credentialSalt!);
  }
  if (verify.length) await check();

  for (const { asset, profile, credentialSalt, reader } of write) {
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
