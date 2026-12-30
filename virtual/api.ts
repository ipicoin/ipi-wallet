import type { PilotRequest, PilotResult } from "./pilot-api.js";
export type Account = { name: string; address: string };
export type Token = {
  name: string; tokenId: string; owner: string; tokenUri: string; directory: string;
  owners: string[];
  rehearsal: "passed" | "failed" | "disabled";
};
export type Review = { id: string; recipient: Account };
export type Request =
  | PilotRequest
  | { action: "create"; name: string; password: string }
  | { action: "open"; password: string }
  | { action: "close" }
  | { action: "recipient"; password: string }
  | { action: "transfer"; id: string; cardPassword: string; nftPassword: string }
  | { action: "cancel" }
  | { action: "prepare"; name: string; tokenId: string; image?: Uint8Array; password: string }
  | { action: "check"; password: string };
export type Reply =
  | { kind: "pilot"; result: PilotResult }
  | { kind: "cancelled" | "closed" }
  | { kind: "error"; message: string }
  | { kind: "card"; account: Account; contract: boolean }
  | { kind: "review"; review: Review }
  | { kind: "transferred"; owner: string; sequence: string }
  | { kind: "token"; token: Token; image: Uint8Array };

declare global {
  interface Window { virtualWallet: { run: (request: Request) => Promise<Reply> } }
}
