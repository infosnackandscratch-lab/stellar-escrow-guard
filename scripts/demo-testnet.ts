/* Real end-to-end Stellar TESTNET demo. No mocks: every hash printed here exists on horizon-testnet.stellar.org. */
import { readFileSync, writeFileSync } from "node:fs";
import { Account, Keypair, Transaction } from "@stellar/stellar-sdk";
import {
  TESTNET, buildClaimTx, buildCreateEscrowTx, buildSplitPayoutTx, buildVaultSetupTx, computeSplits,
  findCreatedBalanceId, fundWithFriendbot, getAccount, getClaimableBalance, getTransaction, makeServer,
  nativeBalance, sha256, sha256Hex, submit, SubmitError, txUrl, accountUrl, escrowStatus, fromStroops, toStroops,
  type EscrowTerms,
} from "../src/index.js";

const net = TESTNET;
const server = makeServer(net);
const opts = { networkPassphrase: net.passphrase };

interface Step {
  id: string;
  title: string;
  hash: string;
  ledger?: number;
  expected: "success" | "rejected-on-chain";
  successful: boolean;
  note: string;
  explorerUrl: string;
}
const steps: Step[] = [];
const log = (m: string) => console.log(m);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function sign(tx: Transaction, ...kps: Keypair[]): Transaction {
  tx.sign(...kps);
  return tx;
}
function record(s: Omit<Step, "explorerUrl">): void {
  steps.push({ ...s, explorerUrl: txUrl(net, s.hash) });
  log(`  [${s.expected === "success" ? "OK " : "REJ"}] ${s.title}\n        ${txUrl(net, s.hash)}`);
}
async function mustSucceed(id: string, title: string, note: string, tx: Transaction): Promise<string> {
  const r = await submit(server, tx);
  record({ id, title, hash: r.hash, ledger: r.ledger, expected: "success", successful: r.successful, note });
  return r.hash;
}
/** Submits a tx that the protocol MUST refuse; returns once the failed tx is visible on Horizon. */
const refusedAtSubmit: { id: string; title: string; codes: string; note: string }[] = [];
async function mustBeRefused(id: string, title: string, expectCode: string, tx: Transaction, requireOnChain = true): Promise<void> {
  try {
    await submit(server, tx);
  } catch (e) {
    if (!(e instanceof SubmitError) || !e.hash) throw e;
    const codes = [e.txCode, ...(e.opCodes ?? [])].join(",");
    if (!codes.includes(expectCode)) throw new Error(`Expected ${expectCode}, got ${codes}`);
    if (!requireOnChain) {
      // Rejected during validation: never enters a ledger, so there is no on-chain hash to link.
      refusedAtSubmit.push({ id, title, codes, note: "Rejected by Horizon/core at submission; never included in a ledger" });
      log(`  [REJ] ${title}\n        refused at submission: ${codes}`);
      return;
    }
    let rec = null;
    for (let i = 0; i < 10 && !rec; i++) { rec = await getTransaction(net, e.hash); if (!rec) await sleep(1500); }
    if (!rec) throw new Error("Refused tx never appeared on Horizon: " + e.hash);
    if (rec.successful) throw new Error("Refused tx is marked successful?!");
    record({ id, title, hash: e.hash, ledger: rec.ledger, expected: "rejected-on-chain", successful: false, note: `Protocol refused it: ${codes}` });
    return;
  }
  throw new Error(`${title}: expected the network to refuse this transaction, but it succeeded`);
}
async function load(kp: Keypair) {
  const a = await server.loadAccount(kp.publicKey());
  return new Account(a.accountId(), a.sequenceNumber());
}
async function waitUntilLedgerAfter(unix: number): Promise<void> {
  for (;;) {
    const j = (await (await fetch(`${net.horizonUrl}/ledgers?order=desc&limit=1`)).json()) as { _embedded: { records: { closed_at: string }[] } };
    const closed = Date.parse(j._embedded.records[0]!.closed_at) / 1000;
    if (closed > unix) return;
    await sleep(2000);
  }
}

async function main(): Promise<void> {
  const client = Keypair.random(), freelancer = Keypair.random(), arbiter = Keypair.random();
  const contributor = Keypair.random(), treasury = Keypair.random(), vault = Keypair.random();
  const names: [string, Keypair][] = [["client", client], ["freelancer", freelancer], ["arbiter", arbiter], ["contributor", contributor], ["treasury", treasury]];

  log("== 0. Fund 5 fresh keypairs via Friendbot (secrets live only in memory) ==");
  for (const [n, kp] of names) {
    const h = await fundWithFriendbot(net, kp.publicKey());
    log(`  funded ${n} ${kp.publicKey()}`);
    if (h) record({ id: `fund-${n}`, title: `Friendbot funds ${n}`, hash: h, expected: "success", successful: true, note: "10,000 testnet XLM" });
  }

  const startBal = Object.fromEntries(await Promise.all(names.map(async ([n, kp]) => [n, nativeBalance((await getAccount(net, kp.publicKey()))!)])));

  // ---------- A. Happy path: Claimable Balance escrow, freelancer claims before deadline ----------
  log("\n== A. Time-locked claimable-balance escrow: release to freelancer ==");
  const nowS = Math.floor(Date.now() / 1000);
  const termsA: EscrowTerms = { client: client.publicKey(), freelancer: freelancer.publicKey(), amount: "250", deadline: nowS + 3600, title: "Milestone 1: landing page" };
  const createA = await mustSucceed("A1", "Client locks 250 XLM in escrow (freelancer window 1h, then client refund)", "CreateClaimableBalance, MEMO_HASH = SHA-256 of the escrow terms", sign(buildCreateEscrowTx(await load(client), termsA, opts), client));
  const balA = await findCreatedBalanceId(net, createA);
  const cbA = await getClaimableBalance(net, balA);
  if (!cbA) throw new Error("balance A missing");
  const stA = escrowStatus(cbA, Math.floor(Date.now() / 1000));
  log(`  balance ${balA} claimable now by: ${stA.claimableBy.join(",")} (phase ${stA.phase})`);
  if (stA.phase !== "freelancer-window") throw new Error("unexpected phase");
  const claimA = await mustSucceed("A2", "Freelancer claims the 250 XLM before the deadline", "ClaimClaimableBalance by the freelancer inside the window", sign(buildClaimTx(await load(freelancer), balA, opts), freelancer));
  if ((await getClaimableBalance(net, balA)) !== null) throw new Error("balance A should be consumed");

  // ---------- B. Refund path ----------
  log("\n== B. Time-locked escrow: freelancer misses the deadline, client refunds ==");
  const deadlineB = Math.floor(Date.now() / 1000) + 45;
  const termsB: EscrowTerms = { client: client.publicKey(), freelancer: freelancer.publicKey(), amount: "100", deadline: deadlineB, title: "Milestone 2: never delivered" };
  const createB = await mustSucceed("B1", "Client locks 100 XLM (freelancer window 45s)", "CreateClaimableBalance with absolute-time predicates", sign(buildCreateEscrowTx(await load(client), termsB, opts), client));
  const balB = await findCreatedBalanceId(net, createB);
  await mustBeRefused("B2", "Client tries to refund EARLY: refused by the protocol", "op_cannot_claim", sign(buildClaimTx(await load(client), balB, opts), client));
  log("  waiting for the ledger clock to pass the deadline...");
  await waitUntilLedgerAfter(deadlineB);
  await mustBeRefused("B3", "Freelancer tries to claim LATE: refused by the protocol", "op_cannot_claim", sign(buildClaimTx(await load(freelancer), balB, opts), freelancer));
  const refundB = await mustSucceed("B4", "Client refunds the 100 XLM after the deadline", "ClaimClaimableBalance by the client once predicateNot(before deadline) is true", sign(buildClaimTx(await load(client), balB, opts), client));

  // ---------- C. Vault: 2-of-3 multisig + sponsored reserves + atomic split payout ----------
  log("\n== C. 2-of-3 multisig vault (sponsored reserves) + atomic 85/10/5 split ==");
  const vaultAmount = "1234.5678901";
  const vp = { client: client.publicKey(), freelancer: freelancer.publicKey(), arbiter: arbiter.publicKey(), vault: vault.publicKey(), amount: vaultAmount, title: "Milestone 3: full delivery" };
  const setup = await mustSucceed("C1", `Atomic vault setup: sponsored account, 2-of-3 signers, master key revoked, funded with ${vaultAmount} XLM`, "BeginSponsoring + CreateAccount(0) + 3x SetOptions(signer) + SetOptions(master 0, thresholds 2) + EndSponsoring + Payment", sign(buildVaultSetupTx(await load(client), vp, opts), client, vault));
  const va = (await getAccount(net, vault.publicKey()))!;
  log(`  vault balance ${nativeBalance(va)} | thresholds ${JSON.stringify(va.thresholds)} | signers ${va.signers.map((s) => s.weight).join(",")} | sponsor ${va.sponsor ?? "-"}`);
  if (va.thresholds.med_threshold !== 2 || va.signers.find((s) => s.key === vault.publicKey())?.weight !== 0) throw new Error("vault not locked down");

  const deliverable = readFileSync(new URL("../docs/sample-deliverable.txt", import.meta.url));
  const dHash = sha256(deliverable);
  const payouts = computeSplits(vaultAmount, [
    { account: freelancer.publicKey(), bps: 8500, label: "creator (freelancer)" },
    { account: contributor.publicKey(), bps: 1000, label: "contributor" },
    { account: treasury.publicKey(), bps: 500, label: "treasury" },
  ]);
  const total = payouts.reduce((a, p) => a + p.stroops, 0n);
  if (total !== toStroops(vaultAmount)) throw new Error("split does not sum");
  log("  split: " + payouts.map((p) => `${p.label}=${p.amount}`).join(" | "));

  await mustBeRefused("C2", "Release signed by ONE signer (client only): refused by the protocol", "op_bad_auth", sign(buildSplitPayoutTx(await load(client), vault.publicKey(), payouts, dHash, opts), client), false);
  const payout = await mustSucceed("C3", "Atomic split payout 85/10/5 approved by client + arbiter (2-of-3), memo = SHA-256 of deliverable", "3 payments from the vault in ONE transaction; vault ends at exactly 0", sign(buildSplitPayoutTx(await load(client), vault.publicKey(), payouts, dHash, opts), client, arbiter));

  const vaultAfter = nativeBalance((await getAccount(net, vault.publicKey()))!);
  const endBal = Object.fromEntries(await Promise.all(names.map(async ([n, kp]) => [n, nativeBalance((await getAccount(net, kp.publicKey()))!)])));
  log(`  vault balance after payout: ${vaultAfter}`);
  if (vaultAfter !== "0.0000000") throw new Error("vault not drained: " + vaultAfter);

  // ---------- D. Leave one escrow OPEN so anyone can inspect a live claimable balance ----------
  log("\n== D. Open escrow left live for inspection ==");
  const deadlineD = Math.floor(Date.now() / 1000) + 30 * 86400;
  const termsD: EscrowTerms = { client: client.publicKey(), freelancer: freelancer.publicKey(), amount: "75", deadline: deadlineD, title: "Milestone 4: open escrow (30-day window)" };
  const createD = await mustSucceed("D1", "Client locks 75 XLM in an escrow that stays OPEN (30-day freelancer window)", "Inspect this balance live: the freelancer can claim it now, the client only after the deadline", sign(buildCreateEscrowTx(await load(client), termsD, opts), client));
  const balD = await findCreatedBalanceId(net, createD);
  const cbD = await getClaimableBalance(net, balD);
  if (!cbD || escrowStatus(cbD, Math.floor(Date.now() / 1000)).phase !== "freelancer-window") throw new Error("open escrow not in freelancer window");

  // ---------- Verification: every hash must resolve on Horizon ----------
  log("\n== Verifying every hash on horizon-testnet.stellar.org ==");
  for (const s of steps) {
    const res = await fetch(`${net.horizonUrl}/transactions/${s.hash}`);
    if (res.status !== 200) throw new Error(`HTTP ${res.status} for ${s.hash}`);
    const j = (await res.json()) as { successful: boolean; ledger: number };
    if (j.successful !== (s.expected === "success")) throw new Error(`Unexpected result for ${s.hash}`);
    s.ledger = j.ledger;
    s.successful = j.successful;
  }
  log(`  ${steps.length}/${steps.length} hashes HTTP 200`);

  const receipts = {
    network: "stellar-testnet",
    horizon: net.horizonUrl,
    generatedAt: new Date().toISOString(),
    note: "Public keys and transaction hashes only. Secret keys are generated in memory and never written anywhere.",
    accounts: {
      client: client.publicKey(), freelancer: freelancer.publicKey(), arbiter: arbiter.publicKey(),
      contributor: contributor.publicKey(), treasury: treasury.publicKey(), vault: vault.publicKey(),
    },
    accountLinks: Object.fromEntries(Object.entries({ client, freelancer, arbiter, contributor, treasury, vault }).map(([k, v]) => [k, accountUrl(net, v.publicKey())])),
    escrows: {
      release: { balanceId: balA, createTx: createA, claimTx: claimA, amount: "250.0000000" },
      open: { balanceId: balD, createTx: createD, deadlineUnix: deadlineD, amount: "75.0000000" },
      refund: { balanceId: balB, createTx: createB, refundTx: refundB, deadlineUnix: deadlineB, amount: "100.0000000" },
    },
    vault: { setupTx: setup, payoutTx: payout, amount: vaultAmount, balanceAfter: vaultAfter, payouts: payouts.map((p) => ({ account: p.account, label: p.label, bps: p.bps, amount: p.amount })) },
    deliverable: { file: "docs/sample-deliverable.txt", sha256: sha256Hex(deliverable), memoOfTx: payout },
    balancesBeforeAfter: Object.fromEntries(names.map(([n]) => [n, { before: startBal[n], after: endBal[n] }])),
    steps,
    refusedAtSubmit,
  };
  writeFileSync(new URL("../docs/receipts.json", import.meta.url), JSON.stringify(receipts, null, 2) + "\n");
  log("\nWrote docs/receipts.json");
  log(`Split exact sum check: ${fromStroops(total)} == ${vaultAmount}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
