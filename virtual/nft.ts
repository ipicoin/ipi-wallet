// Offline drafts only. NFT Studio authenticates the token binding in the .ipi
// and binds the initial owner and issuer in the separate v2 mint proof.
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { bech32 } from "@scure/base";
import {
  address, base64Bytes, metadata as buildMetadata, ntagProof, record, tokenId as validateTokenId,
} from "../../ipi-nft-studio/electron/nft-sdk/core.js";
import {
  createVirtualKey, inspectVirtualKey, openVirtualKey, VIRTUAL_KEY_MAX_BYTES,
} from "../../ipi-nft-studio/electron/virtual-nft-key.js";

const chainId = "ipi-virtual-lab-1";
function labAddress(label: string, size: number) {
  const bytes = createHash("sha256").update(chainId + "/" + label).digest().subarray(0, size);
  return bech32.encode("ipi", bech32.toWords(bytes));
}
export const virtualNftProfile = Object.freeze({
  chainId, collection: labAddress("virtual-nft", 32), issuer: labAddress("issuer", 20),
});

type Profile = { chainId: string; collection: string; issuer: string };
// Only the native in-memory integration knows its runtime contract address.
function profileFor(fixture?: Profile): Profile {
  if (fixture === undefined) return virtualNftProfile;
  const { chainId, collection, issuer } = fixture;
  if (chainId !== "ipi-parameter-fixture-1") throw new Error("Expected the offline integration chain.");
  address(collection, "fixture collection", true);
  cardAddress(issuer);
  return { chainId, collection, issuer };
}

function cardAddress(owner: unknown) {
  const valid = address(owner, "virtual card address");
  if (bech32.decodeToBytes(valid).bytes.length !== 20) throw new Error("Expected a 20-byte virtual card address.");
  return valid;
}

function checkPassword(password: string) {
  if (typeof password !== "string" || password.length > 256 || !password.trim() ||
      /\p{Cs}/u.test(password) || Array.from(password).length < 12 || Array.from(password).length > 128) {
    throw new Error("Use an NFT password of 12–128 characters.");
  }
}

// Check the PNG container and chunk checksums without decompressing untrusted images.
function png(image: Uint8Array) {
  if (!(image instanceof Uint8Array) || image.length > 1024 * 1024) throw new Error("Choose a PNG up to 1 MiB.");
  const data = Buffer.from(image);
  if (!data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) throw new Error("Expected PNG artwork.");
  let compressedBytes = 0;
  for (let at = 8; at + 12 <= data.length;) {
    const length = data.readUInt32BE(at);
    const end = at + 8 + length;
    if (end + 4 > data.length || data.readUInt32BE(end) !== crc32(data.subarray(at + 4, end))) break;
    const type = data.toString("latin1", at + 4, at + 8);
    if (at === 8) {
      if (type !== "IHDR" || length !== 13) break;
      const width = data.readUInt32BE(at + 8), height = data.readUInt32BE(at + 12);
      if (!width || !height || width > 4096 || height > 4096) break;
    } else if (type === "IHDR" || ["acTL", "fcTL", "fdAT"].includes(type)) break;
    if (type === "IDAT") compressedBytes += length;
    if (type === "IEND") {
      if (length === 0 && compressedBytes > 0 && end + 4 === data.length) return data;
      break;
    }
    at = end + 4;
  }
  throw new Error("Invalid PNG artwork.");
}

function draft(profile: Profile, tokenId: string, name: string, image: Uint8Array) {
  if (typeof name !== "string" || name.trim() !== name || !name ||
      Buffer.byteLength(name) > 128 || /[\p{Cs}\p{Cf}\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) {
    throw new Error("Use a visible NFT name up to 128 UTF-8 bytes without spaces at either end.");
  }
  const id = validateTokenId(tokenId);
  const art = buildMetadata({
    name, description: "Offline virtual NFT draft", image: png(image),
    attributes: [{ trait_type: "IPI identity", value: "Virtual file" }],
  });
  const binding = {
    chainId: profile.chainId, collection: profile.collection, tokenId: id,
    tokenUri: art.tokenUri, metadataSha256: art.metadataSha256,
  };
  return { binding, metadata: Buffer.from(art.bytes).toString("utf8") };
}

const serialized = (data: object) => JSON.stringify(data, null, 2) + "\n";

export async function prepareNft(
  owner: string, tokenId: string, name: string, image: Uint8Array, password: string, fixture?: Profile,
) {
  cardAddress(owner);
  checkPassword(password);
  const profile = profileFor(fixture);
  const { issuer } = profile;
  const { binding, metadata } = draft(profile, tokenId, name, image);
  const key = await createVirtualKey(binding, password);
  try {
    const message = ntagProof.proofMessage(ntagProof.bindingHash(binding), ntagProof.mintNonce(issuer, owner));
    const mint = ntagProof.mintMessage({ ...binding, issuer, owner, publicKey: key.publicKey, signature: key.sign(message) });
    return { key: key.bytes.toString("utf8"), mint: serialized(mint), metadata, tokenUri: binding.tokenUri };
  } finally { key.dispose(); }
}

function document(text: string, limit = 4096) {
  if (typeof text !== "string" || text.length > limit || Buffer.byteLength(text) > limit) {
    throw new Error("Invalid virtual NFT document size.");
  }
  try { return record(JSON.parse(text)); }
  catch { throw new Error("Invalid virtual NFT document."); }
}

/** Validate our complete offline draft. This says nothing about current on-chain ownership. */
export async function verifyNft(
  key: string, mint: string, metadata: string, image: Uint8Array, password: string, fixture?: Profile,
) {
  const profile = profileFor(fixture);
  checkPassword(password);
  const envelope = document(key, VIRTUAL_KEY_MAX_BYTES);
  const bytes = Buffer.from(key);
  const header = inspectVirtualKey(bytes);
  const { tokenId } = header.binding;
  const name = document(metadata).name;
  if (typeof name !== "string") throw new Error("Missing NFT name.");
  const expected = draft(profile, tokenId, name, image);
  const { binding } = expected;
  // Compare complete documents against the format we emit, including the
  // final newline. Duplicate fields or unreviewed mint options cannot survive.
  if (metadata !== expected.metadata || serialized({ ...envelope, binding }) !== key) {
    throw new Error("NFT metadata, image or collection changed.");
  }
  const fields = record(document(mint).mint);
  const owner = cardAddress(fields.owner);
  const signature = base64Bytes(fields.chip_proof, 64, "NFT proof");
  const message = ntagProof.mintMessage({
    ...binding, issuer: profile.issuer, owner, publicKey: header.publicKey, signature,
  });
  if (mint !== serialized(message)) throw new Error("NFT mint message changed.");
  const opened = await openVirtualKey(bytes, binding, password);
  opened.dispose();
  return { owner, tokenId, name, tokenUri: binding.tokenUri };
}
