import { scryptAsync } from "@noble/hashes/scrypt.js";

const textEncoder = new TextEncoder();

function hexToBytes(value: string): Uint8Array {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) throw new Error("Card returned invalid hexadecimal data");
  return Uint8Array.from(value.match(/../g)!.map((byte) => Number.parseInt(byte, 16)));
}

function bytesToHex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function normalizeCardPassword(rawPassword: string): string {
  const normalizedPassword = rawPassword.normalize("NFKC");
  if (normalizedPassword.length < 10 || normalizedPassword.length > 128) throw new Error("Password must contain 10 to 128 normalized characters");
  return normalizedPassword;
}

export async function deriveCardCredential(rawPassword: string, profile: string, credentialSalt: string | null, purpose: "primary" | "recovery" = "primary"): Promise<string> {
  const normalizedPassword = normalizeCardPassword(rawPassword);
  let salt = textEncoder.encode("IPI_CARD_PASSWORD_V1");
  if (["secure-v2", "secure-v3", "ethereum-mainnet-v1", "ethereum-mainnet-v2", "bitcoin-mainnet-v1", "bitcoin-mainnet-v2"].includes(profile)) {
    if (!credentialSalt || !/^[0-9a-f]{32}$/i.test(credentialSalt)) throw new Error("Secure card returned an invalid credential salt");
    const primaryDomains: Record<string, string> = {
      "secure-v2": "IPI_CARD_PASSWORD_V2\0",
      "secure-v3": "IPI_CARD_PASSWORD_V2\0",
      "ethereum-mainnet-v1": "IPI_CARD_ETH_MAINNET_PASSWORD_V1\0",
      "ethereum-mainnet-v2": "IPI_CARD_ETH_MAINNET_PASSWORD_V1\0",
      "bitcoin-mainnet-v1": "IPI_CARD_BTC_MAINNET_PASSWORD_V1\0",
      "bitcoin-mainnet-v2": "IPI_CARD_BTC_MAINNET_PASSWORD_V1\0",
    };
    const recoveryDomains: Record<string, string> = {
      "secure-v3": "IPI_CARD_RECOVERY_PASSWORD_V1\0",
      "ethereum-mainnet-v2": "IPI_CARD_ETH_MAINNET_RECOVERY_PASSWORD_V1\0",
      "bitcoin-mainnet-v2": "IPI_CARD_BTC_MAINNET_RECOVERY_PASSWORD_V1\0",
    };
    const domainName = purpose === "recovery" ? recoveryDomains[profile] : primaryDomains[profile];
    if (!domainName) throw new Error("This card profile does not support a Recovery Password");
    const domain = textEncoder.encode(domainName);
    const cardSalt = hexToBytes(credentialSalt);
    salt = new Uint8Array(domain.length + cardSalt.length);
    salt.set(domain); salt.set(cardSalt, domain.length);
  } else if (profile !== "secure-v1" || purpose === "recovery") {
    throw new Error("Unsupported card credential profile");
  }
  return deriveCredential(normalizedPassword, salt);
}

export async function deriveContactsCredential(rawPassword: string, salt: string): Promise<string> {
  if (!/^[0-9a-f]{32}$/i.test(salt)) throw new Error("Invalid contacts salt");
  const domain = textEncoder.encode("IPI_CARD_CONTACTS_PASSWORD_V1\0");
  const input = new Uint8Array(domain.length + 16);
  input.set(domain);
  input.set(hexToBytes(salt), domain.length);
  return deriveCredential(normalizeCardPassword(rawPassword), input);
}

async function deriveCredential(normalizedPassword: string, salt: Uint8Array): Promise<string> {
  const passwordBytes = textEncoder.encode(normalizedPassword);
  try {
    const credential = await scryptAsync(passwordBytes, salt, { N: 65_536, r: 8, p: 1, dkLen: 32, maxmem: 128 * 1024 * 1024 });
    try { return bytesToHex(credential); }
    finally { credential.fill(0); }
  } finally {
    passwordBytes.fill(0);
  }
}
