/**
 * Re-verify Live Fire on QoreChain testnet. Read-only: no keys, no .env, nothing is sent.
 *
 *   npm run verify
 *
 * For the deployed LiveFireRange it checks, independently of the web app:
 *   1. every DrillRecorded event: the transaction succeeded and called record(...); the shooter's
 *      key in QoreChain's registry is ML-DSA-87 with proof of possession; and the shooter's
 *      ML-DSA-87 signature in the calldata verifies HERE, locally, over the bytes the contract rebuilds;
 *   2. the stored drill matches the signed report;
 *   3. the contract's running totals (drills, shots, hits, QOR lost, drills per lane) equal the sum of its events.
 * Exits non-zero if anything does not hold.
 */
import { pqcVerify } from "@qorechain/sdk";
import { createPublicClient, decodeFunctionData, defineChain, http, toBytes, type Hex } from "viem";
import { RANGE_ABI, RANGE_ADDRESS, RANGE_DEPLOY_BLOCK } from "../../web/src/lib/range-abi";

const EVM_RPC = process.env.QORE_EVM_RPC_URL?.trim() || "https://evm-testnet.qore.host";
const PAGE = 9_000n;
const LANES = ["UNREGISTERED", "REGISTERED", "OPEN-WINDOW", "SCOPED-WINDOW"];

const diana = defineChain({ id: 9800, name: "QoreChain diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM_RPC] } } });
const pub = createPublicClient({ chain: diana, transport: http(EVM_RPC, { retryCount: 4 }) });
const KEY_STATUS_ABI = [
  {
    type: "function",
    name: "pqcKeyStatus",
    stateMutability: "view",
    inputs: [{ name: "account", type: "address" }],
    outputs: [
      { name: "registered", type: "bool" },
      { name: "algorithmId", type: "uint8" },
      { name: "pubkey", type: "bytes" },
      { name: "possessionProven", type: "bool" },
    ],
  },
] as const;

let failures = 0;
const check = (ok: boolean, what: string) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${what}`);
  if (!ok) failures++;
};
const popcount = (x: number) => x.toString(2).replace(/0/g, "").length;

async function main() {
  const base = { address: RANGE_ADDRESS, abi: RANGE_ABI } as const;
  const chainId = (await pub.readContract({ ...base, functionName: "chainId" })) as string;
  console.log(`LiveFireRange ${RANGE_ADDRESS} on ${chainId}\n`);

  const event = RANGE_ABI.find((x) => x.type === "event" && x.name === "DrillRecorded")!;
  const head = await pub.getBlockNumber();
  const logs = [];
  for (let from = RANGE_DEPLOY_BLOCK; from <= head; from += PAGE) {
    const to = from + PAGE - 1n < head ? from + PAGE - 1n : head;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    logs.push(...(await pub.getLogs({ address: RANGE_ADDRESS, event: event as any, fromBlock: from, toBlock: to })));
  }
  console.log(`${logs.length} recorded drill(s)\n`);
  check(logs.length > 0, "at least one drill is recorded");

  const sum = { shots: 0n, hits: 0n, lost: 0n, lanes: [0n, 0n, 0n, 0n] };
  const keys = new Map<string, Uint8Array | null>();
  for (const l of logs) {
    const hash = l.transactionHash!;
    const [tx, receipt] = await Promise.all([pub.getTransaction({ hash }), pub.getTransactionReceipt({ hash })]);
    const { functionName, args } = decodeFunctionData({ abi: RANGE_ABI, data: tx.input });
    const [target, lane, shots, hitMask, lostUqor, height, shooter, sig] = args as unknown as [Hex, number, number, number, bigint, bigint, Hex, Hex];
    console.log(`lane ${LANES[lane]}: ${popcount(hitMask)}/${shots} shots hit, ${Number(lostUqor) / 1e6} QOR lost, target ${target}, tx ${hash}`);
    check(receipt.status === "success" && functionName === "record", "  transaction succeeded and called record");

    if (!keys.has(shooter)) {
      const [reg, alg, pubkey, pop] = await pub.readContract({ address: "0x0000000000000000000000000000000000000a02", abi: KEY_STATUS_ABI, functionName: "pqcKeyStatus", args: [shooter] });
      const pk = toBytes(pubkey);
      keys.set(shooter, reg && alg === 1 && pop && pk.length === 2592 ? pk : null);
    }
    const pk = keys.get(shooter);
    check(pk != null, `  shooter ${shooter} holds a registered ML-DSA-87 key with proof of possession`);
    const signed = (await pub.readContract({ ...base, functionName: "signedBytes", args: [target, lane, shots, hitMask, lostUqor, height] })) as Hex;
    check(!!pk && pqcVerify(pk, toBytes(signed), toBytes(sig)), "  shooter's ML-DSA-87 signature verifies locally over the report");

    const d = (await pub.readContract({ ...base, functionName: "drill", args: [target] })) as { shooter: Hex; lane: number; shots: number; hitMask: number; lostUqor: bigint; height: bigint };
    check(
      d.shooter.toLowerCase() === shooter.toLowerCase() && d.lane === lane && d.shots === shots && d.hitMask === hitMask && d.lostUqor === lostUqor && d.height === height,
      "  stored drill matches the signed report",
    );
    sum.shots += BigInt(shots);
    sum.hits += BigInt(popcount(hitMask));
    sum.lost += lostUqor;
    sum.lanes[lane]++;
  }

  const [drills, shots, hits, lost, ...lanes] = (await Promise.all([
    pub.readContract({ ...base, functionName: "drillCount" }),
    pub.readContract({ ...base, functionName: "totalShots" }),
    pub.readContract({ ...base, functionName: "totalHits" }),
    pub.readContract({ ...base, functionName: "totalLostUqor" }),
    ...[0n, 1n, 2n, 3n].map((i) => pub.readContract({ ...base, functionName: "drillsPerLane", args: [i] })),
  ])) as bigint[];
  console.log("");
  check(drills === BigInt(logs.length), `drillCount (${drills}) equals the number of events`);
  check(shots === sum.shots && hits === sum.hits, `totals match the events: ${hits} hits in ${shots} shots`);
  check(lost === sum.lost, `QOR lost matches the events: ${Number(lost) / 1e6} QOR`);
  check(lanes.every((n, i) => n === sum.lanes[i]), `drills per lane match: ${lanes.join(" / ")}`);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed.");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
