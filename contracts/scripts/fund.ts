// fund.ts <qor1 address> <uqor> - send test QOR from the account in FUNDER_MNEMONIC (hybrid-signed).
import { StargateClient } from "@cosmjs/stargate";
import { EthNativeSigner, deriveUnifiedAccount, getNetwork, msg } from "@qorechain/sdk";
const net = getNetwork("testnet");
const f = await deriveUnifiedAccount(process.env.FUNDER_MNEMONIC!, 0);
const r = await fetch(`${net.endpoints.rest}/cosmos/auth/v1beta1/accounts/${f.cosmos}`);
const a = ((await r.json()) as any).account; const b = a.base_account ?? a;
const t = await StargateClient.connect(net.endpoints.rpc);
const res = await new EthNativeSigner(f, { signMode: "hybrid", rest: net.endpoints.rest }).signAndBroadcast(t, {
  chainId: net.chainId, accountNumber: BigInt(b.account_number), sequence: BigInt(b.sequence),
  fee: { amount: [{ denom: "uqor", amount: "100000" }], gas: "400000" },
  messages: [msg.bank.send({ fromAddress: f.cosmos, toAddress: process.argv[2], amount: [{ denom: "uqor", amount: process.argv[3] }] })],
});
console.log("funded", res.code, res.transactionHash); t.disconnect();
