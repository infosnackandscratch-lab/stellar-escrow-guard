import { Account, Asset, Memo, Operation, StrKey, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { toStroops, fromStroops } from "./amounts.js";
import type { AssetSpec, BuildOptions } from "./escrow.js";
import { hashTerms } from "./memo.js";
import type { Payout } from "./splits.js";

/**
 * A "vault" is a dedicated escrow account that nobody controls alone:
 *  - master key weight 0 (the vault key is useless after setup),
 *  - three signers (client, freelancer, arbiter) with weight 1 each,
 *  - all thresholds = 2, so ANY 2-of-3 can release funds,
 *  - its base reserve is paid by the client through Sponsored Reserves (CAP-33),
 *    so the vault can be drained to exactly 0 on payout.
 */
export interface VaultParams {
  client: string;
  freelancer: string;
  arbiter: string;
  /** Public key of the freshly generated vault account. */
  vault: string;
  amount: string;
  asset?: AssetSpec;
  title: string;
}

function toAsset(spec?: AssetSpec): Asset {
  return spec ? new Asset(spec.code, spec.issuer) : Asset.native();
}

export function vaultTermsHash(p: VaultParams): Buffer {
  return hashTerms({
    v: 1,
    kind: "stellar-escrow-guard/vault-2of3",
    client: p.client,
    freelancer: p.freelancer,
    arbiter: p.arbiter,
    vault: p.vault,
    amount: fromStroops(toStroops(p.amount)),
    asset: p.asset ? `${p.asset.code}:${p.asset.issuer}` : "native",
    title: p.title,
  });
}

/**
 * One atomic transaction: sponsor+create the vault with 0 balance, install the 2-of-3 signer set,
 * revoke the vault master key, then fund it. Must be signed by the client AND the vault key.
 */
export function buildVaultSetupTx(source: Account, p: VaultParams, opts: BuildOptions): Transaction {
  for (const a of [p.client, p.freelancer, p.arbiter, p.vault]) {
    if (!StrKey.isValidEd25519PublicKey(a)) throw new Error(`Invalid account ${a}`);
  }
  if (new Set([p.client, p.freelancer, p.arbiter]).size !== 3) {
    throw new Error("Client, freelancer and arbiter must be distinct");
  }
  if (new Set([p.client, p.freelancer, p.arbiter, p.vault]).size !== 4) {
    throw new Error("Vault account must be distinct from client, freelancer and arbiter");
  }
  if (source.accountId() !== p.client) throw new Error("Source account must be the client");

  const b = new TransactionBuilder(source, { fee: opts.fee ?? "100", networkPassphrase: opts.networkPassphrase })
    .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: p.vault }))
    .addOperation(Operation.createAccount({ destination: p.vault, startingBalance: "0" }));
  for (const s of [p.client, p.freelancer, p.arbiter]) {
    b.addOperation(Operation.setOptions({ source: p.vault, signer: { ed25519PublicKey: s, weight: 1 } }));
  }
  return b
    .addOperation(
      Operation.setOptions({ source: p.vault, masterWeight: 0, lowThreshold: 2, medThreshold: 2, highThreshold: 2 }),
    )
    .addOperation(Operation.endSponsoringFutureReserves({ source: p.vault }))
    .addOperation(Operation.payment({ destination: p.vault, asset: toAsset(p.asset), amount: fromStroops(toStroops(p.amount)) }))
    .addMemo(Memo.hash(vaultTermsHash(p).toString("hex")))
    .setTimeout(opts.timeoutSeconds ?? 300)
    .build();
}

/**
 * One atomic transaction that pays every payee out of the vault (all-or-nothing), stamped with the
 * SHA-256 of the delivered work as MEMO_HASH. Fee/sequence come from `source`; funds come from the vault.
 * Needs signatures worth weight >= 2 on the vault (any two of client/freelancer/arbiter) plus the source account.
 */
export function buildSplitPayoutTx(
  source: Account,
  vault: string,
  payouts: Payout[],
  deliverableHash: Buffer,
  opts: BuildOptions & { asset?: AssetSpec },
): Transaction {
  if (!StrKey.isValidEd25519PublicKey(vault)) throw new Error(`Invalid vault account ${vault}`);
  if (deliverableHash.length !== 32) throw new Error("deliverableHash must be 32 bytes (SHA-256)");
  if (payouts.length === 0) throw new Error("No payouts");
  if (payouts.length > 99) throw new Error("A transaction holds at most 100 operations");
  const b = new TransactionBuilder(source, { fee: opts.fee ?? "100", networkPassphrase: opts.networkPassphrase });
  for (const p of payouts) {
    if (!StrKey.isValidEd25519PublicKey(p.account)) throw new Error(`Invalid payout destination ${p.account}`);
    const normalizedAmount = fromStroops(toStroops(p.amount));
    b.addOperation(Operation.payment({ source: vault, destination: p.account, asset: toAsset(opts.asset), amount: normalizedAmount }));
  }
  return b.addMemo(Memo.hash(deliverableHash.toString("hex"))).setTimeout(opts.timeoutSeconds ?? 300).build();
}
