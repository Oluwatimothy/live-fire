import { CHAIN_ID } from "./chain";

interface SignArbitraryResult {
  signatureType?: string;
  pq?: { algorithmId: number; signature: string };
  signature?: string;
}

interface QorexNative {
  capabilities?: string[];
  enable(chainId: string): Promise<void>;
  getKey(chainId: string): Promise<{ bech32Address: string; name?: string }>;
  signAndBroadcast(req: {
    chainId: string;
    messages: { typeUrl: string; value: Uint8Array }[];
    memo?: string;
    gasLimit?: number;
  }): Promise<{ txHash: string; code: number; shield?: string; rawLog?: string }>;
  signArbitrary(chainId: string, signer: string, data: string): Promise<SignArbitraryResult>;
}

declare global {
  interface Window {
    qorex?: { native?: QorexNative };
  }
}

const q = () => {
  const n = window.qorex?.native;
  if (!n) throw new Error("QoreX is not installed in this browser.");
  return n;
};

export async function connect(): Promise<{ address: string; name?: string }> {
  const n = q();
  if (n.capabilities && !n.capabilities.includes("signAndBroadcast")) throw new Error("Please update QoreX: this build cannot send transactions.");
  try {
    await n.enable(CHAIN_ID);
    const k = await n.getKey(CHAIN_ID);
    return { address: k.bech32Address, name: k.name };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/does not match|active network|vladi/i.test(m)) {
      throw new Error("QoreX is on mainnet. Switch it to testnet: click the version number at the bottom of QoreX 7 times, then “Switch to testnet (diana)”.");
    }
    throw e;
  }
}

export async function fund(messages: { typeUrl: string; value: Uint8Array }[]) {
  return q().signAndBroadcast({ chainId: CHAIN_ID, messages, memo: "Live Fire: load the range", gasLimit: 400_000 });
}

/** QoreSign message-signing-v1: returns the ML-DSA-87 half (4,627 bytes). */
export async function signReport(address: string, text: string): Promise<Uint8Array> {
  const r = await q().signArbitrary(CHAIN_ID, address, text);
  const b64 = r.pq?.signature;
  if (!b64) throw new Error("QoreX returned no ML-DSA-87 signature. Please update QoreX.");
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  if (out.length !== 4627) throw new Error(`Unexpected ML-DSA-87 signature length ${out.length}.`);
  return out;
}

export const hasQorex = () => typeof window !== "undefined" && !!window.qorex?.native;
