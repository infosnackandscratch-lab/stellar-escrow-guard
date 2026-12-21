import { hash } from "@stellar/stellar-sdk";

/** SHA-256 of bytes or a UTF-8 string, as a 32-byte Buffer (this is what a Stellar MEMO_HASH carries). */
export function sha256(data: Uint8Array | string): Buffer {
  const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
  return Buffer.from(hash(bytes));
}

export function sha256Hex(data: Uint8Array | string): string {
  return sha256(data).toString("hex");
}

/** Canonical JSON: keys sorted recursively so the same terms always hash identically. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function hashTerms(terms: unknown): Buffer {
  return sha256(canonicalJson(terms));
}

/** Horizon returns memo_type=hash memos base64-encoded. Convert to lowercase hex. */
export function memoBase64ToHex(b64: string): string {
  return Buffer.from(b64, "base64").toString("hex");
}

export function isHex32(s: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(s);
}
