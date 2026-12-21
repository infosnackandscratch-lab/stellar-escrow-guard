import { StrKey } from "@stellar/stellar-sdk";
import { fromStroops, toStroops } from "./amounts.js";

export interface Share {
  /** Stellar account (G...) receiving this share. */
  account: string;
  /** Share in basis points (1 bp = 0.01%). All shares must sum to 10_000. */
  bps: number;
  label?: string;
}

export interface Payout {
  account: string;
  label?: string;
  bps: number;
  stroops: bigint;
  amount: string;
}

/**
 * Deterministic, loss-free split. Uses the largest-remainder method so the payouts
 * always sum to exactly the total (no stroop is created or destroyed).
 */
export function computeSplits(totalAmount: string, shares: Share[]): Payout[] {
  const total = toStroops(totalAmount);
  if (shares.length === 0) throw new Error("At least one share is required");
  const seen = new Set<string>();
  let bpsSum = 0;
  for (const s of shares) {
    if (!StrKey.isValidEd25519PublicKey(s.account)) throw new Error(`Invalid account ${s.account}`);
    if (seen.has(s.account)) throw new Error(`Duplicate payee ${s.account}`);
    seen.add(s.account);
    if (!Number.isInteger(s.bps) || s.bps <= 0) throw new Error("Each share must be a positive integer number of bps");
    bpsSum += s.bps;
  }
  if (bpsSum !== 10_000) throw new Error(`Shares must sum to 10000 bps (got ${bpsSum})`);

  const rows = shares.map((s, i) => {
    const num = total * BigInt(s.bps);
    return { i, s, floor: num / 10_000n, rem: num % 10_000n };
  });
  let leftover = total - rows.reduce((a, r) => a + r.floor, 0n);
  const order = [...rows].sort((a, b) => (a.rem === b.rem ? a.i - b.i : a.rem > b.rem ? -1 : 1));
  const extra = new Map<number, bigint>();
  for (const r of order) {
    if (leftover <= 0n) break;
    extra.set(r.i, 1n);
    leftover -= 1n;
  }
  return rows.map((r) => {
    const stroops = r.floor + (extra.get(r.i) ?? 0n);
    if (stroops <= 0n) throw new Error(`Payout for ${r.s.account} rounds to zero; increase the amount`);
    const p: Payout = { account: r.s.account, bps: r.s.bps, stroops, amount: fromStroops(stroops) };
    if (r.s.label !== undefined) p.label = r.s.label;
    return p;
  });
}
