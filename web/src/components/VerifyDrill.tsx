import { useState } from "react";
import type { Hex } from "viem";
import { verifyDrillInBrowser, type VerifiedDrill } from "../lib/chain";

/** "Verify here": re-check one recorded drill's ML-DSA-87 signature in this browser. */
export function VerifyDrill({ hash }: { hash: string }) {
  const [state, setState] = useState<"idle" | "busy" | VerifiedDrill | Error>("idle");
  const run = async () => {
    setState("busy");
    try {
      setState(await verifyDrillInBrowser(hash as Hex));
    } catch (e) {
      setState(e instanceof Error ? e : new Error(String(e)));
    }
  };
  if (state === "idle" || state === "busy")
    return (
      <button className="vbtn" onClick={run} disabled={state === "busy"} title="Fetch the signature and the shooter's key from the chain and verify ML-DSA-87 here">
        {state === "busy" ? "Verifying…" : "Verify here"}
      </button>
    );
  if (state instanceof Error) return <span className="red vres" title={state.message}>Could not check</span>;
  return (
    <span className={`vres ${state.valid ? "ice" : "red"}`} title={`${state.report}\nkey ${state.keyFingerprint} · ${state.possessionProven ? "possession proven" : "no possession proof"}`}>
      {state.valid ? "✓ valid" : "✗ invalid"} · {state.signatureBytes.toLocaleString("en-US")} B · {state.ms.toFixed(0)} ms
    </span>
  );
}
