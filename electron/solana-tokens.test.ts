import { base58 } from "@scure/base";
import { beforeEach, expect, it, vi } from "vitest";
import { fetchJson } from "./network.js";
import { solanaTokens } from "./solana-tokens.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));

const request = vi.mocked(fetchJson);
const spl = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const token2022 = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const genesis = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const address = (n: number) => {
  const bytes = Buffer.alloc(32, 7);
  bytes.writeUInt32BE(n);
  return base58.encode(bytes);
};
const owner = address(1);
const account = (n: number, programId = spl, mint = address(2), amount = "1") => ({
  pubkey: address(n),
  account: {
    owner: programId, executable: false,
    data: { parsed: { type: "account", info: {
      mint, owner, state: "initialized",
      tokenAmount: { amount, decimals: 9, uiAmount: 999, uiAmountString: "misleading" },
    } } },
  },
});

function response(result: unknown, fields: object = {}) {
  request.mockImplementationOnce(async (url, init) => {
    expect(url).toBe("https://api.mainnet.solana.com");
    expect(init?.method).toBe("POST");
    return { jsonrpc: "2.0", id: JSON.parse(String(init?.body)).id, result, ...fields };
  });
}
function fixture(first: unknown[], second: unknown[] = []) {
  response(genesis);
  response({ context: { slot: 1 }, value: first });
  response({ context: { slot: 2 }, value: second });
}
beforeEach(() => { request.mockReset(); });

it("validates the public key and mainnet before sharing an owner address", async () => {
  for (const bad of [false, null, {}, "secret words", address(1) + "0", base58.encode(Buffer.alloc(64))]) {
    await expect(solanaTokens(bad)).rejects.toThrow("address");
  }
  expect(request).not.toHaveBeenCalled();
  response("other cluster");
  await expect(solanaTokens(owner)).rejects.toThrow("mainnet");
  expect(request).toHaveBeenCalledOnce();
  expect(JSON.stringify(request.mock.calls)).not.toContain(owner);
});

it("combines initialized and frozen accounts per mint without floating point or untrusted labels", async () => {
  const frozen = account(15, spl, address(2), "3");
  frozen.account.data.parsed.info.state = "frozen";
  const extended = account(17, token2022, address(3), "18446744073709551615");
  Object.assign(extended.account.data.parsed.info.tokenAmount, { decimals: 255, symbol: "USDC", price: 99 });
  fixture([account(14, spl, address(2), "9007199254740992"), frozen, account(16, spl, address(4), "0")], [extended]);
  expect(await solanaTokens(" " + owner + " ")).toEqual([
    { program: "SPL", mint: address(2), balance: "9007199254740995", decimals: 9 },
    { program: "Token-2022", mint: address(3), balance: "18446744073709551615", decimals: 255 },
  ]);
  const calls = request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));
  expect(new Set(calls.map(c => c.id))).toHaveLength(3);
  expect(calls.map(c => [c.method, c.params])).toEqual([
    ["getGenesisHash", []],
    ...[spl, token2022].map(programId => [
      "getTokenAccountsByOwner", [owner, { programId }, { commitment: "finalized", encoding: "jsonParsed" }],
    ]),
  ]);
});

it("returns an empty result only after both programs respond", async () => {
  fixture([], []);
  expect(await solanaTokens(owner)).toEqual([]);
  expect(request).toHaveBeenCalledTimes(3);
});

it.each([{ error: {} }, { id: -1 }, { jsonrpc: "1.0" }])("discards partial results after a bad response %o", async fields => {
  response(genesis);
  response({ context: { slot: 1 }, value: [account(3)] });
  response({ context: { slot: 2 }, value: [] }, fields);
  await expect(solanaTokens(owner)).rejects.toThrow("response");
});

it("rejects foreign, executable, unparsed and malformed account records", async () => {
  for (const invalidate of [
    row => { row.account.owner = token2022; },
    row => { row.account.executable = true; },
    row => { row.pubkey = "malformed"; },
    row => { row.account.data.parsed.info.owner = address(8); },
    row => { row.account.data.parsed.info.mint = " " + address(2); },
    row => { row.account.data.parsed.info.state = "uninitialized"; },
    row => { row.account.data.parsed.type = "mint"; },
    row => { Object.assign(row.account, { data: ["AAAA", "base64"] }); },
  ] satisfies Array<(row: ReturnType<typeof account>) => void>) {
    request.mockReset();
    const row = account(6);
    invalidate(row);
    fixture([row]);
    await expect(solanaTokens(owner)).rejects.toThrow();
  }
});

it("rejects malformed, overflowing and conflicting mint amounts", async () => {
  for (const field of [{ amount: "18446744073709551616" }, { amount: "-1" }, { amount: "1e2" },
    { amount: "00" }, { amount: 1 }, { decimals: -1 }, { decimals: 256 }, { decimals: 0.1 }, { decimals: "6" }]) {
    request.mockReset();
    const row = account(6);
    Object.assign(row.account.data.parsed.info.tokenAmount, field);
    fixture([row]);
    await expect(solanaTokens(owner)).rejects.toThrow();
  }
  request.mockReset();
  fixture([account(3), account(4, spl, address(2), "18446744073709551615")]);
  await expect(solanaTokens(owner)).rejects.toThrow("response");
  request.mockReset();
  const conflict = account(4);
  conflict.account.data.parsed.info.tokenAmount.decimals = 6;
  fixture([account(3), conflict]);
  await expect(solanaTokens(owner)).rejects.toThrow("Conflicting");
  request.mockReset();
  fixture([account(3)], [account(4, token2022)]);
  await expect(solanaTokens(owner)).rejects.toThrow("Conflicting");
});

it("rejects duplicates within or across token programs and never silently truncates", async () => {
  fixture([account(3), account(3)]);
  await expect(solanaTokens(owner)).rejects.toThrow("Duplicate");
  request.mockReset();
  fixture([account(3)], [account(3, token2022, address(5))]);
  await expect(solanaTokens(owner)).rejects.toThrow("Duplicate");
  const rows = Array.from({ length: 256 }, (_, i) => account(10 + i));
  request.mockReset();
  fixture(rows);
  expect(await solanaTokens(owner)).toEqual([{ mint: address(2), balance: "256", decimals: 9, program: "SPL" }]);
  request.mockReset();
  fixture(rows, [account(300, token2022, address(4))]);
  await expect(solanaTokens(owner)).rejects.toThrow("Too many");
});
