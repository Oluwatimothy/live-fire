# AI usage

Live Fire was built by one human builder working with an AI coding agent: **Claude (Anthropic), running in Claude Code**, with access to a terminal, the QoreChain testnet, and the builder's own browser (where QoreX runs). This file documents the workflow, what the agent generated, what the human decided, and how every AI-generated claim was checked.

| | |
|---|---|
| Agent | Claude in Claude Code (terminal + browser automation) |
| Builder | @Oluwatimothy: direction, decisions, accounts, approvals, review |
| Build time | ~1 h 30 min for the first working version (27–28 Nov), then daily iterations to 1 Dec |
| Generated | Solidity range (690 lines), TypeScript drill engine, scripts and app (~3,000 lines), CSS (270 lines) |
| Tests | 65 web tests (vitest) + 35 Foundry tests, all generated, all run before every push |
| On chain | 6 recorded drills across all four set-ups, every report ML-DSA-87 signed and verified by the contract |

## Division of labour

| Work | Agent | Builder |
|---|---|---|
| Choosing to enter, the category, the quality bar | | ✓ |
| The idea (a self-serve version of the organisers' Q-Day Drill) | proposed | chose it |
| Measuring what an attacker can do on testnet | ✓ | approved |
| Contract, drill engine, refusal classifier, UI, tests, README | ✓ | reviewed |
| "A non-expert must understand it" | | ✓ set the bar, flagged unclear wording |
| QoreX approvals and signatures | drove the browser | authorised, own wallet |
| Publishing: repo, X video, project page | prepared | owns the accounts, approved each post |

## Workflow

1. **Idea from the fest itself.** The organisers ran a one-off Q-Day Drill on 18 November. The agent proposed making it self-serve: what can someone holding only your classical key still do on QoreChain?
2. **Measure first, then build.** Before any UI, `contracts/scripts/probe.ts` played attacker and owner on testnet in four set-ups (no quantum-safe key; key added; key + wide EVM window; key + narrow window) and recorded the chain's real answers, including the registration takeover on an account without a key. The app was designed around those measured facts, not assumptions.
3. **Read the wallet's code.** The agent read how QoreX's `signArbitrary` builds its ML-DSA-87 signature, so `LiveFireRange.record` verifies exactly what QoreX signs (QoreSign message-signing-v1).
4. **Build and test.** Contract and Foundry tests with mock precompiles; the in-browser drill engine (fresh keys per drill, five shots, owner recovery); a refusal classifier fed with the chain's real error messages; the range-style interface.
5. **Real runs.** Drills for all four lanes were run through QoreX in the builder's browser and recorded on chain; the record shows the takeover landing only where no quantum-safe key existed, and the EVM spend landing only through a wide window.
6. **Keep proving it after launch.** "Verify here" re-checks any recorded drill's signature in the visitor's browser; `npm run verify` re-checks all of them from Node and CI; golden tests replay the six real drills and must reach the contract's exact totals (7 hits in 30 shots, 4.952101 QOR lost).

## How AI-generated work was checked

- **Measured on chain before claimed.** Every statement the app makes about an attack outcome came from a probe run on testnet, and the recorded drills match it.
- **Real cryptography in tests.** Verification tests use a freshly generated ML-DSA-87 key; a flipped byte, a hidden hit or an unregistered shooter must fail.
- **Golden data.** The six real drills are replayed in Foundry and in TypeScript.
- **Nothing pushed without `npm test` + `npm run build` + `forge test`;** CI repeats all three plus the on-chain verification.

## Where the agent was wrong, and how it was caught

- **Unclear language.** The first version used security jargon. The builder asked whether a newcomer would understand it; the agent rewrote the lane names, shot names and lessons in plain words.
- **Broken explorer links.** EVM 0x hashes did not open on the explorer (it indexes native hashes). The builder hit this; the agent added a resolver that maps 0x hashes to native ones via REST, with retry while the index catches up.
- **A CI failure.** A mocked `fetch` in a test lacked a parameter type; `tsc` (which includes tests) failed in CI. Since then the agent runs `npm run build` before every push.
- **A wrong expected value.** The agent's first test for the EVM window cost expected the wrong rounding; it re-derived the formula (gas × fee cap, wei to uqor, rounded up) and fixed the test, not the code.
- **A recording mistake.** While automating the demo recording, one take captured windows outside the app; it was deleted at once, and later takes were made with the builder hands-off and every frame reviewed.

## Audit it yourself

```bash
cd contracts && npm install && npm run verify   # re-checks every recorded drill on testnet, no keys
cd web && npm install && npm test                # 65 tests
cd contracts && forge test                       # 35 tests
```
