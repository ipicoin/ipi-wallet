import { CHAIN, ENDPOINTS } from "./config.js";
import { fetchJson } from "./network.js";

type VaultFeeGrant = { limit: bigint | null; expiresAt: number | null };

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only accept the two allowance layouts emitted by the configured Card Vault. */
export async function queryVaultFeeGrant(granter: string, grantee: string): Promise<VaultFeeGrant | null> {
  const payload = await fetchJson(
    `${ENDPOINTS.rest}/cosmos/feegrant/v1beta1/allowance/${encodeURIComponent(granter)}/${encodeURIComponent(grantee)}`,
  ).catch(() => null);
  const grant = isObject(payload) && payload.allowance;
  if (!isObject(grant) || grant.granter !== granter || grant.grantee !== grantee) return null;

  const allowed = grant.allowance;
  if (!isObject(allowed) || allowed["@type"] !== "/cosmos.feegrant.v1beta1.AllowedMsgAllowance") return null;
  if ("allowed_messages" in allowed && "allowedMessages" in allowed) return null;
  const messages = allowed.allowed_messages ?? allowed.allowedMessages;
  if (!Array.isArray(messages) || messages.length !== 1 || messages[0] !== "/cosmwasm.wasm.v1.MsgExecuteContract") return null;

  const basic = allowed.allowance;
  if (!isObject(basic) || basic["@type"] !== "/cosmos.feegrant.v1beta1.BasicAllowance") return null;
  if ("spend_limit" in basic && "spendLimit" in basic) return null;
  const coins = basic.spend_limit ?? basic.spendLimit;
  if (!Array.isArray(coins) || coins.length > 1) return null;
  let limit = null;
  if (coins.length) {
    const coin: unknown = coins[0];
    if (!isObject(coin) || coin.denom !== CHAIN.baseDenom
      || typeof coin.amount !== "string" || !/^[1-9]\d{0,77}$/.test(coin.amount)) return null;
    limit = BigInt(coin.amount);
    if (limit >= (1n << 256n)) return null;
  }

  let expiresAt = null;
  const expiry = basic.expiration;
  if (expiry !== null && expiry !== undefined) {
    // Cosmos protobuf timestamps use UTC with up to nine fractional digits.
    if (typeof expiry !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(expiry)) return null;
    expiresAt = Date.parse(expiry);
    if (!Number.isFinite(expiresAt) || new Date(expiresAt).toISOString().slice(0, 19) !== expiry.slice(0, 19)) return null;
  }
  return { limit, expiresAt };
}

function isActive(grant: VaultFeeGrant | null): grant is VaultFeeGrant {
  return grant !== null && (grant.expiresAt === null || grant.expiresAt > Date.now());
}

export function requireInvitationGrant(grant: VaultFeeGrant | null): void {
  // Both acceptance and cancellation unconditionally revoke the invitee's
  // bounded allowance, irrespective of who pays for the transaction.
  if (!isActive(grant) || grant.limit === null) {
    throw new Error("Cannot verify an active invitation fee grant for the invited card");
  }
}

export function coversVaultFee(grant: VaultFeeGrant | null, fee: string, acceptingInvitation: boolean): boolean {
  if (!isActive(grant)) return false;
  if (grant.limit === null) return true;
  // Ante drops a fully spent grant. Acceptance still needs to revoke it
  // before assigning the member allowance in the very same transaction.
  return acceptingInvitation ? grant.limit > BigInt(fee) : grant.limit >= BigInt(fee);
}
