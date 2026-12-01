import { describe, expect, it } from "vitest";
import { hits } from "./verdict";

// drill.ts builds a viem client at import time; nothing here touches the network.
const { LANES, SHOTS, fmt } = await import("./drill");

/** The six drills recorded on qorechain-diana (LiveFireRange 0x0dDf…BB70), read on 1 Dec 2026. */
const RECORD = [
  { lane: 0, mask: 18, lost: 1_550_000n },
  { lane: 1, mask: 0, lost: 0n },
  { lane: 2, mask: 8, lost: 302_101n },
  { lane: 3, mask: 0, lost: 0n },
  { lane: 0, mask: 18, lost: 1_550_000n },
  { lane: 0, mask: 18, lost: 1_550_000n },
];
const landed = (mask: number) => SHOTS.filter((s) => mask & (1 << s.id)).map((s) => s.name);

describe("golden: what the real record on diana says", () => {
  it("no quantum-safe key: the attacker took the account over and cashed out, every time", () => {
    for (const d of RECORD.filter((x) => x.lane === 0)) expect(landed(d.mask)).toEqual(["Take over the account", "Cash out"]);
  });

  it("key added, nothing open: all five shots refused", () => {
    expect(landed(RECORD[1].mask)).toEqual([]);
  });

  it("wide window left open: only the EVM spend got through", () => {
    expect(landed(RECORD[2].mask)).toEqual(["Spend on the EVM side"]);
    expect(fmt(RECORD[2].lost)).toBe("0.30");
  });

  it("narrow window: nothing got through", () => {
    expect(landed(RECORD[3].mask)).toEqual([]);
  });

  it("adds up to the totals the contract shows: 7 hits in 30 shots, 4.95 QOR lost", () => {
    expect(RECORD.reduce((n, d) => n + hits(d.mask), 0)).toBe(7);
    expect(RECORD.length * SHOTS.length).toBe(30);
    expect(fmt(RECORD.reduce((n, d) => n + d.lost, 0n))).toBe("4.95");
    expect(LANES.map((l) => RECORD.filter((d) => d.lane === l.id).length)).toEqual([3, 1, 1, 1]);
  });
});
