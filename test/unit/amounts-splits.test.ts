import { describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { computeSplits, fromStroops, toStroops } from "../../src/index.js";

const pk = () => Keypair.random().publicKey();

describe("amounts", () => {
  it("round-trips exact 7-decimal amounts", () => {
    expect(toStroops("1")).toBe(10_000_000n);
    expect(toStroops("0.0000001")).toBe(1n);
    expect(fromStroops(12_345_678_901n)).toBe("1234.5678901");
  });
  it("rejects bad input", () => {
    for (const bad of ["", "-1", "1.12345678", "abc", "0", "1e3"]) expect(() => toStroops(bad)).toThrow();
  });
});

describe("computeSplits", () => {
  it("splits 85/10/5 exactly and the parts always sum to the total", () => {
    const [a, b, c] = [pk(), pk(), pk()];
    const out = computeSplits("1234.5678901", [{ account: a, bps: 8500 }, { account: b, bps: 1000 }, { account: c, bps: 500 }]);
    expect(out.map((p) => p.amount)).toEqual(["1049.3827066", "123.4567890", "61.7283945"]);
    expect(out.reduce((s, p) => s + p.stroops, 0n)).toBe(toStroops("1234.5678901"));
  });
  it("is loss-free for 500 random totals and share sets", () => {
    for (let i = 0; i < 500; i++) {
      const total = BigInt(1000 + Math.floor(Math.random() * 1e9));
      const n = 2 + Math.floor(Math.random() * 4);
      let left = 10_000;
      const shares = Array.from({ length: n }, (_, k) => {
        const bps = k === n - 1 ? left : 1 + Math.floor(Math.random() * (left - (n - k - 1)));
        left -= bps;
        return { account: pk(), bps };
      });
      const out = computeSplits(fromStroops(total), shares);
      expect(out.reduce((s, p) => s + p.stroops, 0n)).toBe(total);
    }
  });
  it("is deterministic", () => {
    const s = [{ account: pk(), bps: 3333 }, { account: pk(), bps: 3333 }, { account: pk(), bps: 3334 }];
    expect(computeSplits("1.0000001", s)).toEqual(computeSplits("1.0000001", s));
  });
  it("validates inputs", () => {
    const a = pk();
    expect(() => computeSplits("1", [{ account: a, bps: 9999 }])).toThrow(/10000/);
    expect(() => computeSplits("1", [{ account: "nope", bps: 10000 }])).toThrow(/Invalid account/);
    expect(() => computeSplits("1", [{ account: a, bps: 5000 }, { account: a, bps: 5000 }])).toThrow(/Duplicate/);
    expect(() => computeSplits("1", [])).toThrow();
    expect(() => computeSplits("0.0000001", [{ account: a, bps: 5000 }, { account: pk(), bps: 5000 }])).toThrow(/zero/);
  });
});
