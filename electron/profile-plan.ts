import { decide } from "@ipi/rom";

export type ProfileFacts = {
  operation: "initialize" | "change" | "recover";
  connected: boolean; installed: boolean[]; readers: boolean[]; profiles: string[]; recovery: boolean[];
  salts: boolean[]; initialized: boolean[]; keys: boolean[]; states: string[]; attempts: boolean[];
  original: boolean; unchanged: boolean;
};

export function profilePlan(facts: ProfileFacts) {
  const { verify, write, issue } = decide("wallet-profiles", {
    verify: [] as number[], write: [] as number[], issue: null,
  }, "plan", facts);
  if (issue) throw new Error(issue);
  return { verify, write };
}

export type ProfilePlanner = (facts: ProfileFacts) => Promise<ReturnType<typeof profilePlan>>;
