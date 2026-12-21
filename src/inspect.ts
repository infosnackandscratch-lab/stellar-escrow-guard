import { getOperations, getTransaction } from "./horizon.js";
import { memoBase64ToHex, sha256Hex } from "./memo.js";
import { txUrl, type NetworkConfig } from "./networks.js";

export interface TxReport {
  hash: string;
  successful: boolean;
  ledger: number;
  createdAt: string;
  source: string;
  feeCharged: string;
  memoType: string;
  memoHashHex?: string;
  operations: { type: string; summary: string }[];
  explorerUrl: string;
}

function summarize(op: Record<string, unknown>): string {
  const g = (k: string) => (op[k] === undefined ? "" : String(op[k]));
  switch (op["type"]) {
    case "payment": return `${g("amount")} ${g("asset_type") === "native" ? "XLM" : g("asset_code")} ${g("from")} -> ${g("to")}`;
    case "create_claimable_balance": return `${g("amount")} ${g("asset") === "native" ? "XLM" : g("asset")} locked for ${(op["claimants"] as unknown[] | undefined)?.length ?? 0} claimants`;
    case "claim_claimable_balance": return `balance ${g("balance_id")} claimed by ${g("claimant")}`;
    case "create_account": return `${g("starting_balance")} XLM -> ${g("account")}`;
    case "set_options": return JSON.stringify({ signer: op["signer_key"], weight: op["signer_weight"], master: op["master_key_weight"], thresholds: [op["low_threshold"], op["med_threshold"], op["high_threshold"]] });
    default: return g("source_account");
  }
}

export async function inspectTransaction(net: NetworkConfig, hash: string): Promise<TxReport | null> {
  const tx = await getTransaction(net, hash);
  if (!tx) return null;
  const ops = await getOperations(net, hash);
  const report: TxReport = {
    hash: tx.hash,
    successful: tx.successful,
    ledger: tx.ledger,
    createdAt: tx.created_at,
    source: tx.source_account,
    feeCharged: tx.fee_charged,
    memoType: tx.memo_type,
    operations: ops.map((o) => ({ type: String(o["type"]), summary: summarize(o) })),
    explorerUrl: txUrl(net, tx.hash),
  };
  if (tx.memo_type === "hash" && tx.memo) report.memoHashHex = memoBase64ToHex(tx.memo);
  return report;
}

export interface VerifyResult {
  matches: boolean;
  memoHashHex: string | null;
  fileSha256: string;
}

/** Does this deliverable's SHA-256 equal the MEMO_HASH recorded on the given on-chain transaction? */
export async function verifyDeliverable(net: NetworkConfig, txHash: string, file: Uint8Array): Promise<VerifyResult> {
  const tx = await getTransaction(net, txHash);
  if (!tx) throw new Error("Transaction not found on this network");
  const memoHashHex = tx.memo_type === "hash" && tx.memo ? memoBase64ToHex(tx.memo) : null;
  const fileSha256 = sha256Hex(file);
  return { matches: memoHashHex === fileSha256, memoHashHex, fileSha256 };
}
