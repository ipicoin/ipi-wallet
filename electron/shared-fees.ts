// Fixed V2 lab gas budgets. All amounts are exact aipi.
export const createGas = 1_500_000n;
export const actionGas = 1_000_000n;
export const sharedFee = (gas: bigint) => gas * 1_500_000_000n;
