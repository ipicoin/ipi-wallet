import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bech32 } from "@scure/base";
import { AuthInfo, TxRaw } from "cosmjs-types/cosmos/tx/v1beta1/tx";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { CARD_VAULT, CHAIN, ENDPOINTS } from "./config.js";
import { testKeyring } from "./fixtures/keyring.js";
import { fetchJson } from "./network.js";
import { coversVaultFee, queryVaultFeeGrant, requireInvitationGrant } from "./vault-feegrant.js";

// V1 is only available to this isolated contract double.
vi.mock("./config.js", async original => {
  const config = await original<typeof import("./config.js")>();
  return { ...config, CARD_VAULT: { ...config.CARD_VAULT, codeId: "82" } };
});
vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
const request = vi.mocked(fetchJson);
const vault = bech32.encode("ipi", bech32.toWords(Buffer.alloc(32, 3)));
const controller = bech32.encode("ipi", bech32.toWords(Buffer.alloc(20, 7)));
const execute = "/cosmwasm.wasm.v1.MsgExecuteContract";
const fee = CARD_VAULT.executeFeeBase;
const cap = (BigInt(fee) * 2n).toString();
const coin = (amount: unknown) => ({ denom: "aipi", amount });
const allowanceUrl = (signer: string) => `${ENDPOINTS.rest}/cosmos/feegrant/v1beta1/allowance/${vault}/${signer}`;

// Same response as the in-memory IPI keeper and codec in verify-vault.sh.
function grant(grantee = controller, spend_limit: unknown = [coin(cap)], expiration: unknown = null) {
  return { allowance: { granter: vault, grantee, allowance: {
    "@type": "/cosmos.feegrant.v1beta1.AllowedMsgAllowance",
    allowed_messages: [execute],
    allowance: { "@type": "/cosmos.feegrant.v1beta1.BasicAllowance", spend_limit, expiration },
  } } };
}

async function lookup(payload: unknown) {
  request.mockResolvedValueOnce(payload);
  return queryVaultFeeGrant(vault, controller);
}

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
  vi.resetModules();
});

it("queries one exact vault and card, accepting only the configured grant structure", async () => {
  expect(await lookup(grant())).toEqual({ limit: BigInt(cap), expiresAt: null });
  expect(request).toHaveBeenCalledExactlyOnceWith(allowanceUrl(controller));
  const { allowance } = grant();
  const allowed = allowance.allowance;
  const basic = allowed.allowance;
  const nested = (fields: object) => ({ allowance: { ...allowance, allowance: { ...allowed, ...fields } } });
  for (const payload of [
    null, {}, { allowances: [allowance] }, grant(vault),
    { allowance: { ...allowance, granter: controller } },
    { allowance: { ...allowance, allowance: basic } },
    nested({ allowed_messages: [] }), nested({ allowed_messages: [execute, "/cosmos.bank.v1beta1.MsgSend"] }),
    nested({ allowedMessages: [execute] }), nested({ allowance: undefined }),
    nested({ allowance: { ...basic, "@type": "/cosmos.feegrant.v1beta1.PeriodicAllowance" } }),
    nested({ allowance: { ...basic, spendLimit: [] } }),
    nested({ allowance: { "@type": basic["@type"] } }),
  ]) expect(await lookup(payload)).toBeNull();
  const camel = { "@type": allowed["@type"], allowedMessages: [execute], allowance: {
    "@type": basic["@type"], spendLimit: [],
  } };
  expect(await lookup({ allowance: { ...allowance, allowance: camel } })).toEqual({ limit: null, expiresAt: null });
});

it("rejects malformed or ambiguous spend limits and keeps full integer precision", async () => {
  for (const limit of [
    null, {}, [null], [{ denom: "ipi", amount: cap }], [coin(cap), coin(cap)],
    ...[Number(cap), "0", "001", "1.5", "-1", "1e27", " 77", String(1n << 256n)].map(amount => [coin(amount)]),
  ]) expect(await lookup(grant(controller, limit))).toBeNull();
  const large = await lookup(grant(controller, [coin("9007199254740993")]));
  expect(coversVaultFee(large, "9007199254740992", true)).toBe(true);
  expect(coversVaultFee(large, "9007199254740993", true)).toBe(false);
  expect(coversVaultFee(large, "9007199254740993", false)).toBe(true);
  expect(coversVaultFee(large, "9007199254740994", false)).toBe(false);
  const memberGrant = await lookup(grant(controller, []));
  expect(coversVaultFee(memberGrant, cap, false)).toBe(true);
  expect(() => requireInvitationGrant(memberGrant)).toThrow("invitation fee grant");
});

it("checks expiration even for unlimited allowances and rejects malformed timestamps", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2030-01-01T00:00:00Z"));
  const limitedTime = await lookup(grant(controller, [], "2030-01-01T00:00:00.123000000Z"));
  expect(coversVaultFee(limitedTime, fee, false)).toBe(true);
  now.mockReturnValue(Date.parse("2030-01-01T00:00:00.123Z"));
  expect(coversVaultFee(limitedTime, fee, false)).toBe(false);
  for (const date of ["2030-02-31T12:00:00Z", "2030-13-01T12:00:00Z", "2030-01-01", "", 0, {}]) {
    expect(await lookup(grant(controller, [], date))).toBeNull();
  }
});

async function setupVault(asMember = false) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const frame = { url: "http://127.0.0.1:5173/" };
  const invoke = async (name: string, ...args: unknown[]) =>
    handlers.get(name)!({ senderFrame: frame, sender: { mainFrame: frame } }, ...args);
  const profile = mkdtempSync(join(tmpdir(), "vault-ipc-"));
  onTestFinished(() => rmSync(profile, { recursive: true, force: true }));
  vi.doMock("electron", () => ({
    safeStorage: testKeyring(),
    app: { getPath: () => profile, isPackaged: false, requestSingleInstanceLock: () => true,
      enableSandbox: vi.fn(), on: vi.fn(), whenReady: () => new Promise(() => {}) },
    ipcMain: { handle: handlers.set.bind(handlers) },
  }));
  const { secretKey, publicKey } = secp256k1.keygen();
  const signer = bech32.encode("ipi", bech32.toWords(keccak_256(secp256k1.getPublicKey(secretKey, false).slice(1)).slice(-20)));
  const card = { initialized: true, reader: "simulated", publicKey: Buffer.from(publicKey).toString("hex"),
    credentialSalt: "00".repeat(16), security: { supported: true } };
  const sign = vi.fn((digest: string) => {
    const der = secp256k1.sign(Buffer.from(digest, "hex"), secretKey, { prehash: false, format: "der" });
    return { publicKey: card.publicKey, signatureDer: Buffer.from(der).toString("hex") };
  });
  vi.doMock("node:child_process", () => ({
    spawn(_command: string, [, action]: string[]) {
      const stdin = new PassThrough();
      const stdout = new EventEmitter();
      const child = Object.assign(new EventEmitter(), { stdin, stdout, stderr: new EventEmitter() });
      stdin.once("data", data => {
        const [profile, , digest] = JSON.parse(data.toString());
        expect(profile).toBe("ipi");
        const reply = action === "status-profile" ? card : action === "verify-profile" ? { verified: true, reader: card.reader } :
          action === "sign-profile" ? sign(digest) : null;
        stdout.emit("data", Buffer.from(JSON.stringify(reply)));
        child.emit("close", 0);
      });
      return child;
    },
  }));
  const broadcast = vi.fn(async (_tx: Uint8Array, txHash: string) => ({ txHash, height: "14", events: [] }));
  vi.doMock("./transactions.js", async original => ({
    ...await original<typeof import("./transactions.js")>(), broadcastAndConfirm: broadcast,
  }));
  await import("./main.js");

  const invitee = asMember ? controller : signer;
  const member = asMember ? signer : controller;
  const state = {
    cardBalance: String(fee), vaultBalance: cap, remaining: cap as string | null,
    expiration: null as string | null, sponsorMember: true,
  };
  request.mockImplementation(async url => {
    if (url === allowanceUrl(invitee)) {
      if (state.remaining === null) throw new Error("HTTP 404");
      return grant(invitee, [coin(state.remaining)], state.expiration);
    }
    if (url === allowanceUrl(member)) {
      if (!state.sponsorMember) throw new Error("HTTP 404");
      return grant(member, []);
    }
    if (url.endsWith("/node_info")) return { default_node_info: { network: CHAIN.cosmosChainId } };
    if (url.endsWith("/syncing")) return { syncing: false };
    if (url.endsWith("/blocks/latest")) return { block: { header: { chain_id: CHAIN.cosmosChainId, height: "105" } } };
    if (url.includes(`/balances/${signer}/`)) return { balance: { denom: "aipi", amount: state.cardBalance } };
    if (url.includes(`/balances/${vault}/`)) return { balance: { denom: "aipi", amount: state.vaultBalance } };
    if (url.endsWith(`/accounts/${signer}`)) return { account: { address: signer, account_number: "17", sequence: "3" } };
    if (url.endsWith(`/contract/${vault}`)) return { address: vault, contract_info: { code_id: CARD_VAULT.codeId } };
    if (url.includes(`/contract/${vault}/smart/`)) {
      const query = JSON.parse(Buffer.from(decodeURIComponent(url.split("/").at(-1)!), "base64").toString());
      const replies: Record<string, unknown> = {
        config: { member_count: 1, denom: "aipi" },
        member: { member: query.member?.address === member ? { address: member } : null },
        invitation: { invitation: query.invitation?.address === invitee ? { address: invitee } : null },
        members: { members: [{ address: member }] }, invitations: { invitations: [{ address: invitee }] },
      };
      return { data: replies[Object.keys(query)[0]] };
    }
    throw new Error("Unexpected request");
  });
  const unlock = () => invoke("security:unlock", "00".repeat(32), card.credentialSalt);
  const review = () => (asMember ? invoke("vault:review-cancel", vault, invitee)
    : invoke("vault:review-accept", vault)) as Promise<{ reviewId: string; feeGranter: string | null }>;
  const confirm = (id: string) => invoke("vault:execute", id);
  return { state, signer, invitee, unlock, review, confirm, sign, broadcast };
}

it("blocks acceptance when the grant is gone, including after a controller-paid review", async () => {
  const { state, unlock, review, confirm, sign, broadcast } = await setupVault();
  state.remaining = null;
  await expect(review()).rejects.toThrow("invitation fee grant");
  state.remaining = "0";
  await expect(review()).rejects.toThrow("invitation fee grant");
  state.remaining = "1";
  state.expiration = "2001-01-01T00:00:00Z";
  await expect(review()).rejects.toThrow("invitation fee grant");
  state.expiration = null;
  const personal = await review();
  expect(personal.feeGranter).toBeNull();
  await unlock();
  state.remaining = null;
  await expect(confirm(personal.reviewId)).rejects.toThrow("invitation fee grant");
  expect(sign).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
});

it.each([true, false])("checks the invitee's grant separately from cancellation sponsorship (%s)", async sponsored => {
  const { state, signer, invitee, unlock, review, confirm, sign, broadcast } = await setupVault(true);
  state.sponsorMember = sponsored;
  state.remaining = null;
  await expect(review()).rejects.toThrow("invitation fee grant");
  state.remaining = "1";
  const cancellation = await review();
  expect(cancellation).toMatchObject({ action: "cancel", signer, target: invitee, feeGranter: sponsored ? vault : null });
  await unlock();
  state.remaining = null;
  await expect(confirm(cancellation.reviewId)).rejects.toThrow("invitation fee grant");
  expect(sign).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();
});

it("pins the fee payer through IPC review, rechecks sponsorship and signs only for the reviewed payer", async () => {
  const { state, signer, review, unlock, confirm, sign, broadcast } = await setupVault();
  const sponsored = await review();
  expect(sponsored).toMatchObject({ action: "accept", signer, fee, feeGranter: vault });
  await unlock();
  state.expiration = "2001-01-01T00:00:00Z";
  await expect(confirm(sponsored.reviewId)).rejects.toThrow("fee grant");
  state.expiration = null;
  state.vaultBalance = "1";
  await expect(confirm(sponsored.reviewId)).rejects.toThrow("no longer pay");
  state.vaultBalance = cap;
  state.remaining = null;
  await expect(confirm(sponsored.reviewId)).rejects.toThrow("invitation fee grant");
  state.remaining = fee;
  await expect(confirm(sponsored.reviewId)).rejects.toThrow("fee grant");
  expect(sign).not.toHaveBeenCalled();
  expect(broadcast).not.toHaveBeenCalled();

  state.cardBalance = "1";
  await expect(review()).rejects.toThrow("cannot pay");
  state.cardBalance = fee;
  const personal = await review();
  expect(personal).toMatchObject({ signer, fee, feeGranter: null });
  state.remaining = cap;
  state.cardBalance = "1";
  await expect(confirm(personal.reviewId)).rejects.toThrow("active card address cannot pay");
  expect(sign).not.toHaveBeenCalled();
  state.cardBalance = fee;
  await confirm(personal.reviewId);
  expect(sign).toHaveBeenCalledTimes(1);
  expect(broadcast).toHaveBeenCalledTimes(1);
  const signed = TxRaw.decode(broadcast.mock.calls[0][0]);
  expect(AuthInfo.decode(signed.authInfoBytes).fee).toMatchObject({ granter: "", amount: [coin(fee)] });

  // The fake endpoint keeps the invitation pending for a fresh sponsored review.
  state.cardBalance = "1";
  const renewed = await review();
  expect(renewed.feeGranter).toBe(vault);
  await unlock();
  await confirm(renewed.reviewId);
  expect(sign).toHaveBeenCalledTimes(2);
  expect(broadcast).toHaveBeenCalledTimes(2);
  const paidByVault = TxRaw.decode(broadcast.mock.calls[1][0]);
  expect(AuthInfo.decode(paidByVault.authInfoBytes).fee).toMatchObject({ granter: vault, amount: [coin(fee)] });
});
