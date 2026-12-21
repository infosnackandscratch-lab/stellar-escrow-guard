# stellar-escrow-guard

**Trustless milestone escrow, refund windows and atomic split payouts on Stellar. SDK + CLI + live web verifier. No smart-contract risk, no new dependencies: just Stellar's native protocol primitives.**

Built by **NullTrace Labs** for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit). MIT licensed.

- 🔎 **Live verifier (GitHub Pages):** https://infosnackandscratch-lab.github.io/stellar-escrow-guard/ (talks to Horizon straight from your browser, pre-loaded with the real transactions below)
- 💻 **Repo:** https://github.com/infosnackandscratch-lab/stellar-escrow-guard
- ✅ Every transaction in this README was executed on **Stellar Testnet** and can be opened on Stellar Expert. Nothing is mocked.

## Why this exists

Freelance and milestone payments force a bad choice: pay up front and risk the work never arriving, or deliver first and risk never being paid. Escrow services solve it by becoming a trusted middleman with custody.

Stellar can do it **without a middleman or a contract**, using primitives that are already in the protocol and already run on mainnet:

| Need | Stellar primitive used |
|---|---|
| Funds locked, claimable by the freelancer only until a deadline | **Claimable Balance** with `predicateBeforeAbsoluteTime` |
| Automatic refund right after the deadline, no one needs to cooperate | Second claimant with `predicateNot(predicateBeforeAbsoluteTime)` |
| Escrow account nobody controls alone | **Multisig vault**: master key weight 0, 3 signers, threshold 2-of-3 |
| Vault that can be emptied completely and costs the payer nothing extra | **Sponsored Reserves** (CAP-33): the vault is created with a 0 XLM base reserve of its own |
| Pay several parties all-or-nothing | **One atomic transaction** with N payment operations |
| Proof of *what* was delivered, forever | **MEMO_HASH = SHA-256(deliverable)** on the payout, checkable by anyone |

## Architecture

```mermaid
flowchart LR
  subgraph A["Mode A: Claimable-balance escrow"]
    C1[Client] -- CreateClaimableBalance<br/>memo = SHA-256 terms --> CB[(Claimable Balance)]
    CB -- freelancer: before deadline --> F1[Freelancer]
    CB -- client: after deadline, automatic refund --> C1
  end
  subgraph B["Mode B: 2-of-3 vault + atomic split"]
    C2[Client] -- 1 atomic tx: sponsor + create + signers + fund --> V{{Vault account<br/>master=0, threshold 2}}
    V -- any 2 of client / freelancer / arbiter sign --> S[1 atomic tx: N payments<br/>memo = SHA-256 deliverable]
    S --> P1[85% creator]
    S --> P2[10% contributor]
    S --> P3[5% treasury]
  end
  H[(Horizon)] --- W[Web verifier / CLI inspect / verify]
  CB -.-> H
  S -.-> H
```

**Mode A: claimable-balance escrow.** One `CreateClaimableBalance` with two claimants. The freelancer can claim strictly before the deadline; from the deadline on only the client can. The network evaluates the predicates against ledger close time, so the refund needs no keeper bot and no trust.

**Mode B: vault with atomic splits.** One transaction sponsors and creates a fresh account, installs three signers, revokes the account's own master key, and funds it. After that no single party can move the money: any two of client, freelancer and arbiter must co-sign. Release is a single transaction paying all parties at once, stamped with the SHA-256 of the delivered work.

## Quickstart

```bash
git clone https://github.com/infosnackandscratch-lab/stellar-escrow-guard
cd stellar-escrow-guard
npm install
npm run typecheck        # tsc --noEmit, strict mode
npm test                 # offline unit tests
npm run test:live        # real Stellar testnet integration test (~40s)
npm run demo:testnet     # full end-to-end demo, writes docs/receipts.json
npm run verify:receipts  # re-check every receipt hash against Horizon
```

Requires Node 20+. The only runtime dependency is `@stellar/stellar-sdk`.

### SDK

```ts
import { Keypair, Account } from "@stellar/stellar-sdk";
import { TESTNET, buildCreateEscrowTx, buildClaimTx, makeServer, submit, findCreatedBalanceId, fundWithFriendbot } from "stellar-escrow-guard";

const server = makeServer(TESTNET);
const client = Keypair.random(), freelancer = Keypair.random();
await fundWithFriendbot(TESTNET, client.publicKey());
await fundWithFriendbot(TESTNET, freelancer.publicKey());

const acc = await server.loadAccount(client.publicKey());
const tx = buildCreateEscrowTx(new Account(acc.accountId(), acc.sequenceNumber()), {
  client: client.publicKey(), freelancer: freelancer.publicKey(),
  amount: "250", deadline: Math.floor(Date.now() / 1000) + 3600, title: "Milestone 1",
}, { networkPassphrase: TESTNET.passphrase });
tx.sign(client);
const { hash } = await submit(server, tx);
const balanceId = await findCreatedBalanceId(TESTNET, hash);
```

Exports: `buildCreateEscrowTx`, `buildClaimTx`, `escrowStatus`, `evaluatePredicate`, `buildVaultSetupTx`, `buildSplitPayoutTx`, `computeSplits` (loss-free largest-remainder split on integer stroops), `termsHash`, `sha256`, `inspectTransaction`, `verifyDeliverable`, Horizon helpers. Builders return **unsigned** transactions, so you can sign with wallets, hardware keys or multisig flows.

### CLI

```bash
npx tsx src/cli.ts keygen
npx tsx src/cli.ts fund G...                               # Friendbot (testnet)
export STELLAR_SECRET=S...                                 # secrets only via env, never argv
npx tsx src/cli.ts escrow create G...FREELANCER 250 +60 "Milestone 1"   # deadline in 60 minutes
npx tsx src/cli.ts escrow status <balanceId>
npx tsx src/cli.ts escrow claim <balanceId>
npx tsx src/cli.ts split 1234.5678901 G...A:8500 G...B:1000 G...C:500
npx tsx src/cli.ts hash deliverable.zip
npx tsx src/cli.ts verify <payoutTxHash> deliverable.zip   # exit code 0 only if it matches the on-chain memo
npx tsx src/cli.ts inspect <txHash>
```

Add `--network mainnet` to use mainnet Horizon. After `npm run build` the `escrow-guard` binary does the same.

## Live verified Stellar Testnet transactions

<!-- RECEIPTS:START -->
_Generated by `npm run demo:testnet` on 2026-12-21T16:44:27.949Z. Every hash below was re-fetched from `horizon-testnet.stellar.org` and returned HTTP 200 (`npm run verify:receipts` repeats the check)._

| Step | What happened | Result | Ledger | Stellar Expert |
|---|---|---|---|---|
| A1 | Client locks 250 XLM in escrow (freelancer window 1h, then client refund) | ✅ executed | 6369546 | [`d803dc2f92…`](https://stellar.expert/explorer/testnet/tx/d803dc2f925c7b75dd7c411069ca10a26d3a4b4b7ac94d79801c3f6cf0a60316) |
| A2 | Freelancer claims the 250 XLM before the deadline | ✅ executed | 6369547 | [`b73b63496c…`](https://stellar.expert/explorer/testnet/tx/b73b63496c1705255dbefedca33dfe807b248a37c34db4c56f4f98ca1b490ac1) |
| B1 | Client locks 100 XLM (freelancer window 45s) | ✅ executed | 6369548 | [`06fb7ff64d…`](https://stellar.expert/explorer/testnet/tx/06fb7ff64df2de4302bb19c51cb603e21c0bd266b6e73555eff05dfcb6e7b1e1) |
| B2 | Client tries to refund EARLY: refused by the protocol | ⛔ refused on-chain | 6369549 | [`d62ce82bca…`](https://stellar.expert/explorer/testnet/tx/d62ce82bca3cbeec95d33b4d11e42e7f1460b8bf132790442f9766ee455b6f31) |
| B3 | Freelancer tries to claim LATE: refused by the protocol | ⛔ refused on-chain | 6369558 | [`19bd87e914…`](https://stellar.expert/explorer/testnet/tx/19bd87e914360bf8bf5bfd2eba40a783c72f0ff21e2044f9e59910405afde801) |
| B4 | Client refunds the 100 XLM after the deadline | ✅ executed | 6369559 | [`4fedb9b331…`](https://stellar.expert/explorer/testnet/tx/4fedb9b3315c2a22c086af146371015552aaf3a4b0db275ec856856f54eb0541) |
| C1 | Atomic vault setup: sponsored account, 2-of-3 signers, master key revoked, funded with 1234.5678901 XLM | ✅ executed | 6369560 | [`ae6223add1…`](https://stellar.expert/explorer/testnet/tx/ae6223add173976791469f4e4eee9de50c3da170a610c48e45fc65a93e2ba77b) |
| C3 | Atomic split payout 85/10/5 approved by client + arbiter (2-of-3), memo = SHA-256 of deliverable | ✅ executed | 6369561 | [`4300ae0761…`](https://stellar.expert/explorer/testnet/tx/4300ae076101abc272d9443575a2c8852b2e0d300ed55b96f8e7284f2b2bc0c4) |
| D1 | Client locks 75 XLM in an escrow that stays OPEN (30-day freelancer window) | ✅ executed | 6369562 | [`4f4e6c8871…`](https://stellar.expert/explorer/testnet/tx/4f4e6c887152adc68da6f0126654c1d0c555e842488fb1481c4267446d50b5fe) |

Friendbot funding transactions: [client](https://stellar.expert/explorer/testnet/tx/7d523fcbe5872cf90d516691bcd2955bbdd7f08b63e7527b3973083f39ac3909) · [freelancer](https://stellar.expert/explorer/testnet/tx/ec5056337f3009b05bea52ed6638906144f8a3b2e4d5f940e7494d25b1d204e4) · [arbiter](https://stellar.expert/explorer/testnet/tx/5a4fd20c107b75ac3f723047a89a1e7a44c3b34057922299fead6e7c3fe76fbb) · [contributor](https://stellar.expert/explorer/testnet/tx/d464c8320756abc0640efcc0e098563a2a3918a77807c3eda376973468cc3856) · [treasury](https://stellar.expert/explorer/testnet/tx/502deb8feefb6f4030f23ff8e93d39058e713da0bc6144ce98e7e52d0c1b1ced)

**Rows marked ⛔** are real transactions the protocol *refused to apply* (they are in a ledger, marked failed): a refund before the deadline, a claim after the deadline. That is the escrow being enforced by the network itself, not by our code.

Also refused at submission (never reached a ledger, so no hash): C2 (`tx_failed,op_bad_auth,op_success,op_success`).

**Split math** for the `1234.5678901 XLM` vault, exact to the stroop and summing to the total:

| Payee | Share | Amount (XLM) |
|---|---|---|
| creator (freelancer) [`GCGVCC…`](https://stellar.expert/explorer/testnet/account/GCGVCCGBMHERAKDAT5DORRNUCPY5ZRRLEOR2C2BPIYQFY4IBATTCLQOU) | 85% | 1049.3827066 |
| contributor [`GDRSJQ…`](https://stellar.expert/explorer/testnet/account/GDRSJQFHCOAQ72JFKROWA7UQIDIZ76MSEXO22SRGUE6DT7L3XOEZ7YF4) | 10% | 123.4567890 |
| treasury [`GCK2VB…`](https://stellar.expert/explorer/testnet/account/GCK2VB633AXEVCRK5O6WGWPIIV4TFYMVQDYW7RM7LIQ2UMMGVGKW6F4E) | 5% | 61.7283945 |

Deliverable SHA-256 (MEMO_HASH of C3): `6f6d272322fd3b752f5ae5941a5b96ceeb1c8cbf60b00d56902c84aebf54da86`

Open escrow still live for you to inspect: balance `00000000943ce0b2fca00320b2f27867a02033dd3e021c8a8916fb617870373b3d73cb19` (paste it into the web verifier).
<!-- RECEIPTS:END -->

## Live web verifier

`docs/index.html` is a single static file with no build step and no third-party scripts. It:

1. loads `docs/receipts.json` and **re-verifies every hash live against Horizon** in your browser,
2. inspects any transaction, claimable balance (with human-readable predicates and a "claimable by whom, right now?" evaluation) or account (signers, thresholds, sponsor),
3. hashes a file locally and compares it with a payout's on-chain MEMO_HASH,
4. works on testnet and mainnet.

## Tests

| Check | Command | Scope |
|---|---|---|
| Type safety | `npm run typecheck` | TypeScript strict, `noUncheckedIndexedAccess` |
| Unit | `npm test` | amount math, 500-case randomized split invariants, predicate XDR shape and boundary times, operation ordering of vault setup, memo commitments |
| Live | `npm run test:live` | real Friendbot + Horizon: create, claim, vault, atomic split, memo verification, tamper detection |
| Demo | `npm run demo:testnet` | 4 scenarios (release, refund, vault + split, open escrow), enforcement checks, 14 real transactions |

## Security model and honest limits

- Mode A has exactly two outcomes: the freelancer claims before the deadline, or the client refunds after it. There is no arbiter in Mode A; disputes are what Mode B is for.
- Mode B security is exactly the 2-of-3 signer set chosen at setup. Choose the arbiter carefully; the master key is revoked, so there is no back door.
- Secret keys are never written to disk or printed by the demo; the CLI reads them only from `STELLAR_SECRET`.
- Testnet is reset periodically by the network operator, so old hashes can disappear. Re-run the demo to regenerate fresh receipts.
- This is hackathon-grade software: audit before moving real value on mainnet.

## Roadmap

Issued-asset escrows with trustline and clawback-aware flows, Soroban-backed arbiter voting, path-payment payouts in the payee's preferred asset, and a wallet-signing UI.

## License

MIT © NullTrace Labs
