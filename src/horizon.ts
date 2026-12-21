import { Horizon, Keypair, Transaction, FeeBumpTransaction } from "@stellar/stellar-sdk";
import type { NetworkConfig } from "./networks.js";
import type { HorizonClaimableBalance } from "./escrow.js";

export function makeServer(net: NetworkConfig): Horizon.Server {
  return new Horizon.Server(net.horizonUrl);
}

export class SubmitError extends Error {
  constructor(
    message: string,
    public readonly txCode?: string,
    public readonly opCodes?: string[],
    public readonly hash?: string,
  ) {
    super(message);
    this.name = "SubmitError";
  }
}

export interface Receipt {
  hash: string;
  ledger: number;
  successful: boolean;
}

/** Submit a signed transaction; on failure throws SubmitError with Horizon's result codes (and the tx hash). */
export async function submit(server: Horizon.Server, tx: Transaction | FeeBumpTransaction): Promise<Receipt> {
  try {
    const res = await server.submitTransaction(tx);
    return { hash: res.hash, ledger: res.ledger, successful: res.successful };
  } catch (e: unknown) {
    const err = e as { response?: { data?: { title?: string; extras?: { result_codes?: { transaction?: string; operations?: string[] } } } } };
    const codes = err.response?.data?.extras?.result_codes;
    throw new SubmitError(
      `Transaction rejected: ${err.response?.data?.title ?? (e as Error).message} ${JSON.stringify(codes ?? {})}`,
      codes?.transaction,
      codes?.operations,
      Buffer.from(tx.hash()).toString("hex"),
    );
  }
}

/** Funds a testnet account; returns the friendbot funding transaction hash when reported. */
export async function fundWithFriendbot(net: NetworkConfig, publicKey: string, attempts = 5): Promise<string | undefined> {
  if (!net.friendbotUrl) throw new Error("No friendbot on this network");
  let lastErr = "";
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(`${net.friendbotUrl}?addr=${encodeURIComponent(publicKey)}`);
    if (res.ok) {
      const j = (await res.json().catch(() => ({}))) as { hash?: string };
      return j.hash;
    }
    lastErr = `${res.status} ${(await res.text()).slice(0, 200)}`;
    await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
  }
  throw new Error(`Friendbot failed for ${publicKey}: ${lastErr}`);
}

export function newKeypair(): Keypair {
  return Keypair.random();
}

async function getJson<T>(url: string): Promise<{ status: number; body: T | null }> {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (res.status === 404) return { status: 404, body: null };
  if (!res.ok) throw new Error(`GET ${url} -> ${res.status}`);
  return { status: res.status, body: (await res.json()) as T };
}

/** Returns null if the balance no longer exists (already claimed/refunded). */
export async function getClaimableBalance(net: NetworkConfig, id: string): Promise<HorizonClaimableBalance | null> {
  return (await getJson<HorizonClaimableBalance>(`${net.horizonUrl}/claimable_balances/${id}`)).body;
}

/** Extract the balance id created by a create-escrow transaction from its effects. */
export async function findCreatedBalanceId(net: NetworkConfig, txHash: string): Promise<string> {
  const { body } = await getJson<{ _embedded: { records: { type: string; balance_id?: string }[] } }>(
    `${net.horizonUrl}/transactions/${txHash}/effects?limit=50`,
  );
  const rec = body?._embedded.records.find((r) => r.type === "claimable_balance_created");
  if (!rec?.balance_id) throw new Error(`No claimable_balance_created effect in ${txHash}`);
  return rec.balance_id;
}

export interface HorizonTx {
  hash: string;
  successful: boolean;
  ledger: number;
  created_at: string;
  source_account: string;
  fee_charged: string;
  memo_type: string;
  memo?: string;
  operation_count: number;
}

export async function getTransaction(net: NetworkConfig, hash: string): Promise<HorizonTx | null> {
  return (await getJson<HorizonTx>(`${net.horizonUrl}/transactions/${hash}`)).body;
}

export async function getOperations(net: NetworkConfig, hash: string): Promise<Record<string, unknown>[]> {
  const r = await getJson<{ _embedded: { records: Record<string, unknown>[] } }>(
    `${net.horizonUrl}/transactions/${hash}/operations?limit=200`,
  );
  return r.body?._embedded.records ?? [];
}

export interface HorizonAccount {
  id: string;
  sequence: string;
  balances: { balance: string; asset_type: string; asset_code?: string }[];
  signers: { key: string; weight: number; type: string; sponsor?: string }[];
  thresholds: { low_threshold: number; med_threshold: number; high_threshold: number };
  sponsor?: string;
  num_sponsored?: number;
}

export async function getAccount(net: NetworkConfig, id: string): Promise<HorizonAccount | null> {
  return (await getJson<HorizonAccount>(`${net.horizonUrl}/accounts/${id}`)).body;
}

export function nativeBalance(a: HorizonAccount): string {
  return a.balances.find((b) => b.asset_type === "native")?.balance ?? "0.0000000";
}
