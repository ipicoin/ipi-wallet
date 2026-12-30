import type { BackupPreview } from "./backup.js";
import type { Group, GroupAction, GroupPreview, GroupReview } from "./groups.js";

export type PilotRequest =
  | { action: "pilot"; op: "list" | "save" | "open" | "clear" }
  | { action: "pilot"; op: "apply-group"; id: string }
  | { action: "pilot"; op: "local"; vault: string }
  | { action: "pilot"; op: "review"; change: GroupAction; address?: string }
  | { action: "pilot"; op: "sign" | "restore"; id: string; password: string }
  | { action: "pilot"; op: "export"; mode: "full" | "sync"; password: string }
  | { action: "pilot"; op: "preview" | "copy-card"; password: string };

export type PilotResult =
  | { view: "list"; groups: Group[] }
  | { view: "card-copy"; path: string }
  | { view: "group"; group: Group; signed?: boolean; saved?: string }
  | { view: "group-preview"; data: GroupPreview }
  | { view: "review"; review: GroupReview }
  | { view: "preview"; id: string; sync: boolean; data: BackupPreview }
  | { view: "saved" | "restored"; sync: boolean; path: string; count: number }
  | { view: "cancelled" };
