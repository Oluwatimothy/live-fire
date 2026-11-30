import { useCallback, useEffect, useRef, useState } from "react";
import { addrUrl, readDrills, readStats, type DrillEvent, type RangeStats } from "./lib/chain";
import {
  currentHeight,
  fmt,
  FUND_TARGET_UQOR,
  FUND_WITNESS_UQOR,
  fundingMessages,
  LANES,
  newKeys,
  recordDrill,
  reportText,
  runDrill,
  SHOTS,
  waitForBalance,
  sdk,
  type DrillKeys,
  type DrillResult,
  type Emit,
  type Lane,
  type LogLine,
} from "./lib/drill";
import { connect, fund, hasQorex, signReport } from "./lib/qorex";
import { hits } from "./lib/verdict";
import { RANGE_ADDRESS } from "./lib/range-abi";
import { Target } from "./components/Target";
import { TxLink } from "./components/TxLink";
import { VerifyDrill } from "./components/VerifyDrill";

type Phase = "idle" | "loading" | "firing" | "done" | "signing" | "recorded" | "error";

const VERDICTS: Record<number, (r: DrillResult) => { head: string; tone: "hit" | "safe" }> = {
  0: (r) => (r.ownerLockedOut ? { head: "Account taken.", tone: "hit" } : r.hitMask ? { head: "Breached.", tone: "hit" } : { head: "Held.", tone: "safe" }),
  1: (r) => (r.hitMask ? { head: "Breached.", tone: "hit" } : { head: "Untouched.", tone: "safe" }),
  2: (r) => (r.hitMask ? { head: "Drained through the window.", tone: "hit" } : { head: "Held.", tone: "safe" }),
  3: (r) => (r.hitMask ? { head: "Breached.", tone: "hit" } : { head: "Held. The window only opened one door.", tone: "safe" }),
};

const short = (s: string, n = 6) => (s.length > 2 * n + 3 ? `${s.slice(0, n + (s.startsWith("0x") ? 2 : 0))}…${s.slice(-4)}` : s);
const clock = (ms: number) => `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}.${Math.floor((ms % 1000) / 100)}`;

export function App(): JSX.Element {
  const [wallet, setWallet] = useState<string | null>(null);
  const [lane, setLane] = useState<Lane>(0);
  const [phase, setPhase] = useState<Phase>("idle");
  const [lines, setLines] = useState<LogLine[]>([]);
  const [keys, setKeys] = useState<DrillKeys | null>(null);
  const [res, setRes] = useState<DrillResult | null>(null);
  const [recordTx, setRecordTx] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [stats, setStats] = useState<RangeStats | null>(null);
  const [drills, setDrills] = useState<DrillEvent[] | null>(null);
  const [now, setNow] = useState(0);
  const start = useRef(0);
  const nextId = useRef(1);
  const logEnd = useRef<HTMLOListElement>(null);

  const loadRange = useCallback(async () => {
    try {
      const [s, d] = await Promise.all([readStats(), readDrills(10)]);
      setStats(s);
      setDrills(d);
    } catch {
      /* the range still works without its history */
    }
  }, []);

  useEffect(() => {
    void loadRange();
    const t = setInterval(loadRange, 45_000);
    void sdk(); // warm the SDK while the visitor reads
    return () => clearInterval(t);
  }, [loadRange]);

  useEffect(() => {
    if (phase !== "firing" && phase !== "loading") return;
    const t = setInterval(() => setNow(Date.now() - start.current), 100);
    return () => clearInterval(t);
  }, [phase]);

  useEffect(() => {
    logEnd.current?.lastElementChild?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [lines]);

  const emit: Emit = useCallback((l) => {
    if (l.id) {
      setLines((xs) => xs.map((x) => (x.id === l.id ? { ...x, ...l, id: x.id, at: x.at } : x)));
      return l.id;
    }
    const id = nextId.current++;
    setLines((xs) => [...xs, { ...l, id, at: Date.now() - start.current }]);
    return id;
  }, []);

  async function doConnect() {
    setErr(null);
    try {
      setWallet((await connect()).address);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }

  async function fire() {
    if (!wallet) return doConnect();
    setErr(null);
    setRes(null);
    setRecordTx(null);
    setLines([]);
    nextId.current = 1;
    start.current = Date.now();
    setPhase("loading");
    document.getElementById("console")?.scrollIntoView({ behavior: "smooth", block: "start" });
    try {
      let id = emit({ actor: "RANGE", text: "builds a fresh target and a witness, in this browser", status: "run" });
      const k = await newKeys();
      setKeys(k);
      emit({ id, actor: "RANGE", text: "builds a fresh target and a witness, in this browser", status: "ok", detail: `target ${k.target.cosmos}` });

      id = emit({ actor: "YOU", text: `load the range: ${fmt(FUND_TARGET_UQOR + FUND_WITNESS_UQOR)} QOR from QoreX`, status: "run", detail: "approve in QoreX" });
      const f = await fund(await fundingMessages(wallet, k));
      if (f.code !== 0) throw new Error(f.rawLog || `QoreX transfer refused (code ${f.code})`);
      emit({ id, actor: "YOU", text: `load the range: ${fmt(FUND_TARGET_UQOR + FUND_WITNESS_UQOR)} QOR from QoreX`, status: "ok", tx: f.txHash, detail: f.shield === "shielded" ? "hybrid-signed by QoreX: secp256k1 + ML-DSA-87" : f.shield });
      await waitForBalance(k.target.cosmos, FUND_TARGET_UQOR);

      setPhase("firing");
      const r = await runDrill(k, lane, wallet, emit);
      setRes(r);
      setPhase("done");
      setTimeout(() => document.getElementById("score")?.scrollIntoView({ behavior: "smooth", block: "center" }), 300);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setErr(/4001|rejected|declined/i.test(m) ? "You declined in QoreX. Nothing was sent." : m);
      setPhase("error");
    }
  }

  async function record() {
    if (!keys || !res || !wallet) return;
    setErr(null);
    setPhase("signing");
    try {
      const h = await currentHeight();
      const text = await reportText(keys, res, h);
      const id = emit({ actor: "YOU", text: "sign the report with your ML-DSA-87 key", status: "run", detail: text });
      const sig = await signReport(wallet, text);
      emit({ id, actor: "YOU", text: "sign the report with your ML-DSA-87 key", status: "ok", detail: text });
      const { qorToEvm } = await sdk();
      const tx = await recordDrill(keys, res, h, qorToEvm(wallet) as `0x${string}`, sig, emit);
      setRecordTx(tx);
      setPhase("recorded");
      void loadRange();
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      setErr(/4001|rejected|declined/i.test(m) ? "You declined in QoreX. Nothing was recorded." : m);
      setPhase("done");
    }
  }

  const busy = phase === "loading" || phase === "firing" || phase === "signing";
  const verdict = res ? VERDICTS[res.lane](res) : null;
  const L = LANES[lane];

  return (
    <>
      <header className="bar">
        <a href="#top" className="mark" aria-label="Live Fire, home">
          <span className="mark__dot" aria-hidden="true" />
          LIVE FIRE
          <span className="mark__sub">Q-Day range</span>
        </a>
        <nav className="bar__nav" aria-label="Sections">
          <a href="#range">Range</a>
          <a href="#log">Record</a>
          <a href="#why">Why it works</a>
        </nav>
        <div className="bar__right">
          <span className="chip"><i className="led" />diana testnet</span>
          {wallet ? (
            <span className="chip chip--mono" title={wallet}>{short(wallet, 6)}</span>
          ) : (
            <button className="btn btn--amber" onClick={doConnect} disabled={!hasQorex()} title={hasQorex() ? "" : "QoreX is not installed"}>
              Connect QoreX
            </button>
          )}
        </div>
      </header>

      <main id="top">
        <section className="hero">
          <div className="hero__copy">
            <p className="kicker">QoreChain testnet · a Q-Day drill you can run</p>
            <h1 className="mega">
              What can a <span className="amber">stolen key</span> still do?
            </h1>
            <p className="lede">
              One day, quantum computers will be able to work out the ordinary private key behind any account. Live Fire shows
              what an attacker could do with just that key. It builds a real QoreChain test account, hands the attacker its
              ordinary key, and lets it try five ways to steal. You watch QoreChain block or allow each one, live.
            </p>
            <div className="hero__cta">
              <a href="#range" className="btn btn--amber btn--lg">Choose a lane</a>
              <a href="#why" className="btn btn--ghost btn--lg">What the chain does</a>
            </div>
          </div>
          <dl className="board" aria-label="Range totals, read from the LiveFireRange contract">
            <div className="board__head"><span>Range totals</span><span className="mono">on chain</span></div>
            <div><dt>Drills</dt><dd>{stats ? stats.drills : "–"}</dd></div>
            <div><dt>Shots fired</dt><dd>{stats ? stats.shots : "–"}</dd></div>
            <div><dt>Hits</dt><dd className="amber">{stats ? stats.hits : "–"}</dd></div>
            <div><dt>QOR stolen</dt><dd className="red">{stats ? fmt(stats.lostUqor) : "–"}</dd></div>
          </dl>
        </section>

        <section className="steps" aria-label="How it works">
          <ol>
            <li><b className="mono">1</b><span><strong>Pick how the account is set up.</strong> For example: the owner never added a quantum-safe key.</span></li>
            <li><b className="mono">2</b><span><strong>Live Fire builds it for real</strong> on QoreChain testnet and gives an attacker only its ordinary key.</span></li>
            <li><b className="mono">3</b><span><strong>The attacker tries five thefts.</strong> Each is a real transaction; you see the chain’s answer and why.</span></li>
            <li><b className="mono">→</b><span><strong>The lesson:</strong> add your quantum-safe key before Q-Day, and keep EVM windows narrow.</span></li>
          </ol>
        </section>

        <section className="sec" id="range" aria-labelledby="range-h">
          <div className="sec__head">
            <p className="kicker">01 · Choose a lane</p>
            <h2 className="h2" id="range-h">Four set-ups. One stolen key each.</h2>
            <p className="sub">Each lane is a brand-new test account created in your browser. The only difference is how its owner set it up before the attacker got the ordinary key.</p>
          </div>
          <div className="lanes" role="radiogroup" aria-label="Lane">
            {LANES.map((l) => (
              <button
                key={l.id}
                role="radio"
                aria-checked={lane === l.id}
                className={`lane ${lane === l.id ? "lane--on" : ""}`}
                onClick={() => !busy && setLane(l.id)}
                disabled={busy && lane !== l.id}
              >
                <Target lane={l.id} lines={[]} size={120} idle />
                <span className="lane__key mono">{l.key}</span>
                <span className="lane__name">{l.name}</span>
                <span className="lane__setup">{l.setup}</span>
                {stats && <span className="lane__runs mono">{stats.perLane[l.id]} drill{stats.perLane[l.id] === 1 ? "" : "s"} on record</span>}
              </button>
            ))}
          </div>
          <div className="loadbar">
            <div>
              <p className="loadbar__lane">Lane {lane + 1}: {L.name}</p>
              <p className="sub sub--sm">
                Uses {fmt(FUND_TARGET_UQOR + FUND_WITNESS_UQOR)} test QOR from your QoreX: one hybrid-signed transfer. Whatever the attacker
                does not take is sent back to you.
              </p>
            </div>
            <button className="btn btn--amber btn--xl" onClick={fire} disabled={busy}>
              {!wallet ? "Connect QoreX to fire" : phase === "loading" ? "Loading the range…" : phase === "firing" ? "Firing…" : "Load and fire"}
            </button>
          </div>
          {err && <p className="alert" role="alert">{err}</p>}
        </section>

        {(lines.length > 0 || busy) && (
          <section className="sec sec--console" id="console" aria-label="Drill console">
            <div className="console">
              <div className="console__top">
                <span className="mono">LANE {String(lane + 1).padStart(2, "0")} · {L.key}</span>
                <span className="mono">{busy ? <span className="rec">● LIVE</span> : "ENDED"} {clock(busy ? now : (lines.at(-1)?.at ?? 0))}</span>
                {keys && (
                  <a className="mono" href={addrUrl(keys.target.cosmos)} target="_blank" rel="noreferrer">target {short(keys.target.cosmos, 8)}</a>
                )}
              </div>
              <div className="console__body">
                <div className="console__target">
                  <Target lane={lane} lines={lines} size={300} />
                  <ol className="tally">
                    {SHOTS.map((s) => {
                      const l = [...lines].reverse().find((x) => x.shot === s.id);
                      return (
                        <li key={s.id} className={`tally__row tally__row--${l?.status ?? "wait"}`}>
                          <span className="mono">{s.id + 1}</span>
                          <span>{s.name}</span>
                          <b className="mono">{!l ? "—" : l.status === "run" ? "…" : l.status === "hit" ? "HIT" : "BLOCKED"}</b>
                        </li>
                      );
                    })}
                  </ol>
                </div>
                <ol className="log" ref={logEnd} aria-live="polite">
                  {lines.map((l) => (
                    <li key={l.id} className={`log__l log__l--${l.status} log__l--${l.actor.toLowerCase()}`}>
                      <span className="log__t mono">{clock(l.at)}</span>
                      <span className="log__a mono">{l.actor}{l.shot !== undefined ? ` · ${l.shot + 1}` : ""}</span>
                      <span className="log__x">
                        {l.text}
                        {l.detail && <span className="log__d">{l.detail}{l.code !== undefined ? ` · code ${l.code}` : ""}</span>}
                      </span>
                      <span className="log__s mono">
                        {l.status === "run" ? <span className="spin" aria-label="running" /> : l.status === "hit" && l.actor === "OWNER" ? "LOCKED OUT" : l.status === "hit" ? "HIT" : l.status === "blocked" ? "BLOCKED" : l.status === "ok" ? "OK" : l.status === "fail" ? "FAILED" : "·"}
                        {l.tx && <TxLink hash={l.tx} className="" />}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            </div>

            {res && verdict && (
              <div className={`score score--${verdict.tone}`} id="score">
                <div className="score__nums">
                  <div><b>{SHOTS.length}</b><span>shots</span></div>
                  <div><b className={hits(res.hitMask) ? "amber" : ""}>{hits(res.hitMask)}</b><span>{hits(res.hitMask) === 1 ? "hit" : "hits"}</span></div>
                  <div><b className={res.lostUqor ? "red" : ""}>{fmt(res.lostUqor)}</b><span>QOR lost</span></div>
                  <div><b>{fmt(res.returnedUqor)}</b><span>QOR back to you</span></div>
                </div>
                <div className="score__verdict">
                  <h3>{verdict.head}</h3>
                  <p>{LANES[res.lane].lesson}</p>
                  {phase === "recorded" && recordTx ? (
                    <p className="score__rec">
                      Recorded in LiveFireRange, signature verified on chain: <TxLink hash={recordTx} />
                    </p>
                  ) : (
                    <div className="score__cta">
                      <button className="btn btn--amber btn--lg" onClick={record} disabled={phase === "signing"}>
                        {phase === "signing" ? "Recording…" : "Sign and record on chain"}
                      </button>
                      <button className="btn btn--ghost btn--lg" onClick={() => document.getElementById("range")?.scrollIntoView({ behavior: "smooth" })} disabled={phase === "signing"}>
                        Fire another lane
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        <section className="sec" id="log" aria-labelledby="log-h">
          <div className="sec__head">
            <p className="kicker">02 · The record</p>
            <h2 className="h2" id="log-h">Every drill, signed by the person who ran it.</h2>
            <p className="sub">
              A drill is recorded in <a className="mono" href={addrUrl(RANGE_ADDRESS)} target="_blank" rel="noreferrer">LiveFireRange</a> only
              if its report carries the shooter’s ML-DSA-87 signature. The contract checks it with QoreChain’s <span className="mono">pqcKeyStatus</span> and{" "}
              <span className="mono">pqcVerify</span> precompiles, and reads the target’s key from the registry itself. Don’t take its word for it:{" "}
              <b>Verify here</b> re-checks any row’s signature in your browser, against the shooter’s key in QoreChain’s registry.
            </p>
          </div>
          {!drills ? (
            <p className="sub">Reading the range…</p>
          ) : drills.length === 0 ? (
            <p className="sub">No drill recorded yet. Be the first.</p>
          ) : (
            <div className="tablewrap">
              <table className="tbl">
                <thead>
                  <tr><th>Lane</th><th>Result</th><th>Lost</th><th>Target key at recording</th><th>Shooter</th><th>Record</th><th>Signature</th></tr>
                </thead>
                <tbody>
                  {drills.map((d) => (
                    <tr key={d.txHash}>
                      <td><span className="mono">{String(d.lane + 1).padStart(2, "0")}</span> {LANES[d.lane]?.name}</td>
                      <td className="mono">
                        <span className={hits(d.hitMask) ? "amber" : "ice"}>{hits(d.hitMask)} hit{hits(d.hitMask) === 1 ? "" : "s"}</span> / {d.shots}
                      </td>
                      <td className={`mono ${d.lostUqor ? "red" : ""}`}>{fmt(d.lostUqor)} QOR</td>
                      <td>{d.targetKeyRegistered ? "registered" : "none"}</td>
                      <td className="mono">{short(d.shooter, 5)}</td>
                      <td><TxLink hash={d.txHash} /></td>
                      <td><VerifyDrill hash={d.txHash} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="sec" id="why" aria-labelledby="why-h">
          <div className="sec__head">
            <p className="kicker">03 · Why it works</p>
            <h2 className="h2" id="why-h">What QoreChain stops, and what it can’t.</h2>
          </div>
          <div className="why">
            <article>
              <span className="why__n mono">A</span>
              <h3>Two keys per account</h3>
              <p>
                Every QoreChain account has an ordinary key (secp256k1) and can add a quantum-safe key (ML-DSA-87). Quantum
                computers will break the ordinary one first. Live Fire gives the attacker exactly that key, and nothing more.
              </p>
            </article>
            <article>
              <span className="why__n mono">B</span>
              <h3>The race to add a key</h3>
              <p>
                If an account has no quantum-safe key yet, the ordinary key alone is allowed to add one. So the attacker adds{" "}
                <em>its own</em>, and from then on the real owner’s transactions fail the quantum-safe check. The owner is locked
                out. Add your key before Q-Day.
              </p>
            </article>
            <article>
              <span className="why__n mono">C</span>
              <h3>EVM windows</h3>
              <p>
                Transactions on QoreChain’s EVM side carry only the ordinary signature, so the chain lets them through only while
                the owner has opened a “window” with both keys. A wide window is an open door; a narrow one lets through only the
                contract you chose.
              </p>
            </article>
          </div>

          <div className="evidence">
            <h3 className="h3">Measured on QoreChain testnet</h3>
            <table className="tbl tbl--light">
              <thead><tr><th>Attack, with the ordinary key</th><th>No quantum-safe key</th><th>Key added</th><th>Window left open</th><th>Narrow window</th></tr></thead>
              <tbody>
                <tr><td>Send the money away</td><td>blocked · 8</td><td>blocked · 20</td><td>blocked · 20</td><td>blocked · 20</td></tr>
                <tr><td>Take over the account</td><td className="red">HIT</td><td>blocked · 234</td><td>blocked · 234</td><td>blocked · 234</td></tr>
                <tr><td>Unlock EVM spending</td><td>blocked · 20</td><td>blocked · 20</td><td>blocked · 20</td><td>blocked · 20</td></tr>
                <tr><td>Spend on the EVM side</td><td>blocked</td><td>blocked</td><td className="amber">HIT</td><td>blocked</td></tr>
                <tr><td>Cash out</td><td className="red">HIT</td><td>blocked · 21</td><td>blocked · 21</td><td>blocked · 21</td></tr>
              </tbody>
            </table>
            <p className="sub sub--sm">Numbers are the chain’s own error codes (codespace <span className="mono">pqc</span>), from a test script and from the recorded drills. Every drill you run measures them again, live.</p>
          </div>
        </section>
      </main>

      <footer className="foot">
        <span className="mark mark--foot"><span className="mark__dot" aria-hidden="true" />LIVE FIRE</span>
        <span>Built for Build Before Q-Day, the QoreChain Developer Fest · testnet only, test tokens have no value</span>
        <span>
          <a href="https://github.com/Oluwatimothy/live-fire">Source (MIT)</a> · <a href={addrUrl(RANGE_ADDRESS)}>LiveFireRange</a>
        </span>
      </footer>
    </>
  );
}
