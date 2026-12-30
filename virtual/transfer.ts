import { decide } from "@ipi/rom";
import { createHash } from "node:crypto";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import {
  address, base64Bytes, type Binding, ntagProof, record, validateBinding,
} from "../../ipi-nft-studio/electron/nft-sdk/core.js";
import { virtualActionBytes, virtualActionMessage } from "../../ipi-nft-studio/electron/virtual-nft-action.js";
import {
  inspectVirtualKey, openVirtualKey, VIRTUAL_KEY_MAX_BYTES,
} from "../../ipi-nft-studio/electron/virtual-nft-key.js";
import { inspectCard, signWithCard } from "./card.js";
import { virtualNftProfile } from "./nft.js";

export type Transfer = {
  publicKey: string;
  signature: string;
  transfer_nft: {
    token_id: string;
    authorization: { sequence: string; expires_height: string; signature: string };
    recipient: string;
  };
};

const limit = 64;

function cardAddress(value: unknown): string {
  const valid = address(value, "card address");
  if (bech32.decodeToBytes(valid).bytes.length !== 20) throw new Error("Expected a 20-byte card address.");
  return valid;
}

// The caller checks metadata, artwork and key via verifyNft. Recheck the
// public mint proof here so a replay cannot use another issuer or collection.
function originalMint(mintJson: string) {
  if (typeof mintJson !== "string" || mintJson.length > 4096) throw new Error("Invalid lab mint.");
  const mint = record(record(JSON.parse(mintJson)).mint);
  const binding = validateBinding({
    chainId: virtualNftProfile.chainId, collection: virtualNftProfile.collection,
    tokenId: mint.token_id as string, tokenUri: mint.token_uri as string, metadataSha256: mint.metadata_sha256 as string,
  });
  const publicKey = base64Bytes(mint.chip_public_key, 33, "NFT key");
  const owner = cardAddress(mint.owner);
  const message = ntagProof.mintMessage({
    ...binding, issuer: virtualNftProfile.issuer, owner, publicKey,
    signature: base64Bytes(mint.chip_proof, 64, "mint proof"),
  });
  if (JSON.stringify(message, null, 2) + "\n" !== mintJson) throw new Error("Unexpected mint document.");
  return { binding, publicKey, owner, hash: createHash("sha256").update(mintJson).digest("hex") };
}

function intent(binding: Binding, owner: string, recipient: string, index: number) {
  cardAddress(recipient);
  // The disposable VM replays entry i at block 3 + i, following instantiate and mint.
  return { ...binding, owner, recipient, action: "transfer" as const, sequence: String(index), expiresHeight: String(100 + index) };
}

function cardDigest(hash: string, transfer_nft: Transfer["transfer_nft"]) {
  return createHash("sha256").update("ipi-virtual-lab/transfer/v1\0" + hash + "\0" + JSON.stringify({ transfer_nft })).digest();
}

function exact(value: unknown, keys: string[]) {
  const fields = Object.keys(record(value, "transfer"));
  if (fields.length !== keys.length || fields.some((name, i) => name !== keys[i])) throw new Error("Invalid transfer fields.");
}

function replay(mintJson: string, transfers: Transfer[], signer?: string, recipient?: string) {
  if (!Array.isArray(transfers) || transfers.length > limit) throw new Error("Expected at most 64 transfers.");
  const mint = originalMint(mintJson);
  const senders: string[] = [], recipients: string[] = [];
  let previous = mint.owner;
  for (const [i, entry] of transfers.entries()) {
    exact(entry, ["publicKey", "signature", "transfer_nft"]);
    const { publicKey, signature, transfer_nft } = entry;
    exact(transfer_nft, ["token_id", "authorization", "recipient"]);
    exact(transfer_nft.authorization, ["sequence", "expires_height", "signature"]);
    if (typeof publicKey !== "string" || !/^0[23][a-f0-9]{64}$/.test(publicKey) ||
        typeof signature !== "string" || !/^[a-f0-9]{128}$/.test(signature)) throw new Error("Invalid card proof.");
    const key = Buffer.from(publicKey, "hex");
    const point = secp256k1.Point.fromBytes(key);
    const account = keccak_256(point.toBytes(false).subarray(1)).subarray(-20);
    senders.push(bech32.encode("ipi", bech32.toWords(account)));
    recipients.push(cardAddress(transfer_nft.recipient));
  }
  const cards = [...new Set([mint.owner, ...senders, ...recipients, signer, recipient])];
  const state = decide("lab-ownership", { owner: 0, sequence: 0, transferable: false, issue: null }, "replay", {
    original: 0, senders: senders.map(id => cards.indexOf(id)), recipients: recipients.map(id => cards.indexOf(id)),
    signer: signer === undefined ? null : cards.indexOf(signer), recipient: recipient === undefined ? null : cards.indexOf(recipient),
  });
  if (state.issue) throw new Error(state.issue);
  for (const [i, { publicKey, signature, transfer_nft }] of transfers.entries()) {
    const key = Buffer.from(publicKey, "hex");
    const action = intent(mint.binding, previous, transfer_nft.recipient, i);
    const proof = base64Bytes(transfer_nft.authorization.signature, 64, "NFT authorization");
    const message = virtualActionMessage(action, mint.publicKey, proof);
    // NFT Studio canonicalizes the signature. Compare all fields, including exact
    // sequence, expiry and token, before accepting the separate card signature.
    if (JSON.stringify(message.transfer_nft) !== JSON.stringify(transfer_nft)) throw new Error("Transfer message changed.");
    if (!secp256k1.verify(Buffer.from(signature, "hex"), cardDigest(mint.hash, transfer_nft), key,
      { prehash: false, lowS: true, format: "compact" })) throw new Error("Invalid card signature.");
    previous = action.recipient;
  }
  return { mint, owner: cards[state.owner]!, index: state.sequence };
}

/** Reconstruct one local file history. A copied file can have its own independent history. */
export function historyState(mintJson: string, transfers: Transfer[]) {
  const { owner, index } = replay(mintJson, transfers);
  return { owner, sequence: String(index) };
}

export async function signTransfer(
  mintJson: string, transfers: Transfer[], key: string, nftPassword: string,
  cardText: string, cardPassword: string, recipient: string,
): Promise<Transfer> {
  const card = inspectCard(cardText);
  const { mint, owner, index } = replay(mintJson, transfers, card.address, recipient);
  const action = intent(mint.binding, owner, recipient, index);
  if (typeof key !== "string" || key.length > VIRTUAL_KEY_MAX_BYTES) throw new Error("Invalid .ipi key.");
  const bytes = Buffer.from(key);
  const header = inspectVirtualKey(bytes);
  const canonical = { ...record(JSON.parse(key)), binding: mint.binding };
  if (!Buffer.from(header.publicKey).equals(mint.publicKey) || JSON.stringify(canonical, null, 2) + "\n" !== key) {
    throw new Error("NFT key does not match the mint.");
  }
  const opened = await openVirtualKey(bytes, mint.binding, nftPassword);
  let proof: Uint8Array;
  try { proof = opened.sign(virtualActionBytes(action)); }
  finally { opened.dispose(); }
  const { transfer_nft } = virtualActionMessage(action, mint.publicKey, proof);
  if (!transfer_nft) throw new Error("Expected a transfer.");
  const signature = await signWithCard(cardText, cardPassword, cardDigest(mint.hash, transfer_nft));
  return { publicKey: card.publicKey, signature: Buffer.from(signature).toString("hex"), transfer_nft };
}
