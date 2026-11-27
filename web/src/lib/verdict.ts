/**
 * Turn what QoreChain says about a transaction into one short, honest line.
 * Pure: no I/O, so it is unit-tested against the exact strings the chain returned
 * on qorechain-diana (see web/src/lib/verdict.test.ts).
 */

export interface Verdict {
  /** The chain accepted the attacker's transaction. */
  hit: boolean;
  /** Short label for the log, e.g. "hybrid signature required". */
  reason: string;
  /** Chain error code, if any. */
  code?: number;
  codespace?: string;
}

const RULES: { test: RegExp; reason: string }[] = [
  { test: /no PQC key and classical fallback is disabled|classical fallback not allowed/i, reason: "no quantum-safe key yet, and the chain refuses ordinary-key-only transfers" },
  { test: /must include the hybrid signature extension|hybrid mode: required/i, reason: "a quantum-safe key is registered, so every transaction needs its ML-DSA-87 signature" },
  { test: /register and migrate need its hybrid signature|PQC key maintenance/i, reason: "a quantum-safe key is already registered; replacing it needs that key" },
  { test: /hybrid PQC signature verification failed|PQC signature verification failed/i, reason: "the ML-DSA-87 signature does not match the key registered on chain" },
  { test: /does not list .* as an allowed recipient/i, reason: "the EVM window is narrow and does not allow this recipient" },
  { test: /window exhausted|no (open |live )?(EVM )?(authori[sz]ation )?window|window (is )?(closed|expired)|does not admit this transaction/i, reason: "no EVM window admits this transaction" },
  { test: /insufficient funds|insufficient fee|spendable balance/i, reason: "not enough funds left" },
];

export function classifyError(raw: string, code?: number, codespace?: string): Verdict {
  const msg = raw ?? "";
  // The scoped-recipient rule is more specific than the generic window rule; RULES order handles that.
  const m = /code (\d+)(?: \(codespace: (\w+)\))?/.exec(msg);
  const c = code ?? (m ? Number(m[1]) : undefined);
  const cs = codespace ?? m?.[2];
  for (const r of RULES) if (r.test.test(msg)) return { hit: false, reason: r.reason, code: c, codespace: cs };
  return {
    hit: false,
    reason: shorten(msg) || "refused",
    code: c,
    codespace: cs,
  };
}

export function parseCode(raw: string): { code?: number; codespace?: string } {
  const m = /code (\d+)(?: \(codespace: (\w+)\))?/.exec(raw);
  return m ? { code: Number(m[1]), codespace: m[2] } : {};
}

function shorten(s: string): string {
  const t = s.replace(/\s+/g, " ").replace(/\[[^\]]*errors\.go:\d+\]/g, "").trim();
  return t.length > 140 ? `${t.slice(0, 137)}…` : t;
}

/** Popcount of a hit mask. */
export const hits = (mask: number) => {
  let c = 0;
  for (let x = mask; x; x &= x - 1) c++;
  return c;
};
