import { describe, expect, it } from "vitest";
import { classifyError, hits, parseCode } from "./verdict";
import { LANES, SHOTS, FUND_TARGET_UQOR, FUND_WITNESS_UQOR, windowCostUqor, fmt } from "./drill";

// Exact refusals returned by qorechain-diana on 27 Nov 2026 (contracts/scripts/probe.ts and live drills).
const CHAIN = {
  noKey:
    "Broadcasting transaction failed with code 8 (codespace: pqc). Log: account has no PQC key and classical fallback is disabled: classical fallback not allowed",
  hybridRequired:
    "Broadcasting transaction failed with code 20 (codespace: pqc). Log: account qor1vvwq28y9n389w8a0lfqscdl8w78fmnk8pqcnp9 has a registered PQC key and must include the hybrid signature extension (hybrid mode: required): hyb",
  reRegister:
    "Broadcasting transaction failed with code 234 (codespace: pqc). Log: account qor1vvwq28y9n389w8a0lfqscdl8w78fmnk8pqcnp9 has a registered PQC key; register and migrate need its hybrid signature: PQC key maintenance from a",
  lockedOut:
    "Broadcasting transaction failed with code 21 (codespace: pqc). Log: PQC signature verification failed for qor10dd6pzkjrlw0r08ckaa4vruc0rsvc2yrdr0lll: hybrid PQC signature verification failed",
  evmScoped:
    "failed to broadcast transaction: the EVM authorisation window for qor1p5j6d9jv52k58ma0x3amvvrsls54s8373mzswl does not admit this transaction: the window does not list 0x000000000000000000000000000000000000dEaD as an allowed recipient: EVM authorisation window exhausted: EVM authorisation window exhausted [cosmossdk.io/errors@v1.0.2/errors.go:77]",
  evmNoWindow: "failed to broadcast transaction: no EVM authorisation window is open for qor1abc",
  restForm: "code 20 (codespace: pqc): account qor1x has a registered PQC key and must include the hybrid signature extension",
};

describe("classifyError: the chain's own words, one honest line each", () => {
  it("a classical-only send from an account with no PQ key", () => {
    const v = classifyError(CHAIN.noKey);
    expect(v.hit).toBe(false);
    expect(v.code).toBe(8);
    expect(v.codespace).toBe("pqc");
    expect(v.reason).toMatch(/no quantum-safe key/);
  });

  it("a classical-only transaction from a registered account", () => {
    const v = classifyError(CHAIN.hybridRequired);
    expect(v.code).toBe(20);
    expect(v.reason).toMatch(/needs its ML-DSA-87 signature/);
  });

  it("an attempt to re-register over an existing key", () => {
    const v = classifyError(CHAIN.reRegister);
    expect(v.code).toBe(234);
    expect(v.reason).toMatch(/already registered/);
  });

  it("the real owner after the takeover", () => {
    const v = classifyError(CHAIN.lockedOut);
    expect(v.code).toBe(21);
    expect(v.reason).toMatch(/does not match the key registered/);
  });

  it("an EVM transaction outside a scoped window names the scope, not just 'no window'", () => {
    expect(classifyError(CHAIN.evmScoped).reason).toMatch(/narrow and does not allow this recipient/);
  });

  it("an EVM transaction with no window at all", () => {
    expect(classifyError(CHAIN.evmNoWindow).reason).toMatch(/no EVM window admits/);
  });

  it("reads the code from the REST broadcaster's form too", () => {
    expect(classifyError(CHAIN.restForm).code).toBe(20);
  });

  it("an explicit code wins over the text", () => {
    expect(classifyError(CHAIN.noKey, 99).code).toBe(99);
  });

  it("falls back to a shortened raw message without inventing a reason", () => {
    const raw = "x".repeat(400);
    const v = classifyError(raw);
    expect(v.reason.length).toBeLessThanOrEqual(140);
    expect(v.reason.endsWith("…")).toBe(true);
  });

  it("strips Go source locations", () => {
    expect(classifyError("something odd [cosmossdk.io/errors@v1.0.2/errors.go:77]").reason).toBe("something odd");
  });

  it("parseCode", () => {
    expect(parseCode(CHAIN.reRegister)).toEqual({ code: 234, codespace: "pqc" });
    expect(parseCode("nothing")).toEqual({});
  });
});

describe("hit masks", () => {
  it("counts hits", () => {
    expect(hits(0)).toBe(0);
    expect(hits(0b10010)).toBe(2); // the takeover lane: claim + cash out
    expect(hits(0b01000)).toBe(1); // the open-window lane
    expect(hits(0xffff)).toBe(16);
  });
});

describe("the range itself", () => {
  it("has four lanes, in the contract's order", () => {
    expect(LANES.map((l) => l.key)).toEqual(["UNREGISTERED", "REGISTERED", "OPEN-WINDOW", "SCOPED-WINDOW"]);
    expect(LANES.map((l) => l.id)).toEqual([0, 1, 2, 3]);
  });

  it("fires five shots, within the contract's 16-shot limit", () => {
    expect(SHOTS).toHaveLength(5);
    expect(SHOTS.map((s) => s.id)).toEqual([0, 1, 2, 3, 4]);
  });

  it("funds enough for set-up fees plus what is at risk", () => {
    // register + window fees (2 x 0.1 QOR) and 1 QOR at risk on the target
    expect(FUND_TARGET_UQOR).toBeGreaterThanOrEqual(1_200_000n);
    // witness: register + window fees + one ~430k-gas record transaction at the window's fee cap
    expect(FUND_WITNESS_UQOR).toBeGreaterThan(200_000n + windowCostUqor(560_000n));
  });

  it("rounds a window's cost up, never down", () => {
    expect(windowCostUqor(1n)).toBe(1n);
    expect(windowCostUqor(4_000n)).toBe(1_000n); // 4,000 gas x 250 gwei = 1e15 wei = 1,000 uqor exactly
    expect(windowCostUqor(4_001n)).toBe(1_001n); // 1,000.25 uqor rounds up
  });

  it("formats QOR", () => {
    expect(fmt(1_550_000n)).toBe("1.55");
    expect(fmt(250_000_000n)).toBe("250");
  });
});
