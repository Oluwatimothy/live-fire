import { afterEach, describe, expect, it, vi } from "vitest";
import { qorechainRegistry } from "@qorechain/sdk";
import { decodeFunctionData, encodeAbiParameters, encodeEventTopics, encodeFunctionResult, toHex, type Hex } from "viem";
import { ATTACKER_SINK, RANGE_ABI, RANGE_ADDRESS, RANGE_DEPLOY_BLOCK } from "./range-abi";

// chain.ts and drill.ts build a viem client at import time; every RPC call below is answered by a mock.
const { addrUrl, readDrills, readStats } = await import("./chain");
const { FUND_TARGET_UQOR, FUND_WITNESS_UQOR, fundingMessages, newKeys, reportText } = await import("./drill");

afterEach(() => vi.unstubAllGlobals());

type Req = { id: number; method: string; params: unknown[] };
function node(answer: (r: Req) => unknown) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      const one = (r: Req) => ({ jsonrpc: "2.0", id: r.id, result: answer(r) });
      return new Response(JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)), { headers: { "content-type": "application/json" } });
    }),
  );
}
const rangeCall = (r: Req, fn: (name: string, args: readonly unknown[]) => unknown) => {
  const { data } = r.params[0] as { data: Hex };
  const { functionName, args } = decodeFunctionData({ abi: RANGE_ABI, data });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return encodeFunctionResult({ abi: RANGE_ABI, functionName, result: fn(functionName, args ?? []) } as any);
};

describe("fresh keys for every drill", () => {
  it("makes a target, a witness and the attacker's own ML-DSA-87 key, all different", async () => {
    const k = await newKeys();
    expect(k.target.cosmos).toMatch(/^qor1/);
    expect(k.witness.cosmos).toMatch(/^qor1/);
    expect(k.target.cosmos).not.toBe(k.witness.cosmos);
    expect(k.target.evm.toLowerCase()).not.toBe(ATTACKER_SINK.evm.toLowerCase());
    expect(k.attackerPqc.publicKey).toHaveLength(2592);
    const again = await newKeys();
    expect(again.target.cosmos).not.toBe(k.target.cosmos);
  });

  it("loads the range with two transfers from your account: the target and the witness", async () => {
    const k = await newKeys();
    const me = "qor1n4vnwzvdkaw898ntcpf9fpxclkenp9n4tfnh55";
    const msgs = await fundingMessages(me, k);
    const sends = msgs.map((m) => qorechainRegistry().decode(m) as { fromAddress: string; toAddress: string; amount: { denom: string; amount: string }[] });
    expect(msgs.every((m) => m.typeUrl === "/cosmos.bank.v1beta1.MsgSend")).toBe(true);
    expect(sends.map((s) => s.fromAddress)).toEqual([me, me]);
    expect(sends.map((s) => s.toAddress)).toEqual([k.target.cosmos, k.witness.cosmos]);
    expect(sends.map((s) => s.amount)).toEqual([
      [{ denom: "uqor", amount: String(FUND_TARGET_UQOR) }],
      [{ denom: "uqor", amount: String(FUND_WITNESS_UQOR) }],
    ]);
  });
});

describe("reading the range", () => {
  it("reads totals and drills per lane", async () => {
    node((r) =>
      rangeCall(r, (name, args) =>
        ({ drillCount: 4n, totalShots: 20n, totalHits: 3n, totalLostUqor: 1_850_000n } as Record<string, bigint>)[name] ?? [1n, 1n, 1n, 1n][Number(args[0])],
      ),
    );
    expect(await readStats()).toEqual({ drills: 4, shots: 20, hits: 3, lostUqor: 1_850_000n, perLane: [1, 1, 1, 1] });
  });

  it("reads recorded drills newest first, never below the deploy block", async () => {
    const ev = RANGE_ABI.find((x) => x.type === "event" && x.name === "DrillRecorded")!;
    const T = "0x74b0b52c9c8b8ad4c1b3f8a06f3a3c2c1f3e9a01";
    const S = "0x0d25a6964ca2ad43efaf347bb63070fc29581e3e";
    const log = (lane: number, block: bigint, mask: number, lost: bigint) => ({
      address: RANGE_ADDRESS,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      topics: encodeEventTopics({ abi: [ev] as any, eventName: "DrillRecorded", args: { target: T, shooter: S, lane } }),
      data: encodeAbiParameters([{ type: "uint8" }, { type: "uint16" }, { type: "uint64" }, { type: "bool" }], [5, mask, lost, lane !== 0]),
      blockNumber: toHex(block),
      transactionHash: `0x${block.toString(16).padStart(64, "0")}`,
      transactionIndex: "0x0",
      blockHash: `0x${"11".repeat(32)}`,
      logIndex: "0x0",
      removed: false,
    });
    const head = RANGE_DEPLOY_BLOCK + 15_000n;
    const froms: bigint[] = [];
    node((r) => {
      if (r.method === "eth_blockNumber") return toHex(head);
      const { fromBlock, toBlock } = r.params[0] as { fromBlock: Hex; toBlock: Hex };
      froms.push(BigInt(fromBlock));
      return [log(0, RANGE_DEPLOY_BLOCK + 5n, 0b00110, 1_600_000n), log(2, head - 3n, 0b01000, 250_000n)].filter(
        (l) => BigInt(l.blockNumber) >= BigInt(fromBlock) && BigInt(l.blockNumber) <= BigInt(toBlock),
      );
    });
    const d = await readDrills();
    expect(d.map((x) => x.lane)).toEqual([2, 0]);
    expect(d[1]).toMatchObject({ target: expect.stringMatching(/^0x74b0/i), shots: 5, hitMask: 6, lostUqor: 1_600_000n, targetKeyRegistered: false });
    expect(d[0]).toMatchObject({ hitMask: 8, lostUqor: 250_000n, targetKeyRegistered: true, blockNumber: head - 3n });
    expect(Math.min(...froms.map(Number))).toBe(Number(RANGE_DEPLOY_BLOCK));
  });

  it("asks the contract for the exact report line it will verify", async () => {
    const line = "live-fire/v1 lane OPEN-WINDOW target 0x74b0b52c9c8b8ad4c1b3f8a06f3a3c2c1f3e9a01 shots 5 hits 8 lost 250000 height 10912345";
    let asked: readonly unknown[] = [];
    node((r) => rangeCall(r, (_n, args) => ((asked = args), toHex(line))));
    const keys = { target: { evm: "0x74b0b52c9c8b8ad4c1b3f8a06f3a3c2c1f3e9a01" } } as never;
    const text = await reportText(keys, { lane: 2, shots: [], hitMask: 8, lostUqor: 250_000n, returnedUqor: 0n, ownerLockedOut: false }, 10_912_345n);
    expect(text).toBe(line);
    expect(String(asked[0]).toLowerCase()).toBe("0x74b0b52c9c8b8ad4c1b3f8a06f3a3c2c1f3e9a01");
    expect(asked.slice(1)).toEqual([2, 5, 8, 250_000n, 10_912_345n]); // lane, five shots, mask, loss, height
  });

  it("links accounts on the explorer", () => {
    expect(addrUrl(ATTACKER_SINK.cosmos)).toBe(`https://explore.qore.network/address/${ATTACKER_SINK.cosmos}`);
  });
});
