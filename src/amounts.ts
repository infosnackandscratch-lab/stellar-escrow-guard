/** Exact 7-decimal Stellar amount arithmetic on bigint stroops (1 XLM = 10_000_000 stroops). */
export const STROOPS_PER_UNIT = 10_000_000n;
const MAX_INT64 = 9_223_372_036_854_775_807n;

export function toStroops(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount.trim());
  if (!m) throw new Error(`Invalid Stellar amount "${amount}" (use up to 7 decimals)`);
  const whole = BigInt(m[1] as string);
  const frac = BigInt(((m[2] ?? "") + "0000000").slice(0, 7));
  const v = whole * STROOPS_PER_UNIT + frac;
  if (v <= 0n) throw new Error("Amount must be greater than zero");
  if (v > MAX_INT64) throw new Error("Amount exceeds int64 range");
  return v;
}

export function fromStroops(stroops: bigint): string {
  if (stroops < 0n) throw new Error("Negative stroops");
  const whole = stroops / STROOPS_PER_UNIT;
  const frac = (stroops % STROOPS_PER_UNIT).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}
