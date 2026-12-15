export interface RollResult {
  notation: string;
  count: number;
  sides: number;
  modifier: number;
  rolls: number[];
  total: number;
}

export function parseRoll(input: string): RollResult | null {
  const cleaned = input.replace(/\s+/g, "").toLowerCase();
  const match = /^(\d{1,2})d(\d{1,4})([+-]\d{1,4})?$/.exec(cleaned);
  if (!match) return null;

  const count = Number(match[1]);
  const sides = Number(match[2]);
  const modifier = match[3] ? Number(match[3]) : 0;

  if (count < 1 || count > 20) return null;
  if (sides < 2 || sides > 1000) return null;
  if (Math.abs(modifier) > 1000) return null;

  const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
  const total = rolls.reduce((sum, value) => sum + value, 0) + modifier;

  return { notation: cleaned, count, sides, modifier, rolls, total };
}
