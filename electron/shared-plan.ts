import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { Any } from "cosmjs-types/google/protobuf/any";
import { MsgSend } from "cosmjs-types/cosmos/bank/v1beta1/tx";
import { MsgExecuteContract, MsgInstantiateContract } from "cosmjs-types/cosmwasm/wasm/v1/tx";
import { base64, record, tokenId } from "./nft-inventory.js";
import { displayAmountToUint128 } from "./security.js";
import { address, type SharedNetwork, uint } from "./shared-network.js";
import { actionGas, createGas, sharedFee } from "./shared-fees.js";
import type { SharedAction, SharedReview, SharedStatus } from "./shared-types.js";

const funds = (amount: string) => [{ denom: "aipi", amount }];
const json = (message: object) => Buffer.from(JSON.stringify(message));
function execute(sender: string, contract: string, message: object) {
  const value = MsgExecuteContract.encode(MsgExecuteContract.fromPartial({ sender, contract, msg: json(message) })).finish();
  return Any.fromPartial({ typeUrl: "/cosmwasm.wasm.v1.MsgExecuteContract", value });
}

function display(amount: string) {
  const padded = amount.padStart(19, "0");
  return (padded.slice(0, -18) + "." + padded.slice(-18)).replace(/0+$/, "").replace(/\.$/, "") + " IPI";
}

// Only accept the transfer variant of the NTAG v2 handoff. Rebuild the exact signed intent
// from the trusted issuance rather than forwarding arbitrary station JSON to the chain.
async function objectTransfer(net: SharedNetwork, status: SharedStatus, source: string) {
  const { card, vault, physical, height } = status;
  if (!physical || !vault || typeof source !== "string" || source.length > 8192) throw new Error("Invalid object handoff");
  const input = record(JSON.parse(source));
  const msg = record(input.message ?? input);
  if (Object.keys(msg).length !== 1) throw new Error("Expected one NFT transfer");
  const t = record(msg.transfer_nft);
  const token_id = tokenId(t.token_id);
  const recipient = address(t.recipient);
  const auth = record(t.authorization);
  const sequence = uint(auth.sequence, 64, true), expires_height = uint(auth.expires_height);
  const signature = base64(auth.signature);
  const [owner, issuance] = await Promise.all([
    net.owner(token_id, physical), net.rest.query({ issuance: { token_id } }, physical),
  ]);
  if (owner !== vault && (owner !== card || recipient !== vault)) throw new Error("Expected a transfer into or out of this wallet");
  const remaining = BigInt(expires_height) - BigInt(height);
  if (owner === recipient || remaining <= 0n || remaining > 1000n || issuance.burned !== false ||
      issuance.token_id !== token_id || issuance.action_sequence !== sequence) throw new Error("Stale object transfer");
  const ext = record(issuance.extension);
  const key = base64(ext.chip_public_key);
  if (key.length !== 33 || signature.length !== 64 || typeof ext.binding_sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(ext.binding_sha256)) throw new Error("Invalid object identity");
  const field = (value: string) => {
    const data = Buffer.from(value);
    const length = Buffer.alloc(2);
    length.writeUInt16BE(data.length);
    return Buffer.concat([length, data]);
  };
  const counters = Buffer.alloc(16);
  counters.writeBigUInt64BE(BigInt(sequence));
  counters.writeBigUInt64BE(BigInt(expires_height), 8);
  const preimage = Buffer.concat([Buffer.from("IPI_NFT_ACTION_V2\0"), Buffer.from(ext.binding_sha256, "hex"),
    field("transfer"), field(owner), field(recipient), sha256(new Uint8Array()), counters]);
  if (!p256.verify(signature, sha256(preimage), key, { prehash: false, lowS: true, format: "compact" })) {
    throw new Error("The chip proof does not authorize this transfer");
  }
  const transfer = { token_id, recipient, authorization: { sequence, expires_height, signature: signature.toString("base64") } };
  const message = owner === vault ? execute(card, vault, { transfer_physical: transfer }) : execute(card, physical, { transfer_nft: transfer });
  return { owner, recipient, token_id, expires_height, message };
}

// Construct only typed operations. Neither a contract address nor arbitrary protobuf bytes come from the renderer.
export async function planShared(net: SharedNetwork, status: SharedStatus, action: SharedAction) {
  const { card, vault, digital, physical, chainId, role } = status;
  const messages: Any[] = [];
  const details: SharedReview["details"] = [];
  const warnings: string[] = [];
  const detail = (label: string, value: string) => { details.push({ label, value }); };
  const destination = async (target: string) => {
    const recipient = address(target);
    if (recipient === vault) throw new Error("Choose another recipient");
    if (recipient.length !== card.length) await net.verifyVault(address(recipient, 32));
    return recipient;
  };
  const spend = (amount: string) => {
    if (BigInt(amount) > BigInt(status.balance)) throw new Error("Insufficient shared balance");
    detail("Wallet pays", display(amount));
  };
  const offer = async (id: string, expected: string) => {
    const [owner, listing] = await Promise.all([net.owner(id), net.listing(id)]);
    if (owner !== expected || (listing && listing.seller !== owner)) throw new Error("NFT owner changed");
    return listing;
  };
  let cardCost = 0n;
  let gas = actionGas;
  let invitee: string | undefined;
  if (action.kind === "create") {
    if (vault !== null || role !== "none") throw new Error("A wallet is already linked");
    const amount = action.amount === "0" ? "0" : displayAmountToUint128(action.amount);
    detail("Initial deposit", display(amount));
    detail("Vault code ID", net.profile.codeId);
    detail("Digital collection", digital);
    if (physical) detail("Object collection", physical);
    warnings.push("Keep this wallet address. Each accepted card can spend all assets and remove other cards.");
    cardCost = BigInt(amount);
    gas = createGas;
    const value = MsgInstantiateContract.encode(MsgInstantiateContract.fromPartial({
      sender: card, codeId: BigInt(net.profile.codeId), label: "IPI shared wallet",
      msg: json({ expected_chain_id: chainId, digital, physical }), funds: amount === "0" ? [] : funds(amount),
    })).finish();
    messages.push(Any.fromPartial({ typeUrl: "/cosmwasm.wasm.v1.MsgInstantiateContract", value }));
  } else {
    if (!vault || role !== (action.kind === "accept" ? "invited" : "member")) throw new Error("Card access changed");
    const call = (msg: object) => messages.push(execute(card, vault, msg));
    switch (action.kind) {
      case "accept":
        warnings.push("This card will have full access to the shared wallet. Personal assets stay at the card address until you move them.");
        call({ accept_invitation: {} });
        break;
      case "invite": case "remove": case "cancelInvite": {
        const target = address(action.address, 20);
        const active = status.members.includes(target), pending = status.invitations.includes(target);
        detail("Controller", target);
        if (action.kind === "invite") {
          if (active || pending) throw new Error("Card already linked or invited");
          warnings.push("After acceptance this card can spend all funds, move every digital NFT and remove your card.");
          invitee = target;
          call({ invite_card: { address: target } });
        } else if (action.kind === "remove") {
          if (!active || status.members.length <= 1) throw new Error("Cannot remove the last or an inactive card");
          warnings.push("This also cancels invitations issued by the removed card.");
          if (target === card) warnings.push("You are removing your own access to the shared wallet.");
          call({ remove_card: { address: target } });
        } else {
          if (!pending) throw new Error("No pending invitation");
          call({ cancel_invitation: { address: target } });
        }
        break;
      }
      case "deposit": {
        const amount = displayAmountToUint128(action.amount);
        cardCost = BigInt(amount);
        call({ assert_member: {} });
        detail("From card to shared wallet", display(amount));
        const value = MsgSend.encode(MsgSend.fromPartial({ fromAddress: card, toAddress: vault, amount: funds(amount) })).finish();
        messages.push(Any.fromPartial({ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value }));
        break;
      }
      case "send": {
        const recipient = await destination(action.recipient);
        const amount = displayAmountToUint128(action.amount);
        detail(recipient.length === card.length ? "Recipient · personal account" : "Recipient · shared wallet", recipient);
        spend(amount);
        call({ transfer: { recipient, amount } });
        break;
      }
      case "buy": {
        const id = tokenId(action.tokenId);
        const listing = await net.listing(id);
        if (!listing || listing.listingId !== action.listingId || listing.price !== action.price ||
            listing.seller === vault || await net.owner(id) !== listing.seller ||
            BigInt(listing.expiresHeight) <= BigInt(status.height)) throw new Error("This offer is no longer available");
        detail("Collection", digital);
        detail("NFT", id);
        detail("Seller", listing.seller);
        detail("Listing", listing.listingId);
        detail("Expires at block", listing.expiresHeight);
        spend(listing.price);
        call({ buy: { token_id: id, listing_id: listing.listingId, price: listing.price } });
        break;
      }
      case "list": case "cancel": case "transfer": {
        const token_id = tokenId(action.tokenId);
        const old = await offer(token_id, vault);
        if (action.listingId !== (old?.listingId ?? null) || (action.kind === "cancel" && !old) ||
            (old && BigInt(old.expiresHeight) <= BigInt(status.height))) {
          throw new Error("Listing changed. Refresh My NFTs and review again.");
        }
        const expected_listing_id = old?.listingId ?? "0";
        detail("Collection", digital);
        detail("NFT", token_id);
        if (old) {
          detail("Current listing #" + old.listingId, display(old.price));
          detail("Current expiry block", old.expiresHeight);
        } else detail("Current listing", "None");
        if (action.kind === "list") {
          const price = displayAmountToUint128(action.priceIpi);
          const expires_height = uint(action.expiresHeight);
          if (BigInt(expires_height) <= BigInt(status.height)) throw new Error("Choose a future expiry block");
          detail("Public sale price", display(price));
          detail("Expires at block", expires_height);
          if (old) warnings.push("This replaces the current offer.");
          call({ list: { token_id, expected_listing_id, price, expires_height } });
        } else if (action.kind === "cancel") {
          call({ cancel: { token_id, expected_listing_id } });
        } else {
          const recipient = await destination(action.recipient);
          detail(recipient.length === card.length ? "Recipient · personal account" : "Recipient · shared wallet", recipient);
          warnings.push("This transfers the NFT without payment and cancels any current listing.");
          call({ transfer_nft: { token_id, expected_listing_id, recipient } });
        }
        break;
      }
      case "migrate": {
        const ids = action.tokenIds;
        if (!Array.isArray(ids) || !ids.length || ids.length > 8 || new Set(ids).size !== ids.length) {
          throw new Error("Choose one to eight distinct NFTs");
        }
        const offers = await Promise.all(ids.map(id => offer(tokenId(id), card)));
        detail("Collection", digital);
        detail("New owner", vault);
        warnings.push("These NFTs will belong to the shared wallet. Transfers clear existing listings and item approvals.");
        call({ assert_member: {} });
        ids.forEach((token_id, i) => {
          const old = offers[i];
          detail("NFT", token_id);
          if (old) detail("Cancels listing #" + old.listingId, display(old.price));
          messages.push(execute(card, digital, { transfer_nft: { token_id, recipient: vault } }));
        });
        gas += BigInt(ids.length - 1) * 500_000n;
        break;
      }
      case "physical": {
        const t = await objectTransfer(net, status, action.message);
        if (t.owner === vault) await destination(t.recipient);
        detail("Object collection", physical!);
        detail("NFT", t.token_id);
        detail("From", t.owner);
        detail(t.recipient.length === card.length ? "Recipient · personal account" : "Recipient · shared wallet", t.recipient);
        detail("Proof expires at block", t.expires_height);
        warnings.push("Transfer without payment. Moving this NFT again requires the same physical chip.");
        if (t.owner === card) call({ assert_member: {} });
        messages.push(t.message);
        break;
      }
      default: throw new Error("Unknown shared wallet operation");
    }
  }
  const fee = sharedFee(gas).toString();
  if (cardCost + BigInt(fee) > BigInt(status.cardBalance)) throw new Error("Fund this card address on Finance for the deposit and network fee");
  if (action.kind === "create" || action.kind === "deposit") {
    const remaining = BigInt(status.cardBalance) - cardCost - BigInt(fee);
    detail("Card balance after deposit and fee", display(remaining.toString()));
    if (remaining < sharedFee(actionGas)) warnings.push("This card will need more IPI to pay for its next wallet action.");
  }
  const account = await net.account(card);
  net.current();
  return { account, messages, details, warnings, fee, gas, invitee };
}
