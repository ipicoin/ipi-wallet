import { expect, it, vi } from "vitest";
import { evmFees } from "./evm-fees.js";

it("applies the Polygon minimum tip while bounding the total per gas", async () => {
  const rpc = vi.fn().mockResolvedValueOnce({ baseFeePerGas: ["0x1", "0x2"] }).mockResolvedValueOnce("0x1");
  expect(await evmFees(137, rpc)).toEqual({ type: 2, price: 25000000004n, priority: 25000000000n, required: 25000000002n });
});

it("requires a supported fee model and enforces the BSC price cap", async () => {
  const rpc = vi.fn().mockResolvedValueOnce("0x1").mockResolvedValueOnce("0x2540be401");
  await expect(evmFees(8453, rpc)).rejects.toThrow(/Balance/);
  expect(rpc).not.toHaveBeenCalled();
  expect(await evmFees(56, rpc)).toMatchObject({ type: 0, price: 1n });
  await expect(evmFees(56, rpc)).rejects.toThrow(/limits/);
  expect(rpc.mock.calls).toEqual([["eth_gasPrice", []], ["eth_gasPrice", []]]);
});

it.each([null, {}, { gasLimit: "0x5208", baseFeePerGas: "0x7", priorityFeePerGas: "0x0" },
  { gasLimit: "0x5208", baseFeePerGas: "0x7", priorityFeePerGas: "0x77359401" },
])("rejects malformed or out-of-policy Linea quotes without a generic fallback", async quote => {
  const rpc = vi.fn().mockResolvedValue(quote);
  await expect(evmFees(59144, rpc)).rejects.toThrow(/Linea/);
  expect(rpc).toHaveBeenCalledOnce();
});

it("keeps the Flare price cap even when the base is above half the ceiling", async () => {
  const quote = (gwei: bigint) => "0x" + (gwei * 1_000_000_000n).toString(16);
  const fees = (base: bigint) => evmFees(14, async method => method === "eth_feeHistory"
    ? { baseFeePerGas: [quote(base), quote(base)] } : quote(1n));
  expect(await fees(1848n)).toMatchObject({ price: 2_000_000_000_000n, required: 1_849_000_000_000n });
  await expect(fees(2000n)).rejects.toThrow(/maximum fee/);
});
