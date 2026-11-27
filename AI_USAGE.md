# AI usage

Live Fire was built by a human builder working with an AI coding agent (Claude, by Anthropic, in Claude Code, with access to the terminal and the builder's browser).

## Workflow

1. **Idea from the fest itself.** The organisers ran a one-off Q-Day Drill on 18 November. The agent proposed making it self-serve and asked what the classical key alone can still do on QoreChain.
2. **Measured before building.** `contracts/scripts/probe.ts` played attacker and owner on testnet in four set-ups and recorded the chain's answers, including the registration takeover. The app was built on those measured facts.
3. **Checked the wallet's own code.** Before designing the on-chain record, the agent read how QoreX's `signArbitrary` builds its ML-DSA-87 signature, so the contract verifies exactly what QoreX signs.
4. **Build and test.** Contract and Foundry tests, the in-browser drill engine, the refusal classifier and its tests (fed with the chain's real messages), and the interface.
5. **On-chain runs.** Four drills, one per lane, were run through QoreX in the builder's browser and recorded in `LiveFireRange`.

## Human contribution

The builder chose to enter, set the quality bar and the requirement that the app be understandable to non-experts, approved every transaction and signature in QoreX, owns the accounts it is published under, and reviewed the result.
