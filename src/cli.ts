#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Account, Keypair } from "@stellar/stellar-sdk";
import {
  MAINNET, TESTNET, accountUrl, buildClaimTx, buildCreateEscrowTx, computeSplits, escrowStatus, findCreatedBalanceId,
  fundWithFriendbot, getClaimableBalance, inspectTransaction, makeServer, sha256Hex, submit, txUrl, verifyDeliverable,
  type NetworkConfig,
} from "./index.js";

const HELP = `escrow-guard - milestone escrow & split payouts on Stellar (NullTrace Labs)

Usage: escrow-guard [--network testnet|mainnet] <command>

  keygen                                   Generate a new keypair
  fund <G...>                              Fund a testnet account via Friendbot
  hash <file>                              SHA-256 of a file (what goes into MEMO_HASH)
  split <amount> <G...:bps> ...            Preview an exact loss-free split (bps must sum to 10000)
  inspect <txHash>                         Show a transaction, its operations and memo hash
  verify <txHash> <file>                   Does the file's SHA-256 equal the tx's MEMO_HASH?
  escrow create <freelancer> <amount> <deadlineUnix|+minutes> <title...>
                                           Lock funds in a time-bounded claimable balance (signs with $STELLAR_SECRET = client)
  escrow status <balanceId>                Who can claim right now?
  escrow claim <balanceId>                 Claim (freelancer before deadline / client after). Signs with $STELLAR_SECRET

Secrets are only ever read from the STELLAR_SECRET environment variable.`;

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

function signer(): Keypair {
  const s = process.env["STELLAR_SECRET"];
  if (!s) die("Set STELLAR_SECRET to the signing account's secret key");
  return Keypair.fromSecret(s);
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  let net: NetworkConfig = TESTNET;
  const ni = args.indexOf("--network");
  if (ni >= 0) {
    const v = args.splice(ni, 2)[1];
    if (v === "mainnet") net = MAINNET;
    else if (v !== "testnet") die("--network must be testnet or mainnet");
  }
  const [cmd, ...rest] = args;
  const server = makeServer(net);
  const opts = { networkPassphrase: net.passphrase };
  const need = (i: number, what: string): string => rest[i] ?? die(`Missing ${what}\n\n${HELP}`);

  switch (cmd) {
    case "keygen": {
      const kp = Keypair.random();
      console.log(`public: ${kp.publicKey()}\nsecret: ${kp.secret()}`);
      return;
    }
    case "fund": {
      const h = await fundWithFriendbot(net, need(0, "account"));
      console.log("funded", need(0, "account"), h ? txUrl(net, h) : "");
      return;
    }
    case "hash": {
      console.log(sha256Hex(readFileSync(need(0, "file"))));
      return;
    }
    case "split": {
      const shares = rest.slice(1).map((r) => {
        const [account, bps] = r.split(":");
        return { account: account ?? "", bps: Number(bps) };
      });
      for (const p of computeSplits(need(0, "amount"), shares)) console.log(`${p.account}  ${p.bps / 100}%  ${p.amount}`);
      return;
    }
    case "inspect": {
      const r = await inspectTransaction(net, need(0, "txHash"));
      if (!r) die("Transaction not found on " + net.name);
      console.log(JSON.stringify(r, null, 2));
      return;
    }
    case "verify": {
      const r = await verifyDeliverable(net, need(0, "txHash"), readFileSync(need(1, "file")));
      console.log(JSON.stringify(r, null, 2));
      process.exit(r.matches ? 0 : 2);
      return;
    }
    case "escrow": {
      const [sub, ...a] = rest;
      if (sub === "create") {
        const kp = signer();
        const [freelancer, amount, dl, ...title] = a;
        if (!freelancer || !amount || !dl || title.length === 0) die(HELP);
        const deadline = dl.startsWith("+") ? Math.floor(Date.now() / 1000) + Number(dl.slice(1)) * 60 : Number(dl);
        const acc = await server.loadAccount(kp.publicKey());
        const tx = buildCreateEscrowTx(new Account(acc.accountId(), acc.sequenceNumber()), { client: kp.publicKey(), freelancer, amount, deadline, title: title.join(" ") }, opts);
        tx.sign(kp);
        const r = await submit(server, tx);
        console.log("tx:", txUrl(net, r.hash));
        console.log("balanceId:", await findCreatedBalanceId(net, r.hash));
        return;
      }
      if (sub === "status") {
        const id = a[0] ?? die(HELP);
        const cb = await getClaimableBalance(net, id);
        if (!cb) die("Balance not found: already claimed/refunded, or wrong network");
        console.log(JSON.stringify(escrowStatus(cb, Math.floor(Date.now() / 1000)), null, 2));
        return;
      }
      if (sub === "claim") {
        const kp = signer();
        const id = a[0] ?? die(HELP);
        const acc = await server.loadAccount(kp.publicKey());
        const tx = buildClaimTx(new Account(acc.accountId(), acc.sequenceNumber()), id, opts);
        tx.sign(kp);
        const r = await submit(server, tx);
        console.log("tx:", txUrl(net, r.hash), "\naccount:", accountUrl(net, kp.publicKey()));
        return;
      }
      die(HELP);
      return;
    }
    default:
      console.log(HELP);
      process.exit(cmd ? 1 : 0);
  }
}

main().catch((e: unknown) => die(e instanceof Error ? e.message : String(e)));
