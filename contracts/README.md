# Live Fire: contracts

Foundry project scaffolded with `create-qorechain-dapp --template foundry`. See the [root README](../README.md).

- `src/LiveFireRange.sol`: the on-chain record of drills, verified with `pqcKeyStatus` and `pqcVerify`.
- `scripts/probe.ts`: plays attacker and owner on testnet in all four set-ups.
- `scripts/window.ts`: key registration and EVM window helper (from the template).
