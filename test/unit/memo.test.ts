import { describe, expect, it } from "vitest";
import { canonicalJson, hashTerms, memoBase64ToHex, sha256Hex } from "../../src/index.js";

describe("memo helpers", () => {
  it("matches the SHA-256 test vector for 'abc'", () => {
    expect(sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("canonical JSON is key-order independent", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
    expect(hashTerms({ a: 1, b: 2 }).equals(hashTerms({ b: 2, a: 1 }))).toBe(true);
  });
  it("converts Horizon base64 memo to hex", () => {
    const hex = sha256Hex("x");
    expect(memoBase64ToHex(Buffer.from(hex, "hex").toString("base64"))).toBe(hex);
  });
});
