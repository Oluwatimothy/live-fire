# Live Fire

[![Built on QoreChain](https://build.qorechain.io/badge/live-fire.svg)](https://build.qorechain.io/p/live-fire) [![ci](https://github.com/Oluwatimothy/live-fire/actions/workflows/ci.yml/badge.svg)](https://github.com/Oluwatimothy/live-fire/actions/workflows/ci.yml)

**What can a stolen key still do?** Live Fire is a Q-Day drill you can run yourself. It builds a real account on QoreChain testnet, hands an attacker the one thing a quantum computer will take first (the account's **ordinary** secp256k1 private key), and lets it try five ways to steal. You watch QoreChain block or allow each attempt, live, with real transactions. The result is signed with your quantum-safe key and recorded on chain.

**Live app:** [live-fire-lime.vercel.app](https://live-fire-lime.vercel.app) · **Demo video (2:23):** [on X](https://x.com/Tim_0x1/status/2126454444875477460) · **Project page:** [build.qorechain.io/p/live-fire](https://build.qorechain.io/p/live-fire) · Category: **Quantum Pass** · Network: QoreChain testnet `qorechain-diana` · License: MIT

![Live Fire](docs/cover.png)

---

## The idea in plain words

Every QoreChain account has two keys: an **ordinary key** (secp256k1, the one quantum computers will break) and an optional **quantum-safe key** (ML-DSA-87). How safe an account is on Q-Day depends on how its owner set it up. Live Fire tests four set-ups:

| Lane | Set-up | What the attacker, holding only the ordinary key, managed |
|---|---|---|
| 1 | **No quantum-safe key** (most accounts start like this) | **Took the account.** It added *its own* quantum-safe key, drained the funds, and the real owner was locked out. |
| 2 | **Quantum-safe key added** | **Nothing.** All five attempts were refused by the chain. |
| 3 | **Key added, but a wide EVM window left open** | **Spent on the EVM side**, because EVM transactions only need the ordinary key while a window is open. |
| 4 | **Key added, narrow EVM window** (one contract, one transaction) | **Nothing.** The window only lets through what the owner chose. |

The lesson: **add your quantum-safe key before Q-Day, and keep EVM windows narrow.**

## Judge it in 3 minutes

1. Open the live app (QoreX on testnet: click the version number at the bottom of QoreX 7 times, then *Switch to testnet (diana)*).
2. Pick a lane and press **Load and fire**. QoreX asks you to approve one transfer of 2.2 test QOR (hybrid-signed). Everything else happens in your browser: you watch each attack land as a hole in the target or glance off, with the chain's own reason and code.
3. Press **Sign and record on chain**. QoreX shows you a one-line report and signs it with your ML-DSA-87 key. The `LiveFireRange` contract verifies that signature on chain before it stores anything.
4. The **Record** table lists every drill ever run, read from the contract. Whatever the attacker did not take goes back to your wallet. Press **Verify here** on any row: your browser takes the shooter's ML-DSA-87 signature out of the record transaction, fetches the shooter's key from QoreChain's key registry, and verifies it locally (all six recorded drills verify, 4–12 ms each).
5. Or check it all without a browser or a wallet: `cd contracts && npm install && npm run verify` (see below). CI runs it on every push and weekly.

## Quantum Pass requirements, with proof

| Requirement | Where | Proof on `diana` |
|---|---|---|
| Built with `create-qorechain-dapp` | `web/` from the `fullstack-web` template, `contracts/` from the `foundry` template (`create-qorechain-dapp@0.14.0`) | `web/package.json`, `contracts/scripts/window.ts` |
| Connect QoreX | `web/src/lib/qorex.ts`: `enable`, `getKey`, `signAndBroadcast`, `signArbitrary` | the app's **Connect QoreX** button |
| Deploy on testnet | `LiveFireRange` at [`0x0dDf61a579646C980072030A5056CFAB77b7BB70`](https://explore.qore.network/address/0x0dDf61a579646C980072030A5056CFAB77b7BB70) | [deploy transaction](https://explore.qore.network/tx/7D49625BDF4101260FBD52BC4B4D01C21B88BD101241B1FBE30D6672BA8A22F9) |
| A hybrid-signed transaction | QoreX funds each drill with a secp256k1 + ML-DSA-87 transfer; the owner's set-up and every "cash out" attempt are hybrid-signed too | e.g. the lane-1 takeover below |

## What happened on chain

The four drills recorded so far, each verified by the contract (`pqcKeyStatus` + `pqcVerify`) against the signer's key in QoreChain's registry:

| Lane | Hits | Lost | Record |
|---|---|---|---|
| 1 · No quantum-safe key | 2 of 5 (take over, cash out) | 1.55 QOR | [`25884E93…`](https://explore.qore.network/tx/25884E932600A8CD9AA1CEA86499F595612C9352AD4AB568D82FF3D82E7A8EB6) |
| 2 · Key added | 0 of 5 | 0 | [`810C5845…`](https://explore.qore.network/tx/810C5845CB587BA4F906B3EB9855291D974F7399904BE64F4A4F0FF1C3778471) |
| 3 · Wide window | 1 of 5 (EVM spend) | 0.30 QOR | [`C042DD21…`](https://explore.qore.network/tx/C042DD21AB9F3EB9AE4A2256B81B114ADCA00AF168CA614646428A257495802D) |
| 4 · Narrow window | 0 of 5 | 0 | [`FDE05CFA…`](https://explore.qore.network/tx/FDE05CFAD4B004D786A02A0DA14E9D43C4951FF748CE256310D344D26FD3EC6E) |

The lane-1 takeover, step by step: the attacker, with only the ordinary key, [registers its own ML-DSA-87 key](https://explore.qore.network/tx/0A2CED3A858AE43C9D6A9777A0F9AA708CEB845C754FC9C965E0EE65D5F1ABEB) on the account, then [sends the funds away with a valid hybrid signature](https://explore.qore.network/tx/21992A64AA73BA7646D127CC2E9639EF70B8E40EB41DE50817421E387B887B96). The owner's next transaction is refused with code 21 (`hybrid PQC signature verification failed`).

The refusals, as the chain words them (codespace `pqc`):

| Attack (ordinary key) | No key | Key added | Wide window | Narrow window |
|---|---|---|---|---|
| Send the money away | blocked · 8 | blocked · 20 | blocked · 20 | blocked · 20 |
| Take over the account | **hit** | blocked · 234 | blocked · 234 | blocked · 234 |
| Unlock EVM spending | blocked · 20 | blocked · 20 | blocked · 20 | blocked · 20 |
| Spend on the EVM side | blocked (no window) | blocked (no window) | **hit** | blocked (recipient not allowed) |
| Cash out | **hit** | blocked · 21 | blocked · 21 | blocked · 21 |

These were first measured with [`contracts/scripts/probe.ts`](contracts/scripts/probe.ts) (a Node script that plays both sides on testnet), then again by every drill in the app.

## How it works

```mermaid
sequenceDiagram
  participant You as You (QoreX)
  participant App as Live Fire (your browser)
  participant Chain as QoreChain diana
  participant Range as LiveFireRange
  App->>App: new target + witness accounts, attacker's own ML-DSA-87 key
  You->>Chain: fund target + witness (hybrid-signed, QoreX)
  App->>Chain: owner set-up for the lane (add key / open window)
  loop five shots, ordinary key only
    App->>Chain: attack transaction
    Chain-->>App: accepted, or refused with a pqc code
  end
  App->>Chain: owner returns what is left to you (or is locked out)
  You->>App: sign the one-line report (QoreX signArbitrary, ML-DSA-87)
  App->>Range: witness relays record(...) through an EVM window scoped to the range
  Range->>Chain: pqcKeyStatus(you) then pqcVerify(report)
  Range->>Chain: pqcKeyStatus(target): stores the target's key state as evidence
```

- **Everything runs in the browser.** Keys are generated on the page and never leave it. Transactions are signed with `@qorechain/sdk` (`EthNativeSigner`, classical or hybrid) and broadcast through the REST API; EVM transactions are signed with viem and sent raw, so the node's own refusal text is shown.
- **The attacker** gets the target's secp256k1 private key and an ML-DSA-87 key of its own. Nothing else.
- **`LiveFireRange`** ([`contracts/src/LiveFireRange.sol`](contracts/src/LiveFireRange.sol)) rebuilds the exact report text (`live-fire/v1 lane … target … shots … hits … lost … height …`), prefixes the QoreSign message-signing-v1 domain, reads the shooter's key with `pqcKeyStatus` (registered, ML-DSA-87, possession proven), verifies with `pqcVerify`, and also reads the **target's** key from the registry at recording time. One record per target; no owner, no admin, no upgrade.
- **The witness** is a throwaway account that relays the record through an EVM window opened by a hybrid-signed message and scoped to `LiveFireRange` only, for one transaction.
- **Stolen test QOR** goes to the range's own account and is reused; what the attacker does not take is returned to the person who ran the drill.

## Run it

```bash
cd web && npm install && npm run dev        # http://localhost:5173, REST proxied through /lcd
npm test                                    # 65 tests: refusal messages, broadcaster, REST reads, range reads, in-browser ML-DSA-87 checks, keys, QoreX, funding math
cd contracts && npm install && forge test   # 35 tests including fuzzing
npm run probe                               # replay the four set-ups from Node (needs FUNDER_MNEMONIC in .env.probe)
npm run verify                              # re-verify every recorded drill on testnet: read-only, no keys
```

`npm run verify` checks, from the chain alone, every `DrillRecorded` event: the transaction succeeded and called `record`; the shooter holds a registered ML-DSA-87 key with proof of possession; the shooter's signature in the calldata verifies **locally** over the report the contract rebuilds; and the stored drill matches what was signed. Then it rebuilds the contract's running totals from the events. Output today (abridged):

```
lane OPEN-WINDOW: 1/5 shots hit, 0.302101 QOR lost, target 0x91BDd332…ce77FD
  ok     shooter's ML-DSA-87 signature verifies locally over the report
lane UNREGISTERED: 2/5 shots hit, 1.55 QOR lost, target 0xccad6eB6…66A30E
  ok     shooter's ML-DSA-87 signature verifies locally over the report
  ok   drillCount (6) equals the number of events
  ok   totals match the events: 7 hits in 30 shots
  ok   QOR lost matches the events: 4.952101 QOR
  ok   drills per lane match: 3 / 1 / 1 / 1
All checks passed.
```

## Tests

- `contracts/test/LiveFireRange.t.sol`, 35 tests (incl. a golden replay of the six drills recorded on diana reaching the exact on-chain totals, the attacker's key hash and time kept with each drill, a zero hash for a target without a key, a rejected report leaving no trace before the genuine one records, the report text at its limits, a fifth lane refused, totals across all four lanes matching the measured results, the indexed event, a full 16-shot mask, distinct shooters): the exact report text, the signing domain, tampered loss / lane, another shooter, a second record for the same target, another chain id, the shooter's key not registered / without proof of possession / wrong algorithm, inactive precompiles, input bounds, and two fuzz properties (every field is bound by the signature; hit counts match the mask).
- `web/src/lib/chain.test.ts`, 7 tests: the REST broadcaster that carries every attack (a CheckTx refusal comes back at once with its `pqc` code; an accepted transaction is followed to its block; a lost one is reported, never hidden) and explorer links (EVM 0x hashes resolved to the native hash the explorer indexes, waiting for the index to catch up).
- `web/src/lib/verdict.more.test.ts`, 6 tests: refusals that are easy to misread (scoped vs exhausted windows, empty accounts, viem's generic wrapper, unknown codes kept) and a shot accepted by CheckTx but refused in the block, reported as refused.
- `web/src/lib/qorex.test.ts`, 7 tests with a mocked QoreX: missing or outdated QoreX, mainnet explained in plain words, funding in one labelled transaction, the ML-DSA-87 half of the report signature decoded byte for byte, and classical-only or wrong-size signatures refused.
- `web/src/lib/chain.more.test.ts`, 6 tests: height and balance reads (an account with no balance is empty), REST errors naming the path, account number and sequence from both account shapes (zero for a new account), and an EVM shot keeping the node's own refusal text.
- `web/src/lib/drill.test.ts`, 5 tests: four lanes and five shots in order, the funding amounts, QOR formatting, and waiting for funds (polls until they land, returns what is there on timeout, survives REST errors).
- `web/src/lib/golden.test.ts`, 5 tests on the real record from diana: with no quantum-safe key the attacker took over and cashed out every time; with a key and nothing open, all shots were refused; a wide window let only the EVM spend through; a narrow window let nothing through; and the six drills add up to the contract's 7 hits in 30 shots and 4.95 QOR lost.
- `web/src/lib/verify.test.ts`, 6 tests for **Verify here**, with a **real ML-DSA-87 key** against a mocked node: valid over the report the contract rebuilds; invalid when one signature byte is flipped, when the report hides a hit, or when the shooter has no registered key; a key without proof of possession reported; a transaction that is not a record refused.
- `web/src/lib/range.test.ts`, 6 tests against a mocked JSON-RPC node and the real SDK: fresh target, witness and attacker keys for every drill (all different), the two funding transfers decoded back (who, to whom, how much), range totals and drills per lane, recorded drills newest first never below the deploy block, and the exact report line requested from the contract.
- `web/src/lib/verdict.test.ts`, 17 tests: every refusal message the chain returned on diana mapped to the right plain-language reason and code, hit masks, the lane order shared with the contract, and the funding and window-cost arithmetic.

## Honest limits

- Testnet only; test tokens have no value. A drill uses 2.2 test QOR from your wallet; what the attacker does not take comes back.
- The takeover in lane 1 is how QoreChain works today: on an account with no post-quantum key, the ordinary key may register one. The defence is to register first.
- The attacker models a quantum adversary that has recovered the ordinary key. It does not attack ML-DSA-87 itself.

## Credits

Scaffolded with `create-qorechain-dapp` (QoreChain). Uses `@qorechain/sdk`, QoreX (`signAndBroadcast`, `signArbitrary`), QoreChain's `pqcKeyStatus` and `pqcVerify` precompiles, Foundry and forge-std, viem, React and Vite. Fonts: Archivo and JetBrains Mono (Google Fonts). AI assistance is documented in [AI_USAGE.md](AI_USAGE.md).
