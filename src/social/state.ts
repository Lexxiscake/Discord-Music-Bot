import { WouldYouRatherQuestion } from "./content";

export interface WyrPoll {
  question: WouldYouRatherQuestion;
  a: Set<string>;
  b: Set<string>;
  createdAt: number;
}

export const wyrPolls = new Map<string, WyrPoll>();

export function pruneWyrPolls(maxAgeMs = 7 * 24 * 60 * 60 * 1000): void {
  const now = Date.now();
  for (const [id, poll] of wyrPolls) {
    if (now - poll.createdAt > maxAgeMs) wyrPolls.delete(id);
  }
}
