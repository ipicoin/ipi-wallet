export type CardTransfer = {
  txHash: string;
  sender: string;
  recipient: string;
  amount: string;
  fee: string;
  createdAt: number;
  state: "pending" | "confirmed" | "failed" | "rejected";
  height: string | null;
  code: number | null;
};
