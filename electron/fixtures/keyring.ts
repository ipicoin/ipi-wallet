import { randomBytes } from "node:crypto";

export function testKeyring() {
  const keys = new Map<string, string>();
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => "gnome_libsecret" as const,
    encryptString(value: string) {
      const wrapped = Buffer.concat([Buffer.from("v11"), randomBytes(32)]);
      keys.set(wrapped.toString("hex"), value);
      return wrapped;
    },
    decryptString: (bytes: Buffer) => keys.get(bytes.toString("hex"))!,
  };
}
