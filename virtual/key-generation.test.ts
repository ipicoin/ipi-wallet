import { randomBytes } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { expect, it, vi } from "vitest";
import { generateCard } from "./card.js";

vi.mock(import("@noble/curves/secp256k1.js"), async (original) => {
  const module = await original();
  const curve = module.secp256k1;
  return { ...module, secp256k1: { ...curve, getPublicKey: vi.fn(curve.getPublicKey),
    utils: { ...curve.utils, randomSecretKey: vi.fn(curve.utils.randomSecretKey) } } };
});

it("discards the new secret if a different valid point is returned for it", async () => {
  const other = secp256k1.getPublicKey(Buffer.alloc(32, 1));
  vi.mocked(secp256k1.getPublicKey).mockReturnValueOnce(other);
  const creation = generateCard("Test", randomBytes(24).toString("base64url"));
  await expect(creation).rejects.toThrow("key pair");
  const generated = vi.mocked(secp256k1.utils.randomSecretKey).mock.results[0].value;
  expect(generated).toEqual(new Uint8Array(32));
});
