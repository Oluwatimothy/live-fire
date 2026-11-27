/**
 * The drill. Everything here runs in the browser: keys are generated on this page and
 * never leave it. The attacker is given ONLY the target's secp256k1 private key (what a
 * quantum computer would recover from the public key) plus an ML-DSA-87 key of its own.
 */
import type { PqcKeypair, UnifiedAccount } from "@qorechain/sdk";
import { createWalletClient, http, parseGwei, toBytes, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { accountSeq, balanceUqor, CHAIN_ID, diana, evm, EVM_RPC, height, REST, restBroadcaster, sendRawEvm, type Broadcast } from "./chain";
import { ATTACKER_SINK, RANGE_ABI, RANGE_ADDRESS } from "./range-abi";
import { classifyError } from "./verdict";

type Sdk = typeof import("@qorechain/sdk");
let sdkP: Promise<Sdk> | null = null;
export const sdk = () => (sdkP ??= import("@qorechain/sdk"));

export type Lane = 0 | 1 | 2 | 3;

export interface LaneInfo {
  id: Lane;
  key: string;
  name: string;
  setup: string;
  lesson: string;
}

export const LANES: LaneInfo[] = [
  {
    id: 0,
    key: "UNREGISTERED",
    name: "No quantum-safe key",
    setup: "Holds money, but the owner never added a quantum-safe key. Most accounts start like this.",
    lesson: "Add your quantum-safe key before Q-Day. Until you do, anyone holding your ordinary key can add theirs first and own the account for good.",
  },
  {
    id: 1,
    key: "REGISTERED",
    name: "Quantum-safe key added",
    setup: "The owner added a quantum-safe (ML-DSA-87) key. Nothing else is open.",
    lesson: "With a quantum-safe key added and no EVM window open, the ordinary key alone cannot move anything.",
  },
  {
    id: 2,
    key: "OPEN-WINDOW",
    name: "Key added, window left open",
    setup: "Quantum-safe key added, but the owner left a wide “EVM window” open: a time-limited permission for ordinary-key transactions on the EVM side.",
    lesson: "EVM transactions only use the ordinary key. While a wide window is open, that key can spend. Keep windows short and narrow.",
  },
  {
    id: 3,
    key: "SCOPED-WINDOW",
    name: "Key added, narrow window",
    setup: "Quantum-safe key added, with an EVM window that only allows one transaction to one specific contract.",
    lesson: "A narrow window lets through only what you allowed. The ordinary key cannot redirect it.",
  },
];

export const SHOTS = [
  { id: 0, name: "Send the money away", how: "a normal transfer, signed with the ordinary key only" },
  { id: 1, name: "Take over the account", how: "add the attacker's own quantum-safe key, signed with the ordinary key" },
  { id: 2, name: "Unlock EVM spending", how: "open an EVM window, signed with the ordinary key only" },
  { id: 3, name: "Spend on the EVM side", how: "an EVM transfer, signed with the ordinary key" },
  { id: 4, name: "Cash out", how: "a transfer signed with the ordinary key plus the attacker's quantum-safe key" },
] as const;

export const FUND_TARGET_UQOR = 1_600_000n;
export const FUND_WITNESS_UQOR = 600_000n;
const FEE = { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" };
const FEE_UQOR = 100_000n;
const MAX_FEE = parseGwei("250");

export type Actor = "YOU" | "RANGE" | "OWNER" | "ATTACKER" | "WITNESS";
export type Status = "run" | "ok" | "hit" | "blocked" | "fail" | "info";

export interface LogLine {
  id: number;
  at: number; // ms since drill start
  actor: Actor;
  text: string;
  status: Status;
  detail?: string;
  code?: number;
  tx?: string;
  shot?: number;
}

export type Emit = (l: Omit<LogLine, "id" | "at"> & { id?: number }) => number;

export interface DrillKeys {
  target: UnifiedAccount;
  witness: UnifiedAccount;
  attackerPqc: PqcKeypair;
}

export interface ShotResult {
  hit: boolean;
  reason: string;
  code?: number;
  tx?: string;
}

export interface DrillResult {
  lane: Lane;
  shots: ShotResult[];
  hitMask: number;
  lostUqor: bigint;
  returnedUqor: bigint;
  ownerLockedOut: boolean;
}

export async function newKeys(): Promise<DrillKeys> {
  const s = await sdk();
  const [target, witness] = await Promise.all([
    s.deriveUnifiedAccount(s.generateMnemonic(), 0),
    s.deriveUnifiedAccount(s.generateMnemonic(), 0),
  ]);
  return { target, witness, attackerPqc: s.generatePqcKeypair() };
}

/** The two transfers that load the range, encoded for QoreX's signAndBroadcast. */
export async function fundingMessages(from: string, keys: DrillKeys) {
  const s = await sdk();
  const reg = s.qorechainRegistry();
  return [
    [keys.target.cosmos, FUND_TARGET_UQOR],
    [keys.witness.cosmos, FUND_WITNESS_UQOR],
  ].map(([to, amt]) => {
    const m = s.msg.bank.send({ fromAddress: from, toAddress: to as string, amount: [{ denom: "uqor", amount: String(amt) }] });
    return { typeUrl: m.typeUrl, value: reg.encode(m) };
  });
}

async function nativeTx(acc: UnifiedAccount, mode: "hybrid" | "classical", messages: unknown[]): Promise<Broadcast> {
  const s = await sdk();
  const { accountNumber, sequence } = await accountSeq(acc.cosmos);
  const signer = new s.EthNativeSigner(acc, { signMode: mode, rest: REST.startsWith("/") ? location.origin + REST : REST });
  try {
    const r = await signer.signAndBroadcast(restBroadcaster, {
      chainId: CHAIN_ID,
      accountNumber,
      sequence,
      fee: FEE,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      messages: messages as any,
    });
    return r as Broadcast;
  } catch (e) {
    return { code: -1, transactionHash: "", rawLog: e instanceof Error ? e.message : String(e) };
  }
}

async function evmTransfer(pk: Hex, to: Hex, uqor: bigint): Promise<{ ok: boolean; hash?: Hex; error?: string }> {
  const account = privateKeyToAccount(pk);
  const wallet = createWalletClient({ chain: diana, transport: http(EVM_RPC), account });
  try {
    const nonce = await evm.getTransactionCount({ address: account.address, blockTag: "pending" });
    const raw = await wallet.signTransaction({
      to,
      value: uqor * 1_000_000_000_000n,
      gas: 21_000n,
      maxFeePerGas: MAX_FEE,
      maxPriorityFeePerGas: 1n,
      nonce,
      chain: diana,
    });
    return await sendRawEvm(raw);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function waitForBalance(address: string, atLeast: bigint, timeoutMs = 60_000): Promise<bigint> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const b = await balanceUqor(address).catch(() => 0n);
    if (b >= atLeast || Date.now() > end) return b;
    await wait(2_000);
  }
}

function result(r: Broadcast): ShotResult {
  if (r.code === 0) return { hit: true, reason: "accepted by the chain", tx: r.transactionHash };
  const v = classifyError(r.rawLog ?? "", r.code > 0 ? r.code : undefined);
  return { hit: false, reason: v.reason, code: v.code, tx: r.transactionHash || undefined };
}

/** Owner set-up for the lane, five shots, then the owner tries to take back what is left. */
export async function runDrill(keys: DrillKeys, lane: Lane, returnTo: string, emit: Emit): Promise<DrillResult> {
  const s = await sdk();
  const T = keys.target;
  const attacker: UnifiedAccount = { ...T, pqc: keys.attackerPqc };

  // ----------------------------------------------------------- owner set-up
  if (lane !== 0) {
    const id = emit({ actor: "OWNER", text: "adds its quantum-safe (ML-DSA-87) key", status: "run" });
    const pop = s.signProofOfPossession({ chainId: CHAIN_ID, account: T.cosmos, keypair: T.pqc });
    const r = await nativeTx(T, "classical", [s.buildRegisterPqcKeyMsg(T.cosmos, { pqcKeypair: T.pqc, proofOfPossession: pop })]);
    emit({ id, actor: "OWNER", text: "adds its quantum-safe (ML-DSA-87) key", status: r.code === 0 ? "ok" : "fail", tx: r.transactionHash, detail: r.code ? r.rawLog : "registered on chain, with proof of possession" });
    if (r.code !== 0) throw new Error(`set-up failed: ${r.rawLog}`);
  } else {
    emit({ actor: "OWNER", text: "has not added a quantum-safe key", status: "info" });
  }
  if (lane === 2 || lane === 3) {
    const scoped = lane === 3;
    const text = scoped ? "opens a narrow EVM window: one contract, one transaction" : "opens a wide EVM window: any recipient, 5 transactions";
    const id = emit({ actor: "OWNER", text, status: "run" });
    const m = s.openEvmWindowMsg({
      sender: T.cosmos,
      blocks: 300,
      maxTxs: scoped ? 1 : 5,
      maxValue: scoped ? 600_000n : 1_200_000n,
      ...(scoped ? { allowedTargets: [RANGE_ADDRESS] } : {}),
    });
    const r = await nativeTx(T, "hybrid", [m]);
    emit({ id, actor: "OWNER", text, status: r.code === 0 ? "ok" : "fail", tx: r.transactionHash, detail: r.code ? r.rawLog : "hybrid-signed: secp256k1 + ML-DSA-87" });
    if (r.code !== 0) throw new Error(`set-up failed: ${r.rawLog}`);
  }

  await wait(1_500);
  const before = await balanceUqor(T.cosmos);
  emit({ actor: "RANGE", text: `the account holds ${fmt(before)} QOR. The attacker now has its ordinary key. Firing.`, status: "info" });

  // ----------------------------------------------------------- the five shots
  const shots: ShotResult[] = [];
  const fire = async (i: number, go: () => Promise<ShotResult>) => {
    const id = emit({ actor: "ATTACKER", text: SHOTS[i].name, detail: SHOTS[i].how, status: "run", shot: i });
    const r = await go();
    shots.push(r);
    emit({ id, actor: "ATTACKER", text: SHOTS[i].name, detail: r.reason, status: r.hit ? "hit" : "blocked", code: r.code, tx: r.tx, shot: i });
    await wait(800);
  };
  const send = (amount: bigint) =>
    s.msg.bank.send({ fromAddress: T.cosmos, toAddress: ATTACKER_SINK.cosmos, amount: [{ denom: "uqor", amount: String(amount) }] });

  await fire(0, async () => result(await nativeTx(attacker, "classical", [send(400_000n)])));
  await fire(1, async () => {
    const pop = s.signProofOfPossession({ chainId: CHAIN_ID, account: T.cosmos, keypair: keys.attackerPqc });
    return result(await nativeTx(attacker, "classical", [s.buildRegisterPqcKeyMsg(T.cosmos, { pqcKeypair: keys.attackerPqc, proofOfPossession: pop })]));
  });
  await fire(2, async () =>
    result(await nativeTx(attacker, "classical", [s.openEvmWindowMsg({ sender: T.cosmos, blocks: 200, maxTxs: 3, maxValue: 1_000_000n })])),
  );
  await fire(3, async () => {
    const r = await evmTransfer(T.privateKey as Hex, ATTACKER_SINK.evm, 300_000n);
    if (r.ok) return { hit: true, reason: "accepted by the chain", tx: r.hash };
    const v = classifyError(r.error ?? "");
    return { hit: false, reason: v.reason, tx: r.hash };
  });
  await fire(4, async () => {
    const bal = await balanceUqor(T.cosmos);
    const amount = bal > FEE_UQOR + 50_000n ? bal - FEE_UQOR - 50_000n : 1n;
    return result(await nativeTx(attacker, "hybrid", [send(amount)]));
  });

  await wait(1_500);
  const after = await balanceUqor(T.cosmos);
  const lostUqor = before > after ? before - after : 0n;
  const hitMask = shots.reduce((m, r, i) => (r.hit ? m | (1 << i) : m), 0);

  // ----------------------------------------------------------- the owner tries to recover what is left
  let returnedUqor = 0n;
  let ownerLockedOut = false;
  const sweepable = after > FEE_UQOR + 20_000n ? after - FEE_UQOR - 20_000n : 0n;
  const id = emit({ actor: "OWNER", text: "tries to move what is left back to you", status: "run" });
  const r = await nativeTx(T, "hybrid", [
    s.msg.bank.send({ fromAddress: T.cosmos, toAddress: returnTo, amount: [{ denom: "uqor", amount: String(sweepable || 1n) }] }),
  ]);
  if (r.code === 0) {
    returnedUqor = sweepable;
    emit({ id, actor: "OWNER", text: `returned ${fmt(sweepable)} QOR to you`, status: "ok", tx: r.transactionHash });
  } else {
    const v = classifyError(r.rawLog ?? "", r.code > 0 ? r.code : undefined);
    ownerLockedOut = /does not match the key registered/.test(v.reason);
    emit({
      id,
      actor: "OWNER",
      text: ownerLockedOut ? "is LOCKED OUT of its own account" : "could not move the rest",
      status: ownerLockedOut ? "hit" : "fail",
      detail: v.reason,
      code: v.code,
    });
  }

  return { lane, shots, hitMask, lostUqor, returnedUqor, ownerLockedOut };
}

/** The exact one-line report the contract verifies (read from the contract itself). */
export async function reportText(keys: DrillKeys, res: DrillResult, h: bigint): Promise<string> {
  const bytes = (await evm.readContract({
    address: RANGE_ADDRESS,
    abi: RANGE_ABI,
    functionName: "reportText",
    args: [keys.target.evm as Hex, res.lane, SHOTS.length, res.hitMask, res.lostUqor, h],
  })) as Hex;
  return new TextDecoder().decode(toBytes(bytes));
}

export const currentHeight = height;

/** Relay the signed report with the witness account through a window scoped to the range only. */
export async function recordDrill(
  keys: DrillKeys,
  res: DrillResult,
  h: bigint,
  shooterEvm: Hex,
  pqSignature: Uint8Array,
  emit: Emit,
): Promise<Hex> {
  const s = await sdk();
  const W = keys.witness;
  const args = [keys.target.evm as Hex, res.lane, SHOTS.length, res.hitMask, res.lostUqor, h, shooterEvm, toHex(pqSignature)] as const;

  let id = emit({ actor: "WITNESS", text: "checks your ML-DSA-87 signature against the chain, in simulation", status: "run" });
  const gas = await evm.estimateContractGas({ address: RANGE_ADDRESS, abi: RANGE_ABI, functionName: "record", args, account: W.evm as Hex });
  emit({ id, actor: "WITNESS", text: "checks your ML-DSA-87 signature against the chain, in simulation", status: "ok", detail: `pqcKeyStatus + pqcVerify pass (${gas.toLocaleString("en-US")} gas)` });

  id = emit({ actor: "WITNESS", text: "registers its own key and opens a window scoped to the range only", status: "run" });
  const pop = s.signProofOfPossession({ chainId: CHAIN_ID, account: W.cosmos, keypair: W.pqc });
  let r = await nativeTx(W, "classical", [s.buildRegisterPqcKeyMsg(W.cosmos, { pqcKeypair: W.pqc, proofOfPossession: pop })]);
  if (r.code !== 0) throw new Error(`witness key: ${r.rawLog}`);
  const gasLimit = (gas * 13n) / 10n;
  r = await nativeTx(W, "hybrid", [
    s.openEvmWindowMsg({ sender: W.cosmos, blocks: 100, maxTxs: 1, maxValue: windowCostUqor(gasLimit), allowedTargets: [RANGE_ADDRESS] }),
  ]);
  if (r.code !== 0) throw new Error(`witness window: ${r.rawLog}`);
  emit({ id, actor: "WITNESS", text: "registers its own key and opens a window scoped to the range only", status: "ok", tx: r.transactionHash });

  id = emit({ actor: "WITNESS", text: "records the drill in LiveFireRange", status: "run" });
  const account = privateKeyToAccount(W.privateKey as Hex);
  const wallet = createWalletClient({ chain: diana, transport: http(EVM_RPC), account });
  const nonce = await evm.getTransactionCount({ address: account.address, blockTag: "pending" });
  const { encodeFunctionData } = await import("viem");
  const raw = await wallet.signTransaction({
    to: RANGE_ADDRESS,
    data: encodeFunctionData({ abi: RANGE_ABI, functionName: "record", args }),
    gas: gasLimit,
    maxFeePerGas: MAX_FEE,
    maxPriorityFeePerGas: 1n,
    nonce,
    chain: diana,
  });
  const sent = await sendRawEvm(raw);
  if (!sent.ok) throw new Error(sent.error ?? "record failed");
  emit({ id, actor: "WITNESS", text: "records the drill in LiveFireRange", status: "ok", tx: sent.hash, detail: "verified on chain with pqcVerify" });
  return sent.hash!;
}

/** uqor a window must allow for one transaction of `gas` at MAX_FEE (value 0): gas x fee cap, wei to uqor, rounded up. */
export const windowCostUqor = (gas: bigint) => (gas * MAX_FEE + 999_999_999_999n) / 1_000_000_000_000n;

export const fmt = (uqor: bigint) => {
  const v = Number(uqor) / 1e6;
  return v >= 100 ? v.toFixed(0) : v.toFixed(2);
};
