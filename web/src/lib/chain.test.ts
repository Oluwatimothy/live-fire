import { afterEach, describe, expect, it, vi } from "vitest";

const { nativeHash, restBroadcaster, txUrl } = await import("./chain");

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const json = (body: unknown, ok = true) => ({ ok, json: async () => body });

describe("explorer links: EVM 0x hashes resolve to the native hash the explorer indexes", () => {
  it("resolves through ethereum_tx.ethereumTxHash", async () => {
    const f = vi.fn(async (_url: string) => json({ tx_responses: [{ txhash: "FDE05CFAD4B004D786A02A0DA14E9D43C4951FF748CE256310D344D26FD3EC6E" }] }));
    vi.stubGlobal("fetch", f);
    const h = await nativeHash("0x83CF5B0635acb65b0cbfee4b398594e70ba541231741792bf8d39d25a68c1b8e");
    expect(h).toBe("FDE05CFAD4B004D786A02A0DA14E9D43C4951FF748CE256310D344D26FD3EC6E");
    expect(decodeURIComponent(String(f.mock.calls[0][0]))).toContain("ethereum_tx.ethereumTxHash='0x83cf5b06");
    expect(txUrl(h)).toBe("https://explore.qore.network/tx/FDE05CFAD4B004D786A02A0DA14E9D43C4951FF748CE256310D344D26FD3EC6E");
  });

  it("waits for the index to catch up instead of giving up at once", async () => {
    vi.useFakeTimers();
    let n = 0;
    vi.stubGlobal("fetch", vi.fn(async () => json({ tx_responses: n++ < 2 ? [] : [{ txhash: "AA" }] })));
    const p = nativeHash("0x1111111111111111111111111111111111111111111111111111111111111111");
    await vi.advanceTimersByTimeAsync(4_100);
    expect(await p).toBe("AA");
  });

  it("upper-cases a native hash without any lookup", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await nativeHash("0a2ced3a858ae43c9d6a9777a0f9aa708ceb845c754fc9c965e0ee65d5f1abeb")).toBe(
      "0A2CED3A858AE43C9D6A9777A0F9AA708CEB845C754FC9C965E0EE65D5F1ABEB",
    );
    expect(f).not.toHaveBeenCalled();
  });
});

describe("restBroadcaster: what the attack log shows", () => {
  it("returns a CheckTx refusal at once, with the chain's code and codespace", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ tx_response: { code: 20, codespace: "pqc", txhash: "ABC", raw_log: "account qor1x has a registered PQC key and must include the hybrid signature extension" } }),
      ),
    );
    const r = await restBroadcaster.broadcastTx(new Uint8Array([1, 2, 3]));
    expect(r.code).toBe(20);
    expect(r.transactionHash).toBe("ABC");
    expect(r.rawLog).toMatch(/^code 20 \(codespace: pqc\): account qor1x has a registered PQC key/);
  });

  it("waits for inclusion and reports the block height of an accepted transaction", async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: { body?: string }) => {
        calls.push(url);
        if (init?.body) {
          expect(JSON.parse(init.body)).toEqual({ tx_bytes: "AQID", mode: "BROADCAST_MODE_SYNC" });
          return json({ tx_response: { code: 0, txhash: "0A2CE" } });
        }
        return calls.length < 3 ? json({}, false) : json({ tx_response: { code: 0, txhash: "0A2CE", height: "10874568" } });
      }),
    );
    const p = restBroadcaster.broadcastTx(new Uint8Array([1, 2, 3]), 30_000, 1_000);
    await vi.advanceTimersByTimeAsync(3_100);
    const r = await p;
    expect(r).toEqual({ code: 0, transactionHash: "0A2CE", height: 10874568, rawLog: undefined });
  });

  it("reports a transaction that never lands", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init?: { body?: string }) => (init?.body ? json({ tx_response: { code: 0, txhash: "LOST" } }) : json({}, false))),
    );
    const p = restBroadcaster.broadcastTx(new Uint8Array([9]), 3_000, 1_000);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await p).toEqual({ code: -2, transactionHash: "LOST", rawLog: "not included in time" });
  });

  it("surfaces a REST error body instead of crashing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ code: 3, message: "tx parse error" })));
    const r = await restBroadcaster.broadcastTx(new Uint8Array([0]));
    expect(r.code).toBe(-1);
    expect(r.rawLog).toBe("tx parse error");
  });
});
