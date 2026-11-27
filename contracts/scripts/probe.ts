/**
 * probe.ts - verify, on qorechain-diana, what an attacker holding ONLY an account's
 * classical (secp256k1) key can and cannot do, in four set-ups. Real transactions.
 */
import { StargateClient } from "@cosmjs/stargate";
import {
  EthNativeSigner, buildRegisterPqcKeyMsg, deriveUnifiedAccount, generateMnemonic, generatePqcKeypair,
  getNetwork, msg, openEvmWindowMsg, signProofOfPossession, type UnifiedAccount,
} from "@qorechain/sdk";
import { createPublicClient, createWalletClient, defineChain, http, parseEther, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const net = getNetwork("testnet");
const REST = net.endpoints.rest, RPC = net.endpoints.rpc, EVM = "https://evm-testnet.qore.host";
const diana = defineChain({ id: 9800, name: "diana", nativeCurrency: { name: "QOR", symbol: "QOR", decimals: 18 }, rpcUrls: { default: { http: [EVM] } } });
const pub = createPublicClient({ chain: diana, transport: http(EVM) });
const FEE = { amount: [{ denom: "uqor", amount: "100000" }], gas: "800000" };

async function seq(addr: string) {
  const r = await fetch(`${REST}/cosmos/auth/v1beta1/accounts/${addr}`);
  if (!r.ok) return { accountNumber: 0n, sequence: 0n };
  const b = (await r.json()) as any; const a = b.account?.base_account ?? b.account ?? {};
  return { accountNumber: BigInt(a.account_number ?? 0), sequence: BigInt(a.sequence ?? 0) };
}
async function tx(acc: UnifiedAccount, mode: "hybrid" | "classical", messages: any[]) {
  const { accountNumber, sequence } = await seq(acc.cosmos);
  const signer = new EthNativeSigner(acc, { signMode: mode, rest: REST });
  const t = await StargateClient.connect(RPC);
  try {
    const r = await signer.signAndBroadcast(t, { chainId: net.chainId, accountNumber, sequence, fee: FEE, messages });
    return { ok: r.code === 0, code: r.code, hash: r.transactionHash, log: (r.rawLog ?? "").slice(0, 160) };
  } catch (e: any) { return { ok: false, code: -1, hash: "", log: String(e?.message ?? e).slice(0, 220) }; }
  finally { t.disconnect(); }
}
const send = (from: UnifiedAccount, to: string, uqor: string) => msg.bank.send({ fromAddress: from.cosmos, toAddress: to, amount: [{ denom: "uqor", amount: uqor }] });
async function evmSend(pk: string, to: string, qor: string) {
  try {
    const w = createWalletClient({ chain: diana, transport: http(EVM), account: privateKeyToAccount(pk as Hex) });
    const h = await w.sendTransaction({ to: to as Hex, value: parseEther(qor), gas: 21000n, maxFeePerGas: 250_000_000_000n, maxPriorityFeePerGas: 1n });
    const rc = await pub.waitForTransactionReceipt({ hash: h, timeout: 60_000 });
    return { ok: rc.status === "success", code: 0, hash: h, log: rc.status };
  } catch (e: any) { return { ok: false, code: -1, hash: "", log: String(e?.shortMessage ?? e?.message ?? e).slice(0, 220) }; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const show = (name: string, r: any) => console.log(`  ${r.ok ? "HIT    " : "BLOCKED"} ${name.padEnd(34)} code=${r.code} ${r.hash ? r.hash.slice(0, 14) : ""} ${r.ok ? "" : r.log}`);

async function newTarget(funder: UnifiedAccount, uqor: string) {
  const t = await deriveUnifiedAccount(generateMnemonic(), 0);
  const f = await tx(funder, "hybrid", [send(funder, t.cosmos, uqor)]);
  if (!f.ok) throw new Error("funding failed " + f.log);
  await sleep(6000);
  return t;
}
async function registerOwn(acc: UnifiedAccount) {
  const pop = signProofOfPossession({ chainId: net.chainId, account: acc.cosmos, keypair: acc.pqc });
  return tx(acc, "classical", [buildRegisterPqcKeyMsg(acc.cosmos, { pqcKeypair: acc.pqc, proofOfPossession: pop })]);
}

async function main() {
  const funder = await deriveUnifiedAccount(process.env.FUNDER_MNEMONIC!, 0);
  const attackerSink = await deriveUnifiedAccount(generateMnemonic(), 0); // where stolen funds would go
  const which = process.argv[2] ?? "all";

  if (which === "all" || which === "A") {
    console.log("\nA. target never registered a post-quantum key");
    const T = await newTarget(funder, "1500000");
    const attacker: UnifiedAccount = { ...T, pqc: generatePqcKeypair() }; // same classical key, attacker's own ML-DSA key
    show("classical send (no PQ key)", await tx(attacker, "classical", [send(T, attackerSink.cosmos, "500000")]));
    await sleep(5000);
    const pop = signProofOfPossession({ chainId: net.chainId, account: T.cosmos, keypair: attacker.pqc });
    show("register attacker's ML-DSA key", await tx(attacker, "classical", [buildRegisterPqcKeyMsg(T.cosmos, { pqcKeypair: attacker.pqc, proofOfPossession: pop })]));
    await sleep(6000);
    show("owner's own hybrid send afterwards", await tx(T, "hybrid", [send(T, funder.cosmos, "100000")]));
    await sleep(5000);
    show("attacker hybrid send (takeover)", await tx(attacker, "hybrid", [send(T, attackerSink.cosmos, "800000")]));
  }
  if (which === "all" || which === "B") {
    console.log("\nB. target registered its ML-DSA key, no EVM window");
    const T = await newTarget(funder, "1500000");
    show("owner registers own key", await registerOwn(T)); await sleep(6000);
    const attacker: UnifiedAccount = { ...T, pqc: generatePqcKeypair() };
    show("classical send", await tx(attacker, "classical", [send(T, attackerSink.cosmos, "500000")])); await sleep(4000);
    const pop = signProofOfPossession({ chainId: net.chainId, account: T.cosmos, keypair: attacker.pqc });
    show("re-register attacker key", await tx(attacker, "classical", [buildRegisterPqcKeyMsg(T.cosmos, { pqcKeypair: attacker.pqc, proofOfPossession: pop })])); await sleep(4000);
    show("open EVM window classically", await tx(attacker, "classical", [openEvmWindowMsg({ sender: T.cosmos, blocks: 100, maxTxs: 3, maxValue: 1_000_000n })])); await sleep(4000);
    show("EVM transfer without window", await evmSend(T.privateKey, attackerSink.evm, "0.3"));
  }
  if (which === "all" || which === "C") {
    console.log("\nC. registered, owner left a wide EVM window open");
    const T = await newTarget(funder, "1500000");
    show("owner registers own key", await registerOwn(T)); await sleep(6000);
    show("owner opens wide window (hybrid)", await tx(T, "hybrid", [openEvmWindowMsg({ sender: T.cosmos, blocks: 300, maxTxs: 5, maxValue: 1_200_000n })])); await sleep(6000);
    show("EVM transfer through window", await evmSend(T.privateKey, attackerSink.evm, "0.3"));
  }
  if (which === "all" || which === "D") {
    console.log("\nD. registered, owner opened a SCOPED window (one contract, 1 tx)");
    const T = await newTarget(funder, "1500000");
    show("owner registers own key", await registerOwn(T)); await sleep(6000);
    show("owner opens scoped window", await tx(T, "hybrid", [openEvmWindowMsg({ sender: T.cosmos, blocks: 300, maxTxs: 1, maxValue: 600_000n, allowedTargets: ["0xFeD2f625B8a24f70BD9C96BfAaefAF98aAbacb70"] })])); await sleep(6000);
    show("EVM transfer to attacker", await evmSend(T.privateKey, attackerSink.evm, "0.3"));
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
