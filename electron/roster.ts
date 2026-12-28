import { decide } from "@ipi/rom";
import type { SharedAction, SharedStatus } from "./shared-types.js";

type Roster = { members: number[]; invited: number[]; role: SharedStatus["role"]; issue: string | null };

// Only indices are shared with ROM. Zero denotes the missing target of create and accept.
export function roster(members: string[], invitations: string[], card: string, linked: boolean,
    count: number, operation?: SharedAction["kind"], target?: string) {
  const ids = new Map<string, number>();
  const id = (address: string) => {
    if (!ids.has(address)) ids.set(address, ids.size + 1);
    return ids.get(address)!;
  };
  const result = decide<Roster>("vault-rosters", {
    members: members.map(id), invited: invitations.map(id), role: "none", issue: null,
  }, "access", { card: id(card), count, linked, operation: operation ?? null, target: target ? id(target) : null });
  if (result.issue) throw new Error(result.issue);
  return result.role;
}

export function replayRoster(entries: { action: string; controller: string; address: string }[]) {
  const cards = ["", ...new Set(entries.flatMap(e => [e.controller, e.address]).filter(Boolean))].sort();
  const result = decide<Roster>("vault-rosters", { members: [], invited: [], role: "none", issue: null }, "replay", {
    actions: entries.map(e => e.action), controllers: entries.map(e => cards.indexOf(e.controller)),
    targets: entries.map(e => cards.indexOf(e.address)),
  });
  return { members: result.members.map(i => cards[i]), invitations: result.invited.map(i => cards[i]) };
}
