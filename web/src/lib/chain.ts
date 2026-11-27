import { createPublicClient, defineChain, http, type Hex } from "viem";
import { RANGE_ABI, RANGE_ADDRESS, RANGE_DEPLOY_BLOCK } from "./range-abi";

export const CHAIN_ID = "qorechain-diana";
export const REST = (import.meta.env.VITE_QORE_REST_URL as string | undefined) ?? "/lcd";
export const EVM_RPC = (import.meta.env.VITE_QORE_EVM_RPC_URL as string | undefined) ?? "https://evm-testnet.qore.host";
export const EXPLORER = "https://explore.qore.network";
export const txUrl = (h: string) => `${EXPLORER}/tx/${h.startsWith("0x") ? h : h.toUpperCase()}`;

const native = new Map<string, string>();
/**
 * The explorer knows every transaction by its native (Cosmos) hash. An EVM transaction's
 * 0x hash is looked up through the chain's own index (ethereum_tx.ethereumTxHash) first.
 */
export async function nativeHash(h: string): Promise<string> {
  if (!h.startsWith("0x")) return h.toUpperCase();
  const hit = native.get(h.toLowerCase());
  if (hit) return hit;
  for (let i = 0; i < 6; i++) {
    try {
      const q = encodeURIComponent(`ethereum_tx.ethereumTxHash='${h.toLowerCase()}'`);
      const r = await getJson<{ tx_responses?: { txhash: string }[] }>(`/cosmos/tx/v1beta1/txs?query=${q}&limit=1`);
      const t = r.tx_responses?.[0]?.txhash;
      if (t) {
        native.set(h.toLowerCase(), t);
        return t;
      }
    } catch {
      /* the index can lag a block or two */
    }
    await new Promise((ok) => setTimeout(ok, 2_000));
  }
  return h;
}
export const addrUrl = (a: string) => `${EXPLORER}/address/${a}`;

export const diana = defineChain({
  id: 9800,
  name: "QoreChain diana",
  nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 },
  rpcUrls: { default: { http: [EVM_RPC] } },
});
export const evm = createPublicClient({ chain: diana, transport: http(EVM_RPC) });

export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(`${REST}${path}`);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export async function height(): Promise<bigint> {
  const b = await getJson<{ block: { header: { height: string } } }>("/cosmos/base/tendermint/v1beta1/blocks/latest");
  return BigInt(b.block.header.height);
}

export async function balanceUqor(address: string): Promise<bigint> {
  const b = await getJson<{ balance: { amount: string } }>(`/cosmos/bank/v1beta1/balances/${address}/by_denom?denom=uqor`);
  return BigInt(b.balance?.amount ?? "0");
}

export async function accountSeq(address: string): Promise<{ accountNumber: bigint; sequence: bigint }> {
  const res = await fetch(`${REST}/cosmos/auth/v1beta1/accounts/${address}`);
  if (!res.ok) return { accountNumber: 0n, sequence: 0n };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = (await res.json()) as any;
  const a = body.account?.base_account ?? body.account ?? {};
  return { accountNumber: BigInt(a.account_number ?? 0), sequence: BigInt(a.sequence ?? 0) };
}

export interface Broadcast {
  code: number;
  transactionHash: string;
  height?: number;
  rawLog?: string;
}

const b64 = (u8: Uint8Array) => {
  let s = "";
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * The SDK signs; this broadcasts through the REST API (the public RPC is not reachable
 * from every browser) and waits for inclusion. CheckTx refusals come back at once, with
 * the chain's own reason.
 */
export const restBroadcaster = {
  async broadcastTx(tx: Uint8Array, timeoutMs = 45_000, pollMs = 1_500): Promise<Broadcast> {
    const res = await fetch(`${REST}/cosmos/tx/v1beta1/txs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tx_bytes: b64(tx), mode: "BROADCAST_MODE_SYNC" }),
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const body = (await res.json()) as any;
    const r = body.tx_response;
    if (!r) return { code: -1, transactionHash: "", rawLog: body.message ?? JSON.stringify(body).slice(0, 300) };
    if (r.code !== 0) return { code: r.code, transactionHash: r.txhash, rawLog: `code ${r.code} (codespace: ${r.codespace}): ${r.raw_log}` };
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await new Promise((ok) => setTimeout(ok, pollMs));
      const q = await fetch(`${REST}/cosmos/tx/v1beta1/txs/${r.txhash}`);
      if (q.ok) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const t = ((await q.json()) as any).tx_response;
        return {
          code: t.code,
          transactionHash: t.txhash,
          height: Number(t.height),
          rawLog: t.code ? `code ${t.code} (codespace: ${t.codespace}): ${t.raw_log}` : undefined,
        };
      }
    }
    return { code: -2, transactionHash: r.txhash, rawLog: "not included in time" };
  },
};

/** Send a signed EVM transaction and keep the node's own refusal text. */
export async function sendRawEvm(raw: Hex): Promise<{ ok: boolean; hash?: Hex; error?: string }> {
  const res = await fetch(EVM_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_sendRawTransaction", params: [raw] }),
  });
  const j = (await res.json()) as { result?: Hex; error?: { message: string } };
  if (j.error) return { ok: false, error: j.error.message };
  const hash = j.result!;
  try {
    const rc = await evm.waitForTransactionReceipt({ hash, timeout: 45_000 });
    return rc.status === "success" ? { ok: true, hash } : { ok: false, hash, error: "reverted" };
  } catch (e) {
    return { ok: false, hash, error: e instanceof Error ? e.message : String(e) };
  }
}

// ------------------------------------------------------------------ the range ledger

export interface RangeStats {
  drills: number;
  shots: number;
  hits: number;
  lostUqor: bigint;
  perLane: number[];
}

export async function readStats(): Promise<RangeStats> {
  const base = { address: RANGE_ADDRESS, abi: RANGE_ABI } as const;
  const [drills, shots, hits, lost, l0, l1, l2, l3] = await Promise.all([
    evm.readContract({ ...base, functionName: "drillCount" }),
    evm.readContract({ ...base, functionName: "totalShots" }),
    evm.readContract({ ...base, functionName: "totalHits" }),
    evm.readContract({ ...base, functionName: "totalLostUqor" }),
    ...[0n, 1n, 2n, 3n].map((i) => evm.readContract({ ...base, functionName: "drillsPerLane", args: [i] })),
  ]);
  return {
    drills: Number(drills),
    shots: Number(shots),
    hits: Number(hits),
    lostUqor: lost as bigint,
    perLane: [l0, l1, l2, l3].map((x) => Number(x)),
  };
}

export interface DrillEvent {
  target: Hex;
  shooter: Hex;
  lane: number;
  shots: number;
  hitMask: number;
  lostUqor: bigint;
  targetKeyRegistered: boolean;
  txHash: Hex;
  blockNumber: bigint;
}

export async function readDrills(limit = 12): Promise<DrillEvent[]> {
  const head = await evm.getBlockNumber();
  const ev = RANGE_ABI.find((x) => x.type === "event" && x.name === "DrillRecorded")!;
  const out: DrillEvent[] = [];
  for (let to = head; to >= RANGE_DEPLOY_BLOCK && out.length < limit; to -= 9_000n) {
    const from = to - 8_999n > RANGE_DEPLOY_BLOCK ? to - 8_999n : RANGE_DEPLOY_BLOCK;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const logs = await evm.getLogs({ address: RANGE_ADDRESS, event: ev as any, fromBlock: from, toBlock: to });
    for (const l of logs.reverse()) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const a = (l as any).args;
      out.push({
        target: a.target,
        shooter: a.shooter,
        lane: Number(a.lane),
        shots: Number(a.shots),
        hitMask: Number(a.hitMask),
        lostUqor: a.lostUqor,
        targetKeyRegistered: a.targetKeyRegistered,
        txHash: l.transactionHash!,
        blockNumber: l.blockNumber!,
      });
    }
    if (from === RANGE_DEPLOY_BLOCK) break;
  }
  return out.slice(0, limit);
}
