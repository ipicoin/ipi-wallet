import { beforeEach, expect, it, vi } from "vitest";
import { checkedRpc, quantity } from "./evm-rpc.js";
import { fetchJson } from "./network.js";

vi.mock("./network.js", () => ({ fetchJson: vi.fn() }));
const network = { chainId: 137, rpc: "https://rpc.invalid" };
const request = vi.mocked(fetchJson);
beforeEach(() => { request.mockReset(); });

it("checks the chain before disclosing the account or token", async () => {
  request.mockImplementationOnce(async (_, init) => ({ ...JSON.parse(String(init?.body)), result: "0x1" }));
  await expect(checkedRpc(network)).rejects.toThrow("137");
  expect(request).toHaveBeenCalledTimes(1);
  expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({ method: "eth_chainId", params: [] });
});

it("keeps the approved endpoint fixed and rejects mismatched replies", async () => {
  const input = { ...network };
  request.mockImplementationOnce(async (_, init) => ({ ...JSON.parse(String(init?.body)), result: "0x89" }))
    .mockResolvedValueOnce({ jsonrpc: "2.0", id: -1, result: "0x0" });
  const call = await checkedRpc(input);
  input.rpc = "https://other.invalid";
  await expect(call("eth_getBalance", ["test", "latest"])).rejects.toThrow(/response/);
  expect(request.mock.calls.map(([url]) => url)).toEqual([network.rpc, network.rpc]);
});

it("preserves uint256 values and rejects malformed quantities", () => {
  expect(quantity("0x" + "f".repeat(64))).toBe(2n ** 256n - 1n);
  for (const raw of ["0x", "0x00", "0x01", "0x" + "f".repeat(65), "-1", "1", false, undefined]) {
    expect(() => quantity(raw)).toThrow();
  }
});
