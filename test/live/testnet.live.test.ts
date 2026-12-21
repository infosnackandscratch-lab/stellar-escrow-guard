import { describe, expect, it } from "vitest";
import { Account, Keypair } from "@stellar/stellar-sdk";
import {
  TESTNET, buildClaimTx, buildCreateEscrowTx, escrowStatus, findCreatedBalanceId, fundWithFriendbot, getClaimableBalance,
  inspectTransaction, makeServer, sha256, submit, termsHash, verifyDeliverable, buildSplitPayoutTx, computeSplits,
  buildVaultSetupTx, getAccount, nativeBalance, type EscrowTerms,
} from "../../src/index.js";

/** Hits the real Stellar testnet (Friendbot + Horizon). No mocks. */
const net = TESTNET;
const server = makeServer(net);
const opts = { networkPassphrase: net.passphrase };
const load = async (k: Keypair) => { const a = await server.loadAccount(k.publicKey()); return new Account(a.accountId(), a.sequenceNumber()); };

describe("live testnet", () => {
  it("escrow lifecycle + split payout with memo verification", async () => {
    const [client, freelancer, arbiter, payee2, vault] = Array.from({ length: 5 }, () => Keypair.random());
    for (const k of [client!, freelancer!, arbiter!, payee2!]) await fundWithFriendbot(net, k.publicKey());

    // 1. claimable-balance escrow
    const terms: EscrowTerms = { client: client!.publicKey(), freelancer: freelancer!.publicKey(), amount: "42", deadline: Math.floor(Date.now() / 1000) + 3600, title: "live test" };
    const create = buildCreateEscrowTx(await load(client!), terms, opts);
    create.sign(client!);
    const r1 = await submit(server, create);
    expect(r1.successful).toBe(true);
    const id = await findCreatedBalanceId(net, r1.hash);
    const cb = await getClaimableBalance(net, id);
    expect(cb?.amount).toBe("42.0000000");
    expect(escrowStatus(cb!, Math.floor(Date.now() / 1000)).claimableBy).toEqual([freelancer!.publicKey()]);
    const rep = await inspectTransaction(net, r1.hash);
    expect(rep?.memoHashHex).toBe(termsHash(terms).toString("hex"));

    const claim = buildClaimTx(await load(freelancer!), id, opts);
    claim.sign(freelancer!);
    expect((await submit(server, claim)).successful).toBe(true);
    expect(await getClaimableBalance(net, id)).toBeNull();

    // 2. vault + atomic split + deliverable verification
    const vp = { client: client!.publicKey(), freelancer: freelancer!.publicKey(), arbiter: arbiter!.publicKey(), vault: vault!.publicKey(), amount: "100", title: "live vault" };
    const setup = buildVaultSetupTx(await load(client!), vp, opts);
    setup.sign(client!, vault!);
    await submit(server, setup);
    const file = Buffer.from("live deliverable v1");
    const payouts = computeSplits("100", [{ account: freelancer!.publicKey(), bps: 7000 }, { account: payee2!.publicKey(), bps: 3000 }]);
    const before = nativeBalance((await getAccount(net, payee2!.publicKey()))!);
    const pay = buildSplitPayoutTx(await load(client!), vault!.publicKey(), payouts, sha256(file), opts);
    pay.sign(client!, arbiter!);
    const r3 = await submit(server, pay);
    expect(r3.successful).toBe(true);
    expect(nativeBalance((await getAccount(net, vault!.publicKey()))!)).toBe("0.0000000");
    expect(Number(nativeBalance((await getAccount(net, payee2!.publicKey()))!)) - Number(before)).toBeCloseTo(30, 6);
    expect((await verifyDeliverable(net, r3.hash, file)).matches).toBe(true);
    expect((await verifyDeliverable(net, r3.hash, Buffer.from("tampered"))).matches).toBe(false);
  });
});
