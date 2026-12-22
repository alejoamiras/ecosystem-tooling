# Quota Paymaster — Product Requirements

**Target Aztec Version**: 6.2.0

## Problem Statement

Apps on Aztec want new users to transact without first bridging fee juice, but the stock
FPCs cannot see what a transaction does and would sponsor anything. Apps need scoped,
budgeted, abuse-bounded fee sponsorship that requires no changes to their contracts.

## Goals

- Sponsor transactions ONLY for allowlisted target contracts and allowlisted, unpublished
  account classes, under per-user daily quotas and a per-transaction fee ceiling.
- Zero changes to sponsored app contracts (`msg_sender` stays the user).
- Retunable policy (12h-delayed, CAS-protected) without redeploying.
- Generic-first published surface: any project deploys, retunes, funds, and measures its own
  paymaster via the SDK + operator library.

## Non-Goals

- Sybil resistance (documented spend bound, not fairness).
- Function-selector-level allowlisting (contract-level by design in v1; a selector-level
  revision is a future contract change ⇒ new class id ⇒ its own blueprint).
- Contract events for policy changes (bundled into that same future revision).
- ~~A published CLI bin (repo-local adapter only in v1).~~ **Delivered in v2** (plan
  `quota-operator-cli`): `npx @alejoamiras/quota-paymaster <deploy|policy|bridge|claim|measure>`,
  with signer custody supplied by a user-authored config module (`defineOperatorConfig`) that
  the CLI loads only from an explicit `--config-module` path.

## Requirements (contract — vendored, not designed here)

The contract is vendored from the mainnet-proven Dark Forest deployment (Aztec 5.0.1, class
id `0x115cfdfd…62fc`, chain-verified). From Aztec 6 it carries one reviewed behavioral edit:
aztec-nr's 3600s minimum delay makes the bootstrap delay 1h, so a fresh deployment is inert
for its first hour. `known-deployments.json` enumerates every deviation and pins each Aztec
version's compiled class id (5.0.1's is chain-verified on mainnet and 6.0.0's on the public testnet; 6.0.0-rc.3's, 6.0.0's and 6.2.0's are also read back from a local node in CI). Its behavioral requirements are pinned by tests
rather than restated: see the Test Coverage Matrix.

## Requirements (SDK / operator)

- Browser-safe root export; no node builtins outside `./operator` (probe-tested).
- Inconclusive allowance evidence is NEVER reported as exhausted; the syncing trade-off
  (wait vs self-pay) is an explicit caller policy with no default.
- Failure classification is only reachable bound to a non-retrying client.
- Gas budgets are a required caller input; reference numbers are labeled data.
- Every state-changing operator call: immutable ActionPlan → confirm that exact digest →
  revalidate fresh chain reads → send. Fee-floor and max-loss guards on updates as well as
  deploys. Class ids recomputed from installed artifacts, refusing mismatch fail-closed.
- Bridge claim secrets: fsync-journaled (owned 0700 dir, O_NOFOLLOW, locking) BEFORE L1 is
  touched; never printed, never on argv.

## Test Coverage Matrix

| Property | Layer |
|---|---|
| QuotaPayload ↔ AppPayload layout parity + entrypoint-selector golden | TXE + TS unit |
| Generation freshness incl. rollover grace, all boundaries | TXE |
| Fee ceiling (library assert + 1-wei-deploy e2e) | TXE + integration |
| Policy: bootstrap order, CAS, admin gate, sanity on both write paths | TXE + integration |
| 12h activation, clamp, raise-reaches-exhausted, seat eviction | warp |
| UTC-midnight crossing (grace-window subscription survives; old day dies) | warp |
| Account-class binding + upgrade-then-refuse (real registry update) | integration |
| Inclusion-time revert consumes a use without stranding the user | integration |
| Nullifier parity TS ↔ Noir | integration |
| Journal failure modes (symlink, torn line, lock steal, crash replay) | unit |
| Operator refusals (class-id, fee-floor, max-loss, argv secrets) | unit + smoke |
| Lineage: sources + dep lock + artifacts == the reviewed class id for `config.aztecVersion` (chain-verified for 5.0.1 on mainnet and 6.0.0 on the public testnet) | every gate |
| A local node derives the pinned class id (current and original) from the shipped artifact | integration |

## Per-Aztec-bump checklist

On every lockstep bump (`bun scripts/bump-aztec.ts`):

1. `verify:lineage` MUST fail: no anchor exists for the new `config.aztecVersion`. Recompile,
   review the new class id and its consequences (live instances are not upgraded; moving to
   the new class means a redeploy, which strands the old instance's balance), then record it
   under `compiled[<version>]` with `verifiedAgainstChain: false`. Once the PR's `class-id-chain` integration test
   passes on the new version, add its `localNodeVerification` block. Only a read-only
   `scripts/chain-verify.ts` read of a public-chain deployment sets `verifiedAgainstChain: true`,
   recorded beside it as a `verification` block (method, network, address, date).
2. Re-verify teardown-gas billing semantics against the new `gas_settings.ts` (the fee
   ceiling mirrors `getFeeLimit()`, which does NOT add teardown — still true at 6.2.0: `gas_settings.ts` is unchanged from 6.0.0).
3. Recompute account class ids (`verifyAccountClassIds` refuses stale configs) — an
   `@aztec-labs/accounts` bump changes them and requires paymaster redeploys.

## Version History

| Version | Date | Notes |
|---|---|---|
| 5.0.1 | 2026-08-05 | Extraction from dark-forest-aztec (worktree-quota-fpc @ f1943d8); chain-verified lineage; §6 gaps closed |
| 6.0.0-rc.1 | 2026-09-30 | Aztec 6 (`@aztec-labs/*` scopes); 1h bootstrap delay; per-version lineage anchors; `policy-inactive` fee-source reason |
| 6.0.0-rc.3 | 2026-10-14 | Aztec 6.0.0-rc.3 (foundation peers at 6.0.0-rc.6); recompiled class id `0x248f2f32…597b`, no source change |
| 6.0.0 | 2026-10-22 | Aztec 6.0.0 stable (both scopes at 6.0.0); recompiled class id `0x238e36a7…1ab8`, no source change (aztec-nr moved its standard addresses and `PublicImmutable`'s private read path); chain-verified on the public testnet 2026-10-23 |
| 6.2.0 | 2026-12-22 | Aztec 6.2.0 (both scopes); recompiled class id `0x1f27cc4b…06f0`, no source change; local pin, not chain-verified |
