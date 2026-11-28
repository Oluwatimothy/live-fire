import { afterEach, describe, expect, it, vi } from "vitest";

// drill.ts builds a viem client at import time; nothing here touches the network.
const { FUND_TARGET_UQOR, FUND_WITNESS_UQOR, LANES, SHOTS, fmt, waitForBalance } = await import("./drill");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the range", () => {
  it("has four lanes and five shots, numbered in order, each explained in plain words", () => {
    expect(LANES.map((l) => l.id)).toEqual([0, 1, 2, 3]);
    expect(LANES.map((l) => l.key)).toEqual(["UNREGISTERED", "REGISTERED", "OPEN-WINDOW", "SCOPED-WINDOW"]);
    expect(SHOTS.map((s) => s.id)).toEqual([0, 1, 2, 3, 4]);
    for (const l of LANES) for (const t of [l.name, l.setup, l.lesson]) expect(t.length).toBeGreaterThan(10);
  });

  it("loads the target with more than the witness, and the witness with enough for its fees", () => {
    expect(FUND_TARGET_UQOR).toBe(1_600_000n);
    expect(FUND_WITNESS_UQOR).toBe(600_000n);
    expect(FUND_TARGET_UQOR > FUND_WITNESS_UQOR).toBe(true);
  });

  it("formats QOR with two decimals below 100 and none above", () => {
    expect(fmt(1_550_000n)).toBe("1.55");
    expect(fmt(0n)).toBe("0.00");
    expect(fmt(99_994_999n)).toBe("99.99");
    expect(fmt(250_400_000n)).toBe("250");
  });
});

describe("waiting for the range to be loaded", () => {
  it("polls until the balance arrives", async () => {
    vi.useFakeTimers();
    const amounts = ["0", "0", "1600000"];
    let i = 0;
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ balance: { amount: amounts[Math.min(i++, 2)] } }) })));
    const p = waitForBalance("qor1target", 1_600_000n);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await p).toBe(1_600_000n);
    expect(i).toBe(3);
  });

  it("returns what is there when time runs out, and survives REST errors", async () => {
    vi.useFakeTimers();
    let i = 0;
    vi.stubGlobal("fetch", vi.fn(async () => (i++ % 2 ? { ok: false, status: 502, json: async () => ({}) } : { ok: true, json: async () => ({ balance: { amount: "500000" } }) })));
    const p = waitForBalance("qor1target", 1_600_000n, 5_000);
    await vi.advanceTimersByTimeAsync(10_000);
    const b = await p;
    expect([0n, 500_000n]).toContain(b);
  });
});
