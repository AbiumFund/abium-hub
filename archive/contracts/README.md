# Archived smart contracts

> [!CAUTION]
> **Do not use or deploy these contracts.** They have never been audited, they have the problems listed below, and they do not belong to the current Abium network.
>
> **Не используйте и не разворачивайте эти контракты.** Аудита не было, известные проблемы перечислены ниже, к текущей сети Abium они не относятся.

Abium runs on [its own node](https://github.com/AbiumFund/abium-chain) and has no smart contracts. There is no ABM token on Ethereum, Base or any other network. If someone offers you one, it is not ours.

## Where they were deployed

Only in our own former EVM network, which was switched off on 20 December 2026. After that, in December 2026, we checked the addresses from that time on Ethereum, Sepolia, Base and Base Sepolia: there is no code and no balance. No funds of users are in these contracts, so nothing has to be migrated.

## Known problems

They will not be fixed here. If a bridge is ever needed, it will be written anew and audited before it holds any money.

| Contract | Problem | What a new version needs |
|---|---|---|
| `AbiumVault` | `withdrawTreasury` lets the administrator take the whole balance, deposits of users included, at once and without a limit | Separate accounting for deposits and treasury, withdrawals of the surplus only, a delay and a multisignature |
| `ABMRewards` | `withdraw` lets the administrator take the whole reward pool at once | A delay and fixed rules for withdrawals |
| `AbiumVault`, `ABMRewards` | `setLimits` takes effect at once and has no upper bound, so the limits do not protect against the administrator | Constant upper bounds and a delay for every increase |
| `ABM` | One address gets the administrator, minter and pauser roles: it can mint up to the cap and stop all transfers | Separate roles, held by multisignatures |
| `ABM` | 8 decimals, while the network and `WABM` use 18. Mixing them up changes an amount 10,000,000,000 times | One value everywhere |
| `WABM`, `AbiumVault` | They hold the native coin of the network they are deployed in. On Ethereum or Base that is ETH, not ABM, so "Wrapped ABM" would be a false name there | Deployment only where ABM is the native coin, or a real bridge |
| All | No tests for `withdrawTreasury`, `withdraw`, `setLimits`, revoked roles and `ABM` itself | Tests for every privileged function |
