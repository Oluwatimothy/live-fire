import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePqcKeypair, pqcSign } from "@qorechain/sdk";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, encodeFunctionResult, toHex, type Hex } from "viem";
import { RANGE_ABI, RANGE_ADDRESS } from "./range-abi";

// chain.ts builds a viem client at import time; every RPC call below is answered by a mock.
const { verifyDrillInBrowser } = await import("./chain");

afterEach(() => vi.unstubAllGlobals());

const TARGET = "0x74b0b52c9c8b8ad4c1b3f8a06f3a3c2c1f3e9a01";
const SHOOTER = "0x9D5937098db75c729E6BC0525484D8fdb3309675";
const REPORT = `live-fire/v1 lane OPEN-WINDOW target ${TARGET} shots 5 hits 8 lost 302101 height 10912345`;
const SIGNED = `qorechain-msg-v1|qorechain-diana|${REPORT}`;
const kp = generatePqcKeypair();
const goodSig = pqcSign(kp.secretKey, new TextEncoder().encode(SIGNED));
type Req = { id: number; method: string; params: unknown[] };

function chain(sig: Uint8Array, opts: { registered?: boolean; pop?: boolean; fn?: "record" | "drill"; signed?: string } = {}) {
  const input =
    opts.fn === "drill"
      ? encodeFunctionData({ abi: RANGE_ABI, functionName: "drill", args: [TARGET] })
      : encodeFunctionData({ abi: RANGE_ABI, functionName: "record", args: [TARGET, 2, 5, 8, 302_101n, 10_912_345n, SHOOTER, toHex(sig)] });
  const answer = (r: Req) => {
    if (r.method === "eth_getTransactionByHash")
      return {
        hash: r.params[0], input, from: SHOOTER, to: RANGE_ADDRESS, value: "0x0", gas: "0x1", gasPrice: "0x1", nonce: "0x1",
        blockHash: `0x${"22".repeat(32)}`, blockNumber: "0x1", transactionIndex: "0x0", type: "0x0", chainId: "0x2648", v: "0x1b", r: "0x1", s: "0x1",
      };
    const { to, data } = r.params[0] as { to: string; data: Hex };
    if (to.toLowerCase().endsWith("0a02"))
      return encodeAbiParameters([{ type: "bool" }, { type: "uint8" }, { type: "bytes" }, { type: "bool" }], [opts.registered ?? true, 1, toHex(kp.publicKey), opts.pop ?? true]);
    const { functionName } = decodeFunctionData({ abi: RANGE_ABI, data });
    const result = functionName === "reportText" ? toHex(REPORT) : toHex(opts.signed ?? SIGNED);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return encodeFunctionResult({ abi: RANGE_ABI, functionName, result } as any);
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const one = (r: Req) => ({ jsonrpc: "2.0", id: r.id, result: answer(r) });
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { "content-type": "application/json" } });
    }),
  );
}
const HASH = `0x${"ab".repeat(32)}` as Hex;

describe("Verify here: a recorded drill re-checked in the browser with real ML-DSA-87", () => {
  it("verifies the shooter's signature over the report the contract rebuilds", async () => {
    chain(goodSig);
    const v = await verifyDrillInBrowser(HASH);
    expect(v.valid).toBe(true);
    expect(v.report).toBe(REPORT);
    expect(v.shooter).toBe(SHOOTER);
    expect(v.signatureBytes).toBe(4627);
    expect(v.publicKeyBytes).toBe(2592);
    expect(v.possessionProven).toBe(true);
    expect(v.keyFingerprint).toMatch(/^[0-9a-f]{4}( [0-9a-f]{4}){3}$/);
  });

  it("says invalid when one byte of the signature is flipped", async () => {
    const bad = goodSig.slice();
    bad[2000] ^= 0x80;
    chain(bad);
    expect((await verifyDrillInBrowser(HASH)).valid).toBe(false);
  });

  it("says invalid when the report differs from what was signed (a hidden hit)", async () => {
    chain(goodSig, { signed: SIGNED.replace("hits 8", "hits 0") });
    expect((await verifyDrillInBrowser(HASH)).valid).toBe(false);
  });

  it("says invalid when the shooter has no registered key", async () => {
    chain(goodSig, { registered: false });
    expect((await verifyDrillInBrowser(HASH)).valid).toBe(false);
  });

  it("reports a key without proof of possession", async () => {
    chain(goodSig, { pop: false });
    expect((await verifyDrillInBrowser(HASH)).possessionProven).toBe(false);
  });

  it("refuses a transaction that is not a record", async () => {
    chain(goodSig, { fn: "drill" });
    await expect(verifyDrillInBrowser(HASH)).rejects.toThrow("not a LiveFireRange record");
  });
});
