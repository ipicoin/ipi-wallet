import type { Group } from "./groups.js";

export const groupLimit = 64;
export const invitationLimit = 32;

// Use only a roster already confirmed by ROM and Vault V2. A cancelled
// invitation can be reissued to the same address by a different member.
export function invitations(group: Group, account: string) {
  const active = new Set(group.invitations);
  const issuers = new Map<string, string>();
  for (const { action, address, controller } of group.history) {
    if (action === "invite_card" && address && active.has(address)) issuers.set(address, controller);
  }
  const own = [...issuers.values()].filter(sender => sender === account).length;
  return { issuers, own, remaining: groupLimit - group.history.length };
}
