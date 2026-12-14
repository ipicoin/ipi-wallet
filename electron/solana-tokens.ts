import { fetchJson } from "./network.js";
import { watchAddress } from "./watch-networks.js";

const endpoint = "https://api.mainnet.solana.com";
const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const programs = [
  { program: "SPL", programId: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA" },
  { program: "Token-2022", programId: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" },
] as const;
const maxAccounts = 256;
const maxBalance = (1n << 64n) - 1n;
let requestId = 0;

export type SolanaTokenBalance = {
  mint: string;
  program: typeof programs[number]["program"];
  decimals: number;
  balance: string;
};

function check(ok: unknown, message = "Invalid Solana token response"): asserts ok {
  if (!ok) throw new Error(message);
}

function object(value: unknown): Record<string, unknown> {
  check(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function publicKey(value: unknown) {
  check(typeof value === "string" && value === watchAddress("solana", value));
  return value;
}

async function rpc(method: "getGenesisHash" | "getTokenAccountsByOwner", params: unknown[]) {
  const id = ++requestId;
  const reply = object(await fetchJson(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  }));
  check(reply.id === id && reply.jsonrpc === "2.0" && !("error" in reply) && "result" in reply);
  return reply.result;
}

export async function solanaTokens(rawAddress: unknown): Promise<SolanaTokenBalance[]> {
  const owner = watchAddress("solana", rawAddress);
  check(await rpc("getGenesisHash", []) === genesis, "Expected Solana mainnet");
  const accounts = new Set<string>();
  const totals = new Map<string, SolanaTokenBalance>();
  for (const { program, programId } of programs) {
    const result = object(await rpc("getTokenAccountsByOwner", [
      owner, { programId }, { commitment: "finalized", encoding: "jsonParsed" },
    ]));
    const slot = object(result.context).slot;
    check(typeof slot === "number" && Number.isSafeInteger(slot) && slot >= 0 && Array.isArray(result.value));
    check(accounts.size + result.value.length <= maxAccounts, "Too many Solana token accounts to display");
    for (const entry of result.value) {
      const row = object(entry);
      const pubkey = publicKey(row.pubkey);
      check(!accounts.has(pubkey), "Duplicate Solana token account");
      accounts.add(pubkey);

      const account = object(row.account);
      check(account.executable === false && account.owner === programId);
      const parsed = object(object(account.data).parsed);
      check(parsed.type === "account");
      const info = object(parsed.info);
      check(info.owner === owner && (info.state === "initialized" || info.state === "frozen"));
      const mint = publicKey(info.mint);
      // uiAmount can round balances or incorporate Token-2022 display
      // multipliers. Keep only the public integer amount and mint decimals.
      const { amount, decimals } = object(info.tokenAmount);
      check(typeof amount === "string" && /^(0|[1-9]\d{0,19})$/.test(amount));
      check(typeof decimals === "number" && Number.isInteger(decimals) && decimals >= 0 && decimals <= 255);
      const previous = totals.get(mint);
      check(!previous || (previous.program === program && previous.decimals === decimals),
        "Conflicting Solana mint metadata");
      const total = BigInt(previous?.balance ?? 0) + BigInt(amount);
      check(total <= maxBalance);
      totals.set(mint, { program, mint, decimals, balance: total.toString() });
    }
  }
  return [...totals.values()].filter(row => row.balance !== "0")
    .sort((a, b) => a.mint < b.mint ? -1 : a.mint > b.mint ? 1 : 0);
}
