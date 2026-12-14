import { CHAIN, PAYMENT_RELAY } from "./config.js";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Match a REST response to the exact contract requested and the configured code. */
export function verifyContractInfo(payload: unknown, address: string, expectedCodeId: string): void {
  if (!isObject(payload) || payload.address !== address) throw new Error("Contract response does not match the requested address");
  if ("contract_info" in payload && "contractInfo" in payload) throw new Error("Ambiguous contract info");
  const info = payload.contract_info ?? payload.contractInfo;
  if (!isObject(info) || ("code_id" in info && "codeId" in info)) throw new Error("Malformed contract info");
  const codeId = info.code_id ?? info.codeId;
  if ((typeof codeId !== "string" && !Number.isSafeInteger(codeId)) || String(codeId) !== expectedCodeId) {
    throw new Error("Contract does not use the approved code ID");
  }
  if (info.admin !== undefined && info.admin !== null && info.admin !== "") {
    throw new Error("Contract is upgradeable by an external administrator");
  }
}

export function verifiedRelaySlot(config: Record<string, unknown>): number {
  const { count } = PAYMENT_RELAY;
  const slot = config.slot;
  const index = typeof slot === "string" && /^(0|[1-9]\d*)$/.test(slot) ? Number(slot) : slot;
  if (config.denom !== CHAIN.baseDenom || (config.relay_count !== count && config.relay_count !== String(count)) ||
    typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || index >= count) {
    throw new Error("Payment relay configuration is malformed");
  }
  return index;
}
