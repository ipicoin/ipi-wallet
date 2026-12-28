import { decide } from "@ipi/rom";

export function relayProof(action: "config" | "contract" | "review" | "pool" | "slots", facts: unknown) {
  const { error, route } = decide("station-relays", { error: null as string | null, route: [] as number[] }, action, facts);
  if (error) {
    const labels: Record<string, string> = {
      admin: "Contract is upgradeable by an external administrator",
      code: "Contract does not use the approved code ID",
      address: "Contract response does not match the requested address",
    };
    throw new Error(labels[error] ?? error);
  }
  return route;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Match a REST response to the exact contract requested and the configured code. */
export function verifyContractInfo(payload: unknown, address: string, expectedCodeId: string): void {
  if (!isObject(payload)) throw new Error("Contract response does not match the requested address");
  if ("contract_info" in payload && "contractInfo" in payload) throw new Error("Ambiguous contract info");
  const info = payload.contract_info ?? payload.contractInfo;
  if (!isObject(info) || ("code_id" in info && "codeId" in info)) throw new Error("Malformed contract info");
  const codeId = info.code_id ?? info.codeId;
  if (typeof codeId !== "string" && !Number.isSafeInteger(codeId)) throw new Error("Malformed contract code ID");
  relayProof("contract", { code: String(codeId), approved: expectedCodeId, observed: payload.address === address,
    admin: info.admin !== undefined && info.admin !== null && info.admin !== "" });
}

function fields(config: Record<string, unknown>) {
  const field = (value: unknown) => typeof value === "string" || Number.isSafeInteger(value) ? String(value) : "";
  return { denom: field(config.denom), count: field(config.relay_count), slot: field(config.slot) };
}

export function verifiedRelaySlot(config: Record<string, unknown>): number {
  relayProof("config", fields(config));
  return Number(config.slot);
}

export function verifiedRelaySlots(configs: Record<string, unknown>[], expected: number[] | null) {
  return relayProof("slots", { configs: configs.map(fields), expected });
}
