import { describe, expect, it } from "vitest";
import { Account, Keypair, type Operation } from "@stellar/stellar-sdk";
import {
  TESTNET, buildClaimTx, buildCreateEscrowTx, buildSplitPayoutTx, buildVaultSetupTx, computeSplits, escrowStatus,
  evaluatePredicate, hashTerms, sha256, termsHash, vaultTermsHash, type EscrowTerms, type HorizonClaimableBalance,
} from "../../src/index.js";

const opts = { networkPassphrase: TESTNET.passphrase };
const client = Keypair.random(), freelancer = Keypair.random(), arbiter = Keypair.random(), vault = Keypair.random();
const terms: EscrowTerms = { client: client.publicKey(), freelancer: freelancer.publicKey(), amount: "250", deadline: 2_000_000_000, title: "M1" };
const acct = (k: Keypair) => new Account(k.publicKey(), "100");

describe("create escrow tx", () => {
  const tx = buildCreateEscrowTx(acct(client), terms, opts);
  it("has one CreateClaimableBalance op with two claimants", () => {
    expect(tx.operations).toHaveLength(1);
    const op = tx.operations[0] as Operation.CreateClaimableBalance;
    expect(op.type).toBe("createClaimableBalance");
    expect(op.amount).toBe("250.0000000");
    expect(op.claimants.map((c) => c.destination)).toEqual([freelancer.publicKey(), client.publicKey()]);
  });
  it("freelancer predicate = before(deadline); client predicate = NOT before(deadline)", () => {
    const op = tx.operations[0] as Operation.CreateClaimableBalance;
    const p0 = op.claimants[0]!.predicate;
    const p1 = op.claimants[1]!.predicate;
    expect(p0.type).toBe("claimPredicateBeforeAbsoluteTime");
    expect((p0 as { absBefore: bigint }).absBefore).toBe(2_000_000_000n);
    expect(p1.type).toBe("claimPredicateNot");
    const inner = (p1 as { notPredicate: { type: string; absBefore: bigint } }).notPredicate;
    expect(inner.type).toBe("claimPredicateBeforeAbsoluteTime");
    expect(inner.absBefore).toBe(2_000_000_000n);
  });
  it("commits to the terms through MEMO_HASH", () => {
    expect(tx.memo.type).toBe("hash");
    expect(Buffer.from(tx.memo.value as Buffer).equals(termsHash(terms))).toBe(true);
    expect(termsHash({ ...terms, amount: "251" }).equals(termsHash(terms))).toBe(false);
  });
  it("rejects malformed terms and wrong source", () => {
    expect(() => buildCreateEscrowTx(acct(freelancer), terms, opts)).toThrow(/client/);
    expect(() => buildCreateEscrowTx(acct(client), { ...terms, freelancer: terms.client }, opts)).toThrow(/differ/);
    expect(() => buildCreateEscrowTx(acct(client), { ...terms, amount: "0" }, opts)).toThrow();
    expect(() => buildCreateEscrowTx(acct(client), { ...terms, deadline: -1 }, opts)).toThrow();
    expect(() => buildCreateEscrowTx(acct(client), { ...terms, title: "" }, opts)).toThrow();
  });
  it("is signable and has a stable 64-hex hash", () => {
    tx.sign(client);
    expect(Buffer.from(tx.hash()).toString("hex")).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("claim tx", () => {
  it("validates the balance id", () => {
    expect(() => buildClaimTx(acct(freelancer), "abc", opts)).toThrow();
    const tx = buildClaimTx(acct(freelancer), "00000000" + "ab".repeat(32), opts);
    expect(tx.operations[0]!.type).toBe("claimClaimableBalance");
  });
});

describe("predicate evaluation + status", () => {
  const D = 2_000_000_000;
  const cb: HorizonClaimableBalance = {
    id: "00000000" + "cd".repeat(32), asset: "native", amount: "250.0000000",
    claimants: [
      { destination: terms.freelancer, predicate: { abs_before_epoch: String(D) } },
      { destination: terms.client, predicate: { not: { abs_before_epoch: String(D) } } },
    ],
  };
  it("freelancer window before the deadline", () => {
    const s = escrowStatus(cb, D - 1);
    expect(s.phase).toBe("freelancer-window");
    expect(s.claimableBy).toEqual([terms.freelancer]);
  });
  it("refund window at and after the deadline (boundary is exclusive for the freelancer)", () => {
    for (const t of [D, D + 1]) {
      const s = escrowStatus(cb, t);
      expect(s.phase).toBe("refund-window");
      expect(s.claimableBy).toEqual([terms.client]);
    }
  });
  it("supports and/or/relative/ISO predicates", () => {
    expect(evaluatePredicate({ and: [{ abs_before_epoch: "10" }, { not: { abs_before_epoch: "5" } }] }, 7)).toBe(true);
    expect(evaluatePredicate({ or: [{ abs_before_epoch: "5" }, { abs_before_epoch: "6" }] }, 7)).toBe(false);
    expect(evaluatePredicate({ rel_before: "60" }, 150, 100)).toBe(true);
    expect(evaluatePredicate({ rel_before: "60" }, 160, 100)).toBe(false);
    expect(evaluatePredicate({ abs_before: "1970-01-01T00:00:10Z" }, 9)).toBe(true);
    expect(evaluatePredicate({}, 9)).toBe(true);
  });
});

describe("vault setup + split payout txs", () => {
  const vp = { client: client.publicKey(), freelancer: freelancer.publicKey(), arbiter: arbiter.publicKey(), vault: vault.publicKey(), amount: "1000", title: "M3" };
  it("orders operations so sponsorship wraps the account + signer setup and master key is revoked", () => {
    const tx = buildVaultSetupTx(acct(client), vp, opts);
    expect(tx.operations.map((o) => o.type)).toEqual([
      "beginSponsoringFutureReserves", "createAccount", "setOptions", "setOptions", "setOptions", "setOptions",
      "endSponsoringFutureReserves", "payment",
    ]);
    const last = tx.operations[5] as Operation.SetOptions;
    expect(last.masterWeight).toBe(0);
    expect([last.lowThreshold, last.medThreshold, last.highThreshold]).toEqual([2, 2, 2]);
    expect((tx.operations[1] as Operation.CreateAccount).startingBalance).toBe("0.0000000");
    expect(Buffer.from(tx.memo.value as Buffer).equals(vaultTermsHash(vp))).toBe(true);
  });
  it("requires three distinct signers and the client as source", () => {
    expect(() => buildVaultSetupTx(acct(client), { ...vp, arbiter: vp.freelancer }, opts)).toThrow(/distinct/);
    expect(() => buildVaultSetupTx(acct(arbiter), vp, opts)).toThrow(/client/);
  });
  it("split payout is N payments sourced from the vault with the deliverable hash as memo", () => {
    const payees = [Keypair.random().publicKey(), Keypair.random().publicKey(), Keypair.random().publicKey()];
    const payouts = computeSplits("1000", [{ account: payees[0]!, bps: 8500 }, { account: payees[1]!, bps: 1000 }, { account: payees[2]!, bps: 500 }]);
    const h = sha256("deliverable");
    const tx = buildSplitPayoutTx(acct(client), vault.publicKey(), payouts, h, opts);
    expect(tx.operations).toHaveLength(3);
    for (const [i, o] of tx.operations.entries()) {
      const p = o as Operation.Payment;
      expect(p.type).toBe("payment");
      expect(p.source).toBe(vault.publicKey());
      expect(p.destination).toBe(payouts[i]!.account);
      expect(p.amount).toBe(payouts[i]!.amount);
    }
    expect(Buffer.from(tx.memo.value as Buffer).equals(h)).toBe(true);
    expect(() => buildSplitPayoutTx(acct(client), vault.publicKey(), payouts, Buffer.alloc(31), opts)).toThrow();
    expect(() => buildSplitPayoutTx(acct(client), vault.publicKey(), [], h, opts)).toThrow();
    void hashTerms;
  });
});
