# Aztec Fee Payment Contracts

A Fee Payment Contract (FPC) for Aztec that enables private transaction fee sponsorship via FeeJuice.

## Overview

| Contract | Description | Auth model |
|----------|-------------|-----------|
| **PrivateFPC** | Fully private. Users bridge FeeJuice from L1; the bridge claim converts to internal FJ balance for fee sponsorship. | Cryptographic bridge proof (no owner, no agent) |

## Project Structure

```
├── src/
│   ├── artifacts/                   # Generated contract bindings
│   ├── nr/                          # Noir smart contracts
│   │   ├── fpc_lib/                 # Shared Noir library (get_max_gas_cost)
│   │   └── private_contract/        # PrivateFPC
│   └── ts/                          # TypeScript package
│       ├── fee-payment-methods/     # Fee payment method classes
│       ├── utils/                   # Utilities (gas, deploy)
│       └── test/                    # Integration tests
├── contract-artifacts/              # The frozen contract file, by Aztec version
├── target/                          # The frozen contract, staged by `bun run compile`
├── benchmarks/                      # Performance benchmarks
└── docs/                            # Product requirements
```

## Setup

### Prerequisites

- [Aztec CLI](https://docs.aztec.network/getting_started) — version pinned by the repo root `package.json` `config.aztecVersion`
- Node.js 24+ (the Aztec 6.2.0 CLI needs 26.12+)
- Bun 1.4+

### Installation

```bash
bun install
```

### Compile Contracts

```bash
# Stage the frozen contract + generate TS bindings
bun run ccc

# Or step by step
bun run compile
bun run codegen
```

The contract is frozen (see [Compute the address](#compute-the-address)), so `bun run compile` copies the published file and compiles nothing. `bun scripts/contract-artifact.ts rebuild` compiles `src/nr` and fails unless the result equals that file; it needs the Aztec CLI of the contract's version (`aztecVersion` in `canonical-deployment.json`), not the repo's.

## Testing

The two suites need different Aztec CLIs, and the Noir tests must not run while a local network is up.

With the CLI of the contract's version:

```bash
bun run test:nr     # rebuild check + Noir unit tests
```

Then, with the CLI of `config.aztecVersion`:

```bash
aztec start --local-network
bun run test:js     # JS integration tests, in another terminal
```

## Deployment

PrivateFPC is a **fully private** contract — it has no public functions and no constructor. This means **no on-chain deployment transaction is required**. The contract address is computed deterministically from its class hash and a salt, and users interact with it privately by address.

### Compute the address

**Canonical parameters** live in [`canonical-deployment.json`](canonical-deployment.json): the fixed project salt, the expected address, and the contract build they belong to. CI asserts them against the shipped file (`src/ts/test/canonical.test.ts`). Current canonical (contract built with Aztec 6.0.0): salt `0x…01`, address `0x0516ebb4f9c7988eb3cf6dd9459a47556f7a92db06b17cfa47ffb37fd35c6915`. The 6.0.0-rc.3 (`0x2e189d0c…6db4`), 6.0.0-rc.1 (`0x0b3bc795…3c08`) and Aztec 5.0.1 (`0x1a6d21ce…a1bc0`) addresses are stale.

**The contract is frozen at its Aztec 6.0.0 build.** The address derives from the compiled bytes, and everyone who uses it on a network shares one anonymity set, so later package versions ship the same file and keep the address; only the TypeScript SDK follows new Aztec versions. The freeze ends when Aztec's client stops accepting this file, or when the contract needs a fix.

To recompute yourself (or for a NON-canonical salt of your own):

1. Copy `.env.example` to `.env` and set `PRIVATE_FPC_SALT`:
   ```bash
   cp .env.example .env
   ```

2. Stage the contract and generate the bindings (required on first run):
   ```bash
   bun run ccc
   ```

3. Run the compute script:
   ```bash
   bun run compute
   ```

> **DANGER:** The address belongs to these exact contract bytes and this salt. Another build or another salt has a **different address**, and funds sent to the wrong address are **lost for good**. Take the address from the `canonical-deployment.json` of the package you install. Before you send funds, check that the network runs an Aztec version this contract is tested with: 6.0.0, or the exact `@aztec-labs/aztec.js` version that the installed package peers on (each on a local network). Another version may not accept the contract, a later 6.x included.
> ```bash
> curl -s -X POST <NODE_URL> -H 'Content-Type: application/json' \
>   -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","id":1,"params":[]}' \
>   | jq .result.nodeVersion
> ```

## Usage

```bash
bun add @alejoamiras/private-fee-juice
```

See [src/ts/README.md](src/ts/README.md) for detailed SDK documentation.

```typescript
import {
  PrivateFPCContract,
  FPCFeePaymentMethod,
  PrivateMintAndPayFeePaymentMethod,
  registerPrivateContract,
} from '@alejoamiras/private-fee-juice';

// Register the PrivateFPC — no deployment transaction needed (fully private contract)
const fpc = await registerPrivateContract(wallet, salt);

// --- L1: deposit to FeeJuicePortal with a claimer-bound secretHash ---
// secretHash = computeSecretHash(poseidon2([salt, claimerAddress], DOM_SEP))
// FeeJuicePortal.depositToAztecPublic(_to=fpc.address, _amount, secretHash)

// --- L2: two-step flow ---
// Step 1: claim FeeJuice on L2 (emits FeeJuice nullifier)
await feeJuice.methods.claim(fpc.address, amount, secret, leafIndex).send();

// Step 2: mint internal FJ balance by proving the bridge claim
await fpc.methods.mint(amount, salt, leafIndex).send();

// User sponsors a transaction from their internal balance
await myContract.methods.doSomething()
  .send({ fee: { paymentMethod: new FPCFeePaymentMethod(fpc.address) } });

// --- Cold-start: claim + mint + pay fee in one transaction ---
await myContract.methods.doSomething()
  .send({
    fee: {
      paymentMethod: new PrivateMintAndPayFeePaymentMethod(
        fpc.address, amount, secret, salt, leafIndex,
      ),
    },
  });
```

## Benchmarks

```bash
bun run benchmark
```

Benchmarks are defined in `Nargo.toml` under `[benchmark]` and run against a live local network. Each contract has its own benchmark file in `benchmarks/`.

## License

MIT
