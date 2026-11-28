import { afterEach, describe, expect, it, vi } from "vitest";

// chain.ts builds a viem client at import time; nothing here touches the network.
const { accountSeq, balanceUqor, getJson, height, sendRawEvm, txUrl } = await import("./chain");

afterEach(() => vi.unstubAllGlobals());
const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

describe("reading accounts over REST", () => {
  it("reads the height as a bigint and the QOR balance by denom", async () => {
    const urls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        urls.push(url);
        return url.includes("blocks/latest") ? ok({ block: { header: { height: "10912345" } } }) : ok({ balance: { denom: "uqor", amount: "1600000" } });
      }),
    );
    expect(await height()).toBe(10_912_345n);
    expect(await balanceUqor("qor1target")).toBe(1_600_000n);
    expect(urls[1]).toBe("/lcd/cosmos/bank/v1beta1/balances/qor1target/by_denom?denom=uqor");
  });

  it("treats an account with no balance entry as empty", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ok({})));
    expect(await balanceUqor("qor1fresh")).toBe(0n);
  });

  it("names the path when REST answers with an error", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) })));
    await expect(getJson("/x")).rejects.toThrow("/x: HTTP 503");
  });

  it("reads account number and sequence from both account shapes, and zero for a new account", async () => {
    const answers = [
      ok({ account: { "@type": "/cosmos.evm.types.v1.EthAccount", base_account: { account_number: "4321", sequence: "7" } } }),
      ok({ account: { "@type": "/cosmos.auth.v1beta1.BaseAccount", account_number: "99", sequence: "0" } }),
      { ok: false, status: 404, json: async () => ({}) },
    ];
    let i = 0;
    vi.stubGlobal("fetch", vi.fn(async () => answers[i++]));
    expect(await accountSeq("a")).toEqual({ accountNumber: 4321n, sequence: 7n });
    expect(await accountSeq("b")).toEqual({ accountNumber: 99n, sequence: 0n });
    expect(await accountSeq("c")).toEqual({ accountNumber: 0n, sequence: 0n }); // not on chain yet
  });
});

describe("EVM shots", () => {
  it("keeps the node's own refusal text, so the log shows why a shot was blocked", async () => {
    const f = vi.fn(async (_url: string, _init?: RequestInit) => ok({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: "evm window required: account has a registered PQC key" } }));
    vi.stubGlobal("fetch", f);
    expect(await sendRawEvm("0x02f8")).toEqual({ ok: false, error: "evm window required: account has a registered PQC key" });
    const body = JSON.parse(String(f.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ method: "eth_sendRawTransaction", params: ["0x02f8"] });
  });

  it("links EVM hashes as they are and native hashes upper-cased", () => {
    expect(txUrl("0xabc")).toBe("https://explore.qore.network/tx/0xabc");
    expect(txUrl("abc")).toBe("https://explore.qore.network/tx/ABC");
  });
});
