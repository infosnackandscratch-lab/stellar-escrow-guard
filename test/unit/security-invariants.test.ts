import { describe, expect, it } from "vitest";
import { Account, Keypair, type Operation } from "@stellar/stellar-sdk";
import {
  TESTNET,
  buildClaimTx,
  buildCreateEscrowTx,
  buildSplitPayoutTx,
  buildVaultSetupTx,
  canonicalJson,
  computeSplits,
  escrowStatus,
  fromStroops,
  isHex32,
  memoBase64ToHex,
  sha256,
  sha256Hex,
  termsHash,
  toStroops,
  vaultTermsHash,
  type EscrowTerms,
  type HorizonClaimableBalance,
} from "../../src/index.js";

const opts = { networkPassphrase: TESTNET.passphrase };
const pk = () => Keypair.random().publicKey();
const acct = (k: Keypair) => new Account(k.publicKey(), "42");

describe("security: vault misconfiguration & bricking guards", () => {
  const client = Keypair.random();
  const freelancer = Keypair.random();
  const arbiter = Keypair.random();
  const vault = Keypair.random();
  const base = {
    client: client.publicKey(),
    freelancer: freelancer.publicKey(),
    arbiter: arbiter.publicKey(),
    vault: vault.publicKey(),
    amount: "500",
    title: "Security Audit Milestone",
  };

  it("refuses vault === client/freelancer/arbiter (prevents revoking participant master key)", () => {
    expect(() => buildVaultSetupTx(acct(client), { ...base, vault: base.client }, opts)).toThrow(/distinct/i);
    expect(() => buildVaultSetupTx(acct(client), { ...base, vault: base.freelancer }, opts)).toThrow(/distinct/i);
    expect(() => buildVaultSetupTx(acct(client), { ...base, vault: base.arbiter }, opts)).toThrow(/distinct/i);
  });

  it("verifies every signer has weight 1 and master key is permanently revoked (weight 0, thresholds 2/2/2)", () => {
    const tx = buildVaultSetupTx(acct(client), base, opts);
    const signerOps = tx.operations.slice(2, 5) as Operation.SetOptions[];
    expect(signerOps.map((o) => o.source)).toEqual([base.vault, base.vault, base.vault]);
    expect(signerOps.map((o) => o.signer && "ed25519PublicKey" in o.signer ? o.signer.ed25519PublicKey : null)).toEqual([
      base.client,
      base.freelancer,
      base.arbiter,
    ]);
    for (const op of signerOps) {
      expect(op.signer && "weight" in op.signer ? op.signer.weight : null).toBe(1);
    }
    const thresholdOp = tx.operations[5] as Operation.SetOptions;
    expect(thresholdOp.source).toBe(base.vault);
    expect(thresholdOp.masterWeight).toBe(0);
    expect(thresholdOp.lowThreshold).toBe(2);
    expect(thresholdOp.medThreshold).toBe(2);
    expect(thresholdOp.highThreshold).toBe(2);
  });

  it("wraps vault creation and signer setup inside begin/endSponsoringFutureReserves", () => {
    const tx = buildVaultSetupTx(acct(client), base, opts);
    const begin = tx.operations[0] as Operation.BeginSponsoringFutureReserves;
    const end = tx.operations[6] as Operation.EndSponsoringFutureReserves;
    expect(begin.type).toBe("beginSponsoringFutureReserves");
    expect(begin.sponsoredId).toBe(base.vault);
    expect(end.type).toBe("endSponsoringFutureReserves");
    expect(end.source).toBe(base.vault);
  });

  it("rejects invalid vault key, >99 payouts, bad destination, or zero payout in buildSplitPayoutTx", () => {
    const h = sha256("deliverable-v1");
    const validPayout = [{ account: pk(), bps: 10_000, stroops: 10_000_000n, amount: "1.0000000" }];
    expect(() => buildSplitPayoutTx(acct(client), "INVALID_VAULT", validPayout, h, opts)).toThrow(/Invalid vault/);
    expect(() => buildSplitPayoutTx(acct(client), base.vault, [{ ...validPayout[0]!, account: "BAD_DEST" }], h, opts)).toThrow(/Invalid payout destination/);
    expect(() => buildSplitPayoutTx(acct(client), base.vault, [{ ...validPayout[0]!, amount: "0" }], h, opts)).toThrow();

    const ninetyNine = Array.from({ length: 99 }, () => ({ account: pk(), bps: 100, stroops: 10_000_000n, amount: "1.0000000" }));
    expect(buildSplitPayoutTx(acct(client), base.vault, ninetyNine, h, opts).operations).toHaveLength(99);

    const hundred = [...ninetyNine, { account: pk(), bps: 100, stroops: 10_000_000n, amount: "1.0000000" }];
    expect(() => buildSplitPayoutTx(acct(client), base.vault, hundred, h, opts)).toThrow(/100 operations/);
  });
});

describe("security: escrow mutual-exclusion & boundary invariants", () => {
  it("guarantees exactly 1 claimant at every timestamp (never 0 locked, never 2 race) across 1,000 cases", () => {
    const client = pk();
    const freelancer = pk();
    for (let i = 0; i < 1000; i++) {
      const deadline = 1_700_000_000 + i * 3600;
      const cb: HorizonClaimableBalance = {
        id: "00000000" + "aa".repeat(32),
        asset: "native",
        amount: "100.0000000",
        claimants: [
          { destination: freelancer, predicate: { abs_before_epoch: String(deadline) } },
          { destination: client, predicate: { not: { abs_before_epoch: String(deadline) } } },
        ],
      };
      for (const delta of [-86400, -1, 0, 1, 86400]) {
        const now = deadline + delta;
        const st = escrowStatus(cb, now);
        expect(st.claimableBy).toHaveLength(1);
        if (now < deadline) {
          expect(st.phase).toBe("freelancer-window");
          expect(st.claimableBy[0]).toBe(freelancer);
        } else {
          expect(st.phase).toBe("refund-window");
          expect(st.claimableBy[0]).toBe(client);
        }
      }
    }
  });

  it("enforces strict validation on escrow title length, fractional deadline, and balanceId format", () => {
    const client = Keypair.random();
    const freelancer = Keypair.random();
    const base: EscrowTerms = {
      client: client.publicKey(),
      freelancer: freelancer.publicKey(),
      amount: "10",
      deadline: 2_000_000_000,
      title: "a".repeat(200),
    };
    expect(buildCreateEscrowTx(acct(client), base, opts).operations).toHaveLength(1);
    expect(() => buildCreateEscrowTx(acct(client), { ...base, title: "a".repeat(201) }, opts)).toThrow(/Title/);
    expect(() => buildCreateEscrowTx(acct(client), { ...base, deadline: 1_900_000_000.5 }, opts)).toThrow(/unix seconds/);
    expect(() => buildClaimTx(acct(freelancer), "00000000" + "zz".repeat(32), opts)).toThrow(/72 hex/);
    expect(() => buildClaimTx(acct(freelancer), "00000000" + "ab".repeat(31), opts)).toThrow(/72 hex/);
  });

  it("supports issued assets (e.g. USDC) cleanly in escrow, vault setup, and split payout", () => {
    const client = Keypair.random();
    const freelancer = Keypair.random();
    const arbiter = Keypair.random();
    const vault = Keypair.random();
    const issuer = Keypair.random().publicKey();
    const usdc = { code: "USDC", issuer };

    const escrowTx = buildCreateEscrowTx(
      acct(client),
      { client: client.publicKey(), freelancer: freelancer.publicKey(), amount: "250.5", asset: usdc, deadline: 2_000_000_000, title: "USDC Milestone" },
      opts,
    );
    const cbOp = escrowTx.operations[0] as Operation.CreateClaimableBalance;
    expect(cbOp.asset.code).toBe("USDC");
    expect(cbOp.asset.issuer).toBe(issuer);

    const vaultTx = buildVaultSetupTx(
      acct(client),
      { client: client.publicKey(), freelancer: freelancer.publicKey(), arbiter: arbiter.publicKey(), vault: vault.publicKey(), amount: "1000", asset: usdc, title: "USDC Vault" },
      opts,
    );
    const fundOp = vaultTx.operations[7] as Operation.Payment;
    expect(fundOp.asset.code).toBe("USDC");
    expect(fundOp.asset.issuer).toBe(issuer);

    const payouts = computeSplits("1000", [
      { account: freelancer.publicKey(), bps: 8500 },
      { account: arbiter.publicKey(), bps: 1500 },
    ]);
    const splitTx = buildSplitPayoutTx(acct(client), vault.publicKey(), payouts, sha256("usdc-deliverable"), { ...opts, asset: usdc });
    for (const op of splitTx.operations as Operation.Payment[]) {
      expect(op.asset.code).toBe("USDC");
      expect(op.asset.issuer).toBe(issuer);
    }
  });
});

describe("security: integer-stroop overflow, zero-dust & monotonicity invariants", () => {
  it("handles int64 max boundary and rejects overflow or negative stroops", () => {
    expect(toStroops("922337203685.4775807")).toBe(9_223_372_036_854_775_807n);
    expect(fromStroops(9_223_372_036_854_775_807n)).toBe("922337203685.4775807");
    expect(() => toStroops("922337203685.4775808")).toThrow(/int64/);
    expect(() => fromStroops(-1n)).toThrow(/Negative/);
  });

  it("preserves exact sum and monotonicity (higher bps >= lower bps) across 500 random splits", () => {
    for (let i = 0; i < 500; i++) {
      const total = BigInt(10_000 + i * 7919);
      const b1 = 1000 + (i % 4000);
      const b2 = 500 + (i % 2000);
      const b3 = 10_000 - b1 - b2;
      const shares = [
        { account: pk(), bps: b1 },
        { account: pk(), bps: b2 },
        { account: pk(), bps: b3 },
      ];
      const payouts = computeSplits(fromStroops(total), shares);
      expect(payouts.reduce((s, p) => s + p.stroops, 0n)).toBe(total);
      for (let a = 0; a < payouts.length; a++) {
        for (let b = 0; b < payouts.length; b++) {
          if (payouts[a]!.bps > payouts[b]!.bps) {
            expect(payouts[a]!.stroops >= payouts[b]!.stroops).toBe(true);
          }
        }
      }
    }
  });
});

describe("security: deliverable tamper & canonical commitment hashes", () => {
  it("detects a single-bit tamper in a deliverable and round-trips Horizon base64 memo", () => {
    const orig = Buffer.from("Milestone 3 final deliverable payload", "utf8");
    const tampered = Buffer.from(orig);
    tampered[0] = tampered[0]! ^ 0x01;
    const hOrig = sha256(orig);
    const hTampered = sha256(tampered);
    expect(hOrig.equals(hTampered)).toBe(false);
    const b64 = hOrig.toString("base64");
    expect(memoBase64ToHex(b64)).toBe(sha256Hex(orig));
    expect(isHex32(memoBase64ToHex(b64))).toBe(true);
  });

  it("produces identical canonicalJson regardless of key insertion order and mutates hash on any field change", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
    const base = {
      client: pk(),
      freelancer: pk(),
      arbiter: pk(),
      vault: pk(),
      amount: "100",
      title: "M1",
    };
    const h0 = vaultTermsHash(base);
    expect(vaultTermsHash({ ...base, amount: "100.0000001" }).equals(h0)).toBe(false);
    expect(vaultTermsHash({ ...base, title: "M2" }).equals(h0)).toBe(false);
    expect(vaultTermsHash({ ...base, arbiter: pk() }).equals(h0)).toBe(false);
    expect(termsHash({ client: base.client, freelancer: base.freelancer, amount: "100", deadline: 1000, title: "M1" }).equals(
      termsHash({ client: base.client, freelancer: base.freelancer, amount: "100", deadline: 1001, title: "M1" }),
    )).toBe(false);
  });
});
