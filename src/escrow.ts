import {
  Account,
  Asset,
  Claimant,
  Memo,
  Operation,
  StrKey,
  Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { toStroops, fromStroops } from "./amounts.js";
import { hashTerms } from "./memo.js";

export interface AssetSpec {
  code: string;
  issuer: string;
}

export interface EscrowTerms {
  /** Funds the escrow and may reclaim it after the deadline. */
  client: string;
  /** May claim the funds any time before the deadline. */
  freelancer: string;
  /** Decimal amount, up to 7 places. */
  amount: string;
  /** Omit for native XLM. */
  asset?: AssetSpec;
  /** Unix seconds. Freelancer can claim strictly before; client can reclaim at/after. */
  deadline: number;
  title: string;
}

export interface BuildOptions {
  networkPassphrase: string;
  /** Base fee in stroops per operation. Default 100. */
  fee?: string;
  /** Seconds the transaction remains valid for submission. Default 300. */
  timeoutSeconds?: number;
}

function toAsset(spec?: AssetSpec): Asset {
  return spec ? new Asset(spec.code, spec.issuer) : Asset.native();
}

function validateTerms(t: EscrowTerms): void {
  if (!StrKey.isValidEd25519PublicKey(t.client)) throw new Error("Invalid client account");
  if (!StrKey.isValidEd25519PublicKey(t.freelancer)) throw new Error("Invalid freelancer account");
  if (t.client === t.freelancer) throw new Error("Client and freelancer must differ");
  toStroops(t.amount);
  if (!Number.isInteger(t.deadline) || t.deadline <= 0) throw new Error("Deadline must be unix seconds");
  if (!t.title || t.title.length > 200) throw new Error("Title required (max 200 chars)");
}

/** The exact claimants/predicates used by the escrow. Exposed for tests and the web verifier. */
export function escrowClaimants(t: EscrowTerms): Claimant[] {
  const before = Claimant.predicateBeforeAbsoluteTime(String(t.deadline));
  return [
    // Freelancer: only strictly before the deadline.
    new Claimant(t.freelancer, before),
    // Client: only once the deadline has passed (refund window).
    new Claimant(t.client, Claimant.predicateNot(Claimant.predicateBeforeAbsoluteTime(String(t.deadline)))),
  ];
}

/** Hash that is written into the create transaction's MEMO_HASH, committing to the terms on-chain. */
export function termsHash(t: EscrowTerms): Buffer {
  validateTerms(t);
  return hashTerms({
    v: 1,
    kind: "stellar-escrow-guard/claimable-balance",
    client: t.client,
    freelancer: t.freelancer,
    amount: fromStroops(toStroops(t.amount)),
    asset: t.asset ? `${t.asset.code}:${t.asset.issuer}` : "native",
    deadline: t.deadline,
    title: t.title,
  });
}

function builder(source: Account, opts: BuildOptions): TransactionBuilder {
  return new TransactionBuilder(source, {
    fee: opts.fee ?? "100",
    networkPassphrase: opts.networkPassphrase,
  });
}

/** Unsigned tx (source = client) that locks funds in a time-bounded Claimable Balance. */
export function buildCreateEscrowTx(source: Account, terms: EscrowTerms, opts: BuildOptions): Transaction {
  validateTerms(terms);
  if (source.accountId() !== terms.client) throw new Error("Source account must be the client");
  return builder(source, opts)
    .addOperation(
      Operation.createClaimableBalance({
        asset: toAsset(terms.asset),
        amount: fromStroops(toStroops(terms.amount)),
        claimants: escrowClaimants(terms),
      }),
    )
    .addMemo(Memo.hash(termsHash(terms).toString("hex")))
    .setTimeout(opts.timeoutSeconds ?? 300)
    .build();
}

/** Unsigned claim tx. Used by the freelancer (release) before the deadline, or the client (refund) after. */
export function buildClaimTx(source: Account, balanceId: string, opts: BuildOptions): Transaction {
  if (!/^[0-9a-fA-F]{72}$/.test(balanceId)) throw new Error("balanceId must be 72 hex chars (Horizon format)");
  return builder(source, opts)
    .addOperation(Operation.claimClaimableBalance({ balanceId }))
    .setTimeout(opts.timeoutSeconds ?? 300)
    .build();
}

// ---------- Predicate evaluation (mirrors protocol semantics; used by the CLI and web verifier) ----------

export interface HorizonPredicate {
  and?: HorizonPredicate[];
  or?: HorizonPredicate[];
  not?: HorizonPredicate;
  abs_before?: string;
  abs_before_epoch?: string;
  rel_before?: string;
}

/** Evaluate a Horizon-style predicate at unix time `now`. `createdAt` is needed for relative predicates. */
export function evaluatePredicate(p: HorizonPredicate, now: number, createdAt?: number): boolean {
  if (p.and) return p.and.every((x) => evaluatePredicate(x, now, createdAt));
  if (p.or) return p.or.some((x) => evaluatePredicate(x, now, createdAt));
  if (p.not) return !evaluatePredicate(p.not, now, createdAt);
  if (p.abs_before_epoch !== undefined) return now < Number(p.abs_before_epoch);
  if (p.abs_before !== undefined) return now < Math.floor(Date.parse(p.abs_before) / 1000);
  if (p.rel_before !== undefined) {
    if (createdAt === undefined) throw new Error("createdAt required for relative predicates");
    return now < createdAt + Number(p.rel_before);
  }
  return true; // unconditional
}

export interface HorizonClaimableBalance {
  id: string;
  asset: string;
  amount: string;
  sponsor?: string;
  last_modified_time?: string;
  claimants: { destination: string; predicate: HorizonPredicate }[];
}

export type EscrowPhase = "freelancer-window" | "refund-window";

export interface EscrowStatus {
  balanceId: string;
  amount: string;
  asset: string;
  phase: EscrowPhase;
  /** Accounts that can claim at the evaluated time. */
  claimableBy: string[];
}

export function escrowStatus(cb: HorizonClaimableBalance, now: number): EscrowStatus {
  const created = cb.last_modified_time ? Math.floor(Date.parse(cb.last_modified_time) / 1000) : undefined;
  const claimableBy = cb.claimants.filter((c) => evaluatePredicate(c.predicate, now, created)).map((c) => c.destination);
  const phase: EscrowPhase = claimableBy.length > 0 && claimableBy.length < cb.claimants.length && cb.claimants[0] && claimableBy[0] === cb.claimants[0].destination
    ? "freelancer-window"
    : "refund-window";
  return { balanceId: cb.id, amount: cb.amount, asset: cb.asset, phase, claimableBy };
}

export { xdr };
