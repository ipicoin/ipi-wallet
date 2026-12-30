import { deriveCardCredential, normalizeCardPassword } from "./card-kdf";

type InitializationApi = Pick<Window["ipiDesktop"], "getWalletStatus" | "planProfiles" | "verifyProfile" | "initializeCard" | "initializeChain" | "lockCard">;
export type WalletStatus = Awaited<ReturnType<InitializationApi["getWalletStatus"]>>;
const assets = ["ipi", "ethereum", "bitcoin"] as const;

function targets({ account, chains }: WalletStatus) {
  return assets.map(asset => {
    const status = asset === "ipi" ? account : chains[asset];
    return { ...status, asset, initialized: "exists" in status ? status.exists : status.initialized };
  });
}

// All three points arrive as compressed secp256k1 hex from the main process.
function repeatedKey(profiles: { publicKey: string | null }[]) {
  const keys = profiles.map(p => p.publicKey).filter(Boolean);
  return new Set(keys).size !== keys.length;
}

export function cardIndicator(wallet: WalletStatus) {
  const rows = targets(wallet);
  if (repeatedKey(rows)) return { warning: true, text: "Duplicate key · Check card" };
  const ready = rows.filter(p => p.initialized).length;
  const text = wallet.account.cardConnected ? `Card connected · ${ready}/3 keys`
    : wallet.account.exists ? "View only · Insert card to sign" : "No card connected";
  return { warning: false, text };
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
  const profiles: { publicKey: string | null }[] = [...verify];
  const checkKeys = async () => {
    if (repeatedKey(profiles)) {
      await api.lockCard();
      throw new Error("Two card profiles have the same public key. Stop setup and keep the card for inspection.");
    }
  };
  await checkKeys();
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
    profiles.push(result);
    await checkKeys();
  }
}
