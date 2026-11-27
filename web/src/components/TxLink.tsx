import { useEffect, useState } from "react";
import { nativeHash, txUrl } from "../lib/chain";

/** A link to the explorer that works for native and EVM transactions alike. */
export function TxLink({ hash, label, className = "mono" }: { hash: string; label?: string; className?: string }) {
  const [h, setH] = useState(hash.startsWith("0x") ? "" : hash);
  useEffect(() => {
    let live = true;
    void nativeHash(hash).then((x) => live && setH(x));
    return () => {
      live = false;
    };
  }, [hash]);
  const text = label ?? `${hash.slice(0, hash.startsWith("0x") ? 7 : 5)}…${hash.slice(-4)}`;
  return h ? (
    <a className={className} href={txUrl(h)} target="_blank" rel="noreferrer" title={h}>
      {text}
    </a>
  ) : (
    <span className={className} title="finding it in the explorer">{text}</span>
  );
}
