import { afterEach, describe, expect, it, vi } from "vitest";
import { connect, fund, hasQorex, signReport } from "./qorex";

afterEach(() => vi.unstubAllGlobals());
const withQorex = (native: unknown) => vi.stubGlobal("window", { qorex: native ? { native } : undefined });
const ME = "qor1n4vnwzvdkaw898ntcpf9fpxclkenp9n4tfnh55";
const b64 = (n: number) => btoa(String.fromCharCode(...Array.from({ length: n }, (_, i) => i % 256)));

describe("QoreX: connecting", () => {
  it("knows when QoreX is there", () => {
    withQorex(undefined);
    expect(hasQorex()).toBe(false);
    withQorex({});
    expect(hasQorex()).toBe(true);
  });

  it("says plainly when QoreX is missing or too old", async () => {
    withQorex(undefined);
    await expect(connect()).rejects.toThrow("QoreX is not installed in this browser.");
    withQorex({ capabilities: ["signArbitrary"] });
    await expect(connect()).rejects.toThrow(/Please update QoreX/);
  });

  it("enables testnet and returns the shooter's address", async () => {
    const enable = vi.fn(async () => {});
    withQorex({ enable, getKey: async () => ({ bech32Address: ME, name: "Tim" }) });
    expect(await connect()).toEqual({ address: ME, name: "Tim" });
    expect(enable).toHaveBeenCalledWith("qorechain-diana");
  });

  it("explains the testnet switch when QoreX is on mainnet, and passes other errors through", async () => {
    withQorex({ enable: async () => { throw new Error("chainId does not match active network"); } });
    await expect(connect()).rejects.toThrow(/version number at the bottom of QoreX 7 times/);
    withQorex({ enable: async () => { throw new Error("Request rejected"); } });
    await expect(connect()).rejects.toThrow("Request rejected");
  });
});

describe("QoreX: loading the range and signing the report", () => {
  it("funds with one transaction, labelled, on testnet", async () => {
    const signAndBroadcast = vi.fn(async () => ({ txHash: "AB", code: 0 }));
    withQorex({ signAndBroadcast });
    const msgs = [{ typeUrl: "/cosmos.bank.v1beta1.MsgSend", value: new Uint8Array([1]) }];
    await fund(msgs);
    expect(signAndBroadcast).toHaveBeenCalledWith({ chainId: "qorechain-diana", messages: msgs, memo: "Live Fire: load the range", gasLimit: 400_000 });
  });

  it("decodes the ML-DSA-87 half of the signature, byte for byte", async () => {
    const signArbitrary = vi.fn(async () => ({ signatureType: "hybrid", pq: { algorithmId: 1, signature: b64(4627) } }));
    withQorex({ signArbitrary });
    const sig = await signReport(ME, "live-fire/v1 report");
    expect(sig).toHaveLength(4627);
    expect(sig[0]).toBe(0);
    expect(sig[300]).toBe(300 % 256);
    expect(signArbitrary).toHaveBeenCalledWith("qorechain-diana", ME, "live-fire/v1 report");
  });

  it("refuses a classical-only answer or a signature of the wrong size", async () => {
    withQorex({ signArbitrary: async () => ({ signature: "AAAA" }) });
    await expect(signReport(ME, "x")).rejects.toThrow(/no ML-DSA-87 signature/);
    withQorex({ signArbitrary: async () => ({ pq: { algorithmId: 1, signature: b64(2420) } }) });
    await expect(signReport(ME, "x")).rejects.toThrow("Unexpected ML-DSA-87 signature length 2420.");
  });
});
