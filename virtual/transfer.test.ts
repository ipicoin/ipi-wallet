import { createHash, randomBytes } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { bech32 } from "@scure/base";
import { computeAddress } from "ethers";
import { beforeAll, expect, it } from "vitest";
import { virtualActionBytes, virtualActionMessage } from "../../ipi-nft-studio/electron/virtual-nft-action.js";
import { inspectVirtualKey, openVirtualKey } from "../../ipi-nft-studio/electron/virtual-nft-key.js";
import { generateCard, inspectCard } from "./card.js";
import { prepareNft, virtualNftProfile } from "./nft.js";
import { historyState, signTransfer, type Transfer } from "./transfer.js";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const tokenId = "lab:transfer";
const password = () => randomBytes(22).toString("base64url");
const aPassword = password(), bPassword = password(), nftPassword = password();
let a: string, b: string, aAddress: string, bAddress: string;
let nft: Awaited<ReturnType<typeof prepareNft>>;
let first: Transfer, second: Transfer;

function digest(mint: string, message: Transfer["transfer_nft"]) {
  const hash = createHash("sha256").update(mint).digest("hex");
  return createHash("sha256").update(["ipi-virtual-lab/transfer/v1", hash, JSON.stringify({ transfer_nft: message })].join("\0")).digest();
}

beforeAll(async () => {
  a = await generateCard("Card A", aPassword);
  b = await generateCard("Card B", bPassword);
  aAddress = inspectCard(a).address;
  bAddress = inspectCard(b).address;
  nft = await prepareNft(aAddress, tokenId, "Kolekcja", image, nftPassword);
  first = await signTransfer(nft.mint, [], nft.key, nftPassword, a, aPassword, bAddress);
  second = await signTransfer(nft.mint, [first], nft.key, nftPassword, b, bPassword, aAddress);
}, 20_000);

it("replays both directions and checks the public wire against NFT Studio and the card", () => {
  expect(historyState(nft.mint, [])).toEqual({ owner: aAddress, sequence: "0" });
  expect(historyState(nft.mint, [first])).toEqual({ owner: bAddress, sequence: "1" });
  expect(historyState(nft.mint, [first, second])).toEqual({ owner: aAddress, sequence: "2" });
  const { binding, publicKey } = inspectVirtualKey(Buffer.from(nft.key));
  const intent = { ...binding, owner: aAddress, recipient: bAddress, action: "transfer" as const, sequence: "0", expiresHeight: "100" };
  const proof = Buffer.from(first.transfer_nft.authorization.signature, "base64");
  expect(virtualActionMessage(intent, publicKey, proof)).toEqual({ transfer_nft: first.transfer_nft });
  expect(first.publicKey).toBe(inspectCard(a).publicKey);
  expect(second.publicKey).toBe(inspectCard(b).publicKey);
  expect(second.transfer_nft.authorization).toMatchObject({ sequence: "1", expires_height: "101" });
  expect(secp256k1.verify(Buffer.from(first.signature, "hex"), digest(nft.mint, first.transfer_nft),
    Buffer.from(first.publicKey, "hex"), { prehash: false, lowS: true, format: "compact" })).toBe(true);
  expect(Object.keys(first)).toEqual(["publicKey", "signature", "transfer_nft"]);
  expect(Object.keys(first.transfer_nft)).toEqual(["token_id", "authorization", "recipient"]);
  expect(Object.keys(first.transfer_nft.authorization)).toEqual(["sequence", "expires_height", "signature"]);
  for (const secret of [aPassword, bPassword, nftPassword, JSON.parse(nft.key).ciphertext, JSON.parse(a).ciphertext]) {
    expect(JSON.stringify([first, second])).not.toContain(secret);
  }
});

it("rejects a changed mint, wrong signing card, out-of-order history, replay and altered transfer terms", () => {
  expect(() => historyState(nft.mint.trim(), [])).toThrow();
  expect(() => historyState(nft.mint.replace(aAddress, bAddress), [])).toThrow();
  expect(() => historyState(nft.mint, [second])).toThrow("owner");
  expect(() => historyState(nft.mint, [first, second, first])).toThrow();
  const transfer = first.transfer_nft;
  for (const changed of [
    { ...first, publicKey: second.publicKey }, { ...first, signature: second.signature },
    { ...first, publicKey: first.publicKey.toUpperCase() }, { ...first, signature: first.signature.toUpperCase() },
    { ...first, note: "" }, { signature: first.signature, publicKey: first.publicKey, transfer_nft: transfer },
    ...[
      { recipient: virtualNftProfile.issuer }, { recipient: aAddress }, { recipient: virtualNftProfile.collection },
      { token_id: "another" }, { extra: null },
      ...[{ sequence: "00" }, { sequence: "1" }, { expires_height: "101" }, { extra: "" },
        { signature: second.transfer_nft.authorization.signature }].map(fields =>
        ({ authorization: { ...transfer.authorization, ...fields } })),
    ].map(fields => ({ ...first, transfer_nft: { ...transfer, ...fields } })),
  ]) {
    expect(() => historyState(nft.mint, [changed])).toThrow();
  }
  expect(() => historyState(nft.mint, Array(65).fill(first))).toThrow("64 transfers");
});

it("requires both passwords, current owner, matching .ipi and a distinct recipient card", async () => {
  const sign = (key = nft.key, pass = nftPassword, card = a, pin = aPassword, recipient = bAddress) =>
    signTransfer(nft.mint, [], key, pass, card, pin, recipient);
  for (const recipient of [aAddress, "", virtualNftProfile.collection, bAddress.toUpperCase()]) {
    await expect(sign(nft.key, nftPassword, a, aPassword, recipient)).rejects.toThrow();
  }
  await expect(signTransfer(nft.mint, [first], nft.key, nftPassword, a, aPassword, bAddress)).rejects.toThrow("different recipient");
  await expect(sign(nft.key, nftPassword, b, bPassword)).rejects.toThrow("owner");
  await expect(sign(nft.key, password())).rejects.toThrow("unlock");
  await expect(sign(nft.key, nftPassword, a, password())).rejects.toThrow("card");
  await expect(sign(nft.key.replace(tokenId, "lab:changed"))).rejects.toThrow("does not match");
  const unrelated = await prepareNft(aAddress, tokenId, "Kolekcja", image, nftPassword);
  await expect(sign(unrelated.key)).rejects.toThrow("does not match");
}, 15_000);

it("accepts exactly 64 valid transfers and stops before signing the next", async () => {
  // Use two ephemeral signers here to avoid reopening 128 password-protected
  // files. The preceding tests exercise the normal .ipicard signing path.
  const cards = Array.from({ length: 2 }, () => {
    const secret = secp256k1.utils.randomSecretKey();
    const publicKey = Buffer.from(secp256k1.getPublicKey(secret)).toString("hex");
    const bytes = Buffer.from(computeAddress("0x" + publicKey).slice(2), "hex");
    return { secret, publicKey, address: bech32.encode("ipi", bech32.toWords(bytes)) };
  });
  const { mint, key } = await prepareNft(cards[0].address, tokenId, "Limit", image, nftPassword);
  const bytes = Buffer.from(key);
  const { binding } = inspectVirtualKey(bytes);
  const unlocked = await openVirtualKey(bytes, binding, nftPassword);
  const history: Transfer[] = [];
  try {
    for (let i = 0; i < 64; i++) {
      const card = cards[i % 2];
      const action = {
        ...binding, action: "transfer" as const, owner: card.address, recipient: cards[(i + 1) % 2].address,
        sequence: String(i), expiresHeight: String(i + 100),
      };
      const proof = unlocked.sign(virtualActionBytes(action));
      const transfer_nft = virtualActionMessage(action, unlocked.publicKey, proof).transfer_nft!;
      const signature = secp256k1.sign(digest(mint, transfer_nft), card.secret, { prehash: false, lowS: true, format: "compact" });
      history.push({ publicKey: card.publicKey, signature: Buffer.from(signature).toString("hex"), transfer_nft });
    }
  } finally {
    unlocked.dispose();
    for (const card of cards) card.secret.fill(0);
  }
  expect(historyState(mint, history)).toEqual({ owner: cards[0].address, sequence: "64" });
  await expect(signTransfer(mint, history, key, nftPassword, a, aPassword, bAddress)).rejects.toThrow("64 transfers");
}, 15_000);
