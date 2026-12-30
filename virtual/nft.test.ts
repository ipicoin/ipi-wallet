import { randomBytes } from "node:crypto";
import { crc32 } from "node:zlib";
import { bech32 } from "@scure/base";
import { beforeAll, expect, it } from "vitest";
import { hashHex, ntagProof, rawCid } from "../../ipi-nft-studio/electron/nft-sdk/core.js";
import { inspectVirtualKey, openVirtualKey } from "../../ipi-nft-studio/electron/virtual-nft-key.js";
import { generateCard, inspectCard } from "./card.js";
import { prepareNft, verifyNft, virtualNftProfile } from "./nft.js";

const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
const tokenId = "art:007";
const name = "Złota łódź";
const password = randomBytes(22).toString("base64url");
const fixture = {
  chainId: "ipi-parameter-fixture-1",
  collection: bech32.encode("ipi", bech32.toWords(Buffer.alloc(32, 3))),
  issuer: bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, 7))),
};
let owner: string;
let nft: Awaited<ReturnType<typeof prepareNft>>;
const serialized = (data: object) => JSON.stringify(data, null, 2) + "\n";

beforeAll(async () => {
  owner = inspectCard(await generateCard("Card A", randomBytes(24).toString("hex"))).address;
  nft = await prepareNft(owner, tokenId, name, image, password);
});

it("reopens the encrypted .ipi in NFT Studio and verifies its mint proof for a virtual card", async () => {
  const { key, mint, metadata, tokenUri } = nft;
  expect(JSON.stringify(nft)).not.toContain(password);
  expect(mint + metadata).not.toContain(JSON.parse(key).ciphertext);
  expect(tokenUri).toBe("ipfs://" + rawCid(Buffer.from(metadata)));
  expect(JSON.parse(metadata)).toMatchObject({
    name, image: "ipfs://" + rawCid(image), image_mime_type: "image/png", image_sha256: hashHex(image),
    attributes: [{ trait_type: "IPI identity", value: "Virtual file" }],
  });
  const { binding, publicKey } = inspectVirtualKey(Buffer.from(key));
  const { chainId, collection, issuer } = virtualNftProfile;
  expect(binding).toEqual({ chainId, collection, tokenId, tokenUri, metadataSha256: hashHex(Buffer.from(metadata)) });
  const opened = await openVirtualKey(Buffer.from(key), binding, password);
  try { expect(Buffer.from(opened.publicKey)).toEqual(Buffer.from(publicKey)); }
  finally { opened.dispose(); }
  const message = JSON.parse(mint).mint;
  const signature = Buffer.from(message.chip_proof, "base64");
  expect(ntagProof.verifyChipSignature(publicKey, ntagProof.bindingHash(binding), ntagProof.mintNonce(issuer, owner), signature)).toBe(true);
  expect(await verifyNft(key, mint, metadata, image, password)).toEqual({ owner, tokenId, name, tokenUri });
});

it("requires both the exact image and metadata, the bound key, and the owner's original mint message", async () => {
  const { key, mint, metadata } = nft;
  const fields = JSON.parse(mint).mint;
  for (const edit of [
    { owner: fixture.issuer }, { token_id: "other" }, { token_uri: "ipfs://other" }, { price: "99" },
    { chip_public_key: "" }, { metadata_sha256: "00".repeat(32) }, { chip_proof: Buffer.alloc(64).toString("base64") },
  ]) {
    await expect(verifyNft(key, serialized({ mint: { ...fields, ...edit } }), metadata, image, password)).rejects.toThrow();
  }
  const wrongChain = JSON.parse(key);
  wrongChain.binding.chainId = "ipi-r1-finance-37905100-1";
  await expect(verifyNft(serialized(wrongChain), mint, metadata, image, password)).rejects.toThrow("collection");
  await expect(verifyNft(key, mint, metadata.replace(name, "Pearl"), image, password)).rejects.toThrow("metadata");
  await expect(verifyNft(key, mint, metadata + " ", image, password)).rejects.toThrow("metadata");
  // A valid PNG with the same pixels but an extra text chunk has a different CID.
  const text = Buffer.from("tEXtTitle\u0000Test");
  const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
  size.writeUInt32BE(text.length - 4);
  checksum.writeUInt32BE(crc32(text));
  const alternate = Buffer.concat([image.subarray(0, -12), size, text, checksum, image.subarray(-12)]);
  await expect(verifyNft(key, mint, metadata, alternate, password)).rejects.toThrow("metadata");
  const another = await prepareNft(owner, tokenId, name, image, password);
  expect(another.metadata).toBe(metadata);
  expect(another.key).not.toBe(key);
  await expect(verifyNft(another.key, mint, metadata, image, password)).rejects.toThrow();
});

it("rejects a bad password, changed authentication tag, duplicate fields and oversized JSON", async () => {
  const { key, mint, metadata } = nft;
  const changed = serialized({ ...JSON.parse(key), tag: Buffer.alloc(16).toString("base64") });
  await expect(verifyNft(changed, mint, metadata, image, password)).rejects.toThrow("unlock");
  await expect(verifyNft(key, mint, metadata, image, password + "x")).rejects.toThrow("unlock");
  for (const raw of ["null", "", "a".repeat(4097), '{"schema":0,' + key.slice(1)]) {
    await expect(verifyNft(raw, mint, metadata, image, password)).rejects.toThrow();
  }
  await expect(verifyNft(key, '{"mint":null,' + mint.slice(1), metadata, image, password)).rejects.toThrow();
});

it("validates the card address, label, identifier, PNG and password before issuing", async () => {
  await expect(prepareNft(fixture.collection, tokenId, name, image, password)).rejects.toThrow("card");
  for (const id of ["", "other/item", "t".repeat(129)]) {
    await expect(prepareNft(owner, id, name, image, password)).rejects.toThrow("token ID");
  }
  for (const label of [" ", " Name", "A\u202eB", "a\n", "ł".repeat(65), "\ud800"]) {
    await expect(prepareNft(owner, tokenId, label, image, password)).rejects.toThrow("name");
  }
  for (const value of ["🙂".repeat(11), "a".repeat(129), " ".repeat(12), password + "\ud800"]) {
    await expect(prepareNft(owner, tokenId, name, image, value)).rejects.toThrow("password");
  }
  const damaged = Buffer.from(image);
  damaged[42] ^= 0x80;
  const wide = Buffer.from(image);
  wide.writeUInt32BE(4097, 16);
  wide.writeUInt32BE(crc32(wide.subarray(12, 29)), 29);
  for (const invalid of [Buffer.alloc(12), image.subarray(0, 40), damaged, wide, Buffer.concat([image, Buffer.alloc(1)]), Buffer.alloc(1024 * 1024 + 1)]) {
    await expect(prepareNft(owner, tokenId, name, invalid, password)).rejects.toThrow("PNG");
    await expect(verifyNft(nft.key, nft.mint, nft.metadata, invalid, password)).rejects.toThrow("PNG");
  }
});

it("isolates native integration drafts from desktop drafts and refuses live profiles", async () => {
  for (const wrong of [
    { ...fixture, chainId: "ipi-r1-finance-37905100-1" }, { ...fixture, collection: owner }, { ...fixture, issuer: fixture.collection },
  ]) {
    await expect(prepareNft(owner, tokenId, name, image, password, wrong)).rejects.toThrow();
    await expect(verifyNft(nft.key, nft.mint, nft.metadata, image, password, wrong)).rejects.toThrow();
  }
  const { key, mint, metadata, tokenUri } = await prepareNft(owner, tokenId, name, image, password, fixture);
  await expect(verifyNft(key, mint, metadata, image, password)).rejects.toThrow("collection");
  await expect(verifyNft(key, mint, metadata, image, password, { ...fixture, issuer: owner })).rejects.toThrow();
  expect(await verifyNft(key, mint, metadata, image, password, fixture)).toEqual({ owner, tokenId, name, tokenUri });
});
