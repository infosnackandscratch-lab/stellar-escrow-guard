/** Re-checks every hash in docs/receipts.json against live Horizon. Exit code 1 if any is missing. */
import { readFileSync } from "node:fs";

const r = JSON.parse(readFileSync(new URL("../docs/receipts.json", import.meta.url), "utf8")) as {
  horizon: string;
  steps: { id: string; hash: string; expected: string }[];
};
let bad = 0;
for (const s of r.steps) {
  const res = await fetch(`${r.horizon}/transactions/${s.hash}`);
  const j = res.ok ? ((await res.json()) as { successful: boolean; ledger: number }) : null;
  const ok = res.status === 200 && j !== null && j.successful === (s.expected === "success");
  if (!ok) bad++;
  console.log(`${ok ? "OK " : "BAD"} HTTP ${res.status} ${s.id.padEnd(14)} ${s.hash}${j ? " ledger " + j.ledger : ""}`);
}
console.log(bad === 0 ? `\nAll ${r.steps.length} transactions verified on ${r.horizon}` : `\n${bad} FAILED`);
process.exit(bad === 0 ? 0 : 1);
