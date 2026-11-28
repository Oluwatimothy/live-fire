import { afterEach, describe, expect, it, vi } from "vitest";
import { classifyError } from "./verdict";

const { restBroadcaster } = await import("./chain");
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("refusals that are easy to misread", () => {
  it("prefers the precise scoped-window reason when the node also says the window is exhausted", () => {
    const raw =
      "failed to broadcast transaction: the EVM authorisation window for qor1x does not admit this transaction: the window does not list 0x25b2 as an allowed recipient: EVM authorisation window exhausted";
    expect(classifyError(raw).reason).toMatch(/narrow and does not allow this recipient/);
  });

  it("recognises an empty account", () => {
    expect(classifyError("spendable balance 10uqor is smaller than 400000uqor: insufficient funds").reason).toBe("not enough funds left");
  });

  it("does not invent a reason for viem's generic RPC wrapper", () => {
    const v = classifyError("Missing or invalid parameters.\nDouble check you have provided the correct parameters.");
    expect(v.hit).toBe(false);
    expect(v.reason).toMatch(/^Missing or invalid parameters/);
    expect(v.code).toBeUndefined();
  });

  it("keeps the code and codespace of an unknown refusal", () => {
    const v = classifyError("Broadcasting transaction failed with code 13 (codespace: sdk). Log: insufficient fee");
    expect(v.code).toBe(13);
    expect(v.codespace).toBe("sdk");
    expect(v.reason).toBe("not enough funds left");
  });

  it("is never a hit", () => {
    for (const s of ["", "anything", "code 0"]) expect(classifyError(s).hit).toBe(false);
  });
});

describe("restBroadcaster: accepted by CheckTx, refused in the block", () => {
  it("reports the block's failure code and log, so a 'success' is never shown for a reverted shot", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: { body?: string }) =>
        init?.body
          ? { ok: true, json: async () => ({ tx_response: { code: 0, txhash: "DEL" } }) }
          : { ok: true, json: async () => ({ tx_response: { code: 5, codespace: "abstractaccount", txhash: "DEL", height: "42", raw_log: "spending limit exceeded" } }) },
      ),
    );
    const p = restBroadcaster.broadcastTx(new Uint8Array([1]), 10_000, 1_000);
    await vi.advanceTimersByTimeAsync(1_100);
    expect(await p).toEqual({ code: 5, transactionHash: "DEL", height: 42, rawLog: "code 5 (codespace: abstractaccount): spending limit exceeded" });
  });
});
