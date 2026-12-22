import { Fr } from '@aztec-labs/aztec.js/fields';
import type { AztecNode } from '@aztec-labs/aztec.js/node';
import { FeeJuiceContract } from '@aztec-labs/aztec.js/protocol';
import { getFeeJuiceBalance } from '@aztec-labs/aztec.js/utils';
import type { SimpleTokenContract } from '@aztec-labs/noir-contracts.js/SimpleToken';
import type { AztecAddress } from '@aztec-labs/stdlib/aztec-address';
import type { EmbeddedWallet } from '@aztec-labs/wallets/embedded';
import { beforeAll, describe, expect, it } from 'vitest';

import canonical from '../../../canonical-deployment.json' with { type: 'json' };
import type { PrivateFPCContract } from '../../artifacts/PrivateFPC.js';
import { FPCFeePaymentMethod, PrivateMintAndPayFeePaymentMethod } from '../fee-payment-methods/index.js';
import { registerPrivateContract } from '../utils/deploy.js';
import { estimateGasSettings, maxGasCostFor } from '../utils/gas.js';

import {
  bridgeForMint,
  createLocalNetworkContext,
  fundL2AddressWithFeeJuiceFromL1,
  LOCAL_AZTEC_NODE_URL,
} from './harness.js';

import { deploySponsoredApp, produceL2Block, TEST_SALT, TEST_TIMEOUT } from './utils.js';

describe('Private FPC', () => {
  let wallet: EmbeddedWallet;
  let alice: AztecAddress;
  let bob: AztecAddress;
  let aztecNode: AztecNode;
  let fpc: PrivateFPCContract;
  let paymentMethod: FPCFeePaymentMethod;
  // Stock upstream SimpleToken standing in as the sponsored application (replaces the
  // former local Counter). The FPC sponsors a `mint_privately` on it.
  let token: SimpleTokenContract;

  beforeAll(async () => {
    const ctx = await createLocalNetworkContext({
      nodeUrl: LOCAL_AZTEC_NODE_URL,
      wallet: { dataDirectory: 'pxe-test-private', proverEnabled: false },
    });
    aztecNode = ctx.aztecNode;
    wallet = ctx.wallet;
    alice = ctx.deployer;
    bob = ctx.accounts[1]!;

    // Register the PrivateFPC — no deployment transaction needed (fully private contract).
    fpc = await registerPrivateContract(wallet, TEST_SALT);

    // Deploy the sponsored-app token before the fund step (its produceL2Block mints on it).
    token = await deploySponsoredApp(wallet);

    // Fund the FPC's public FeeJuice balance so it can pay sequencers.
    // This uses a random internal secret (not the claimer-bound bridge flow).
    const { balance } = await fundL2AddressWithFeeJuiceFromL1(aztecNode, wallet, fpc.address, {
      claimTxSender: alice,
      produceL2Block: async () => {
        await produceL2Block(wallet, token);
      },
      loggerName: 'test:private-fpc-fund',
    });
    expect(balance).toBeGreaterThan(0n);

    paymentMethod = new FPCFeePaymentMethod(fpc.address);
  });

  // --- mint success → pay_fee ---
  // Both behaviors are tested in sequence within a single test: mint credits
  // a FJ balance that pay_fee immediately consumes. Splitting would require a second
  // L1→L2 bridge round-trip purely for setup, making the suite significantly slower
  // without adding meaningful isolation.

  it(
    'mint SUCCESS → pay_fee: bridge claim credited as FJ, sponsors tx',
    async () => {
      const salt = Fr.random();

      // Step 1: Bridge from L1 with alice's claimer-bound secret.
      const { secret, claimAmount, leafIndex } = await bridgeForMint(
        aztecNode,
        fpc.address,
        alice,
        salt,
        async () => {
          await produceL2Block(wallet, token);
        },
        { loggerName: 'test:private-mint-success' },
      );

      // Step 2: Claim FeeJuice on L2 — credits FPC's public FeeJuice balance
      //         and emits the FeeJuice nullifier.
      const feeJuice = FeeJuiceContract.withWallet(wallet);
      await feeJuice.methods.claim(fpc.address, claimAmount, secret, leafIndex).send({ from: alice });

      // Step 3: Mint internal FJ balance by proving the FeeJuice nullifier exists.
      const { result: balanceBefore } = await fpc.methods.balance_of(alice).simulate({ from: alice });

      await fpc.methods.mint(claimAmount, salt, leafIndex).send({ from: alice });

      const { result: balanceAfter } = await fpc.methods.balance_of(alice).simulate({ from: alice });

      expect(balanceAfter).toBe(balanceBefore + BigInt(claimAmount));

      // Step 4: Sponsor a private application call (SimpleToken.mint_privately to bob) using the FJ balance.
      const fpcFeeJuiceBefore = await getFeeJuiceBalance(fpc.address, aztecNode);
      const { result: internalBalanceBefore } = await fpc.methods.balance_of(alice).simulate({ from: alice });
      const { result: bobTokenBefore } = await token.methods.private_balance_of(bob).simulate({ from: bob });

      const sponsoredCall = token.methods.mint_privately(alice, bob, 1n);
      const gasSettings = await estimateGasSettings(sponsoredCall, {
        aztecNode,
        from: alice,
        paymentMethod,
      });
      const maxGasCost = maxGasCostFor(gasSettings.maxFeesPerGas, gasSettings.gasLimits);

      const { receipt } = await token.methods.mint_privately(alice, bob, 1n).send({
        from: alice,
        fee: {
          paymentMethod,
          gasSettings,
        },
      });

      expect(receipt.isMined()).toBe(true);
      expect(receipt.hasExecutionSucceeded()).toBe(true);

      const fpcFeeJuiceAfter = await getFeeJuiceBalance(fpc.address, aztecNode);
      const { result: internalBalanceAfter } = await fpc.methods.balance_of(alice).simulate({ from: alice });
      const { result: bobTokenAfter } = await token.methods.private_balance_of(bob).simulate({ from: bob });

      // The sponsored application call actually executed (bob received the minted token).
      expect(bobTokenAfter).toBe(bobTokenBefore + 1n);
      // FPC paid sequencer from its public FeeJuice balance.
      expect(fpcFeeJuiceAfter).toBeLessThan(fpcFeeJuiceBefore);
      // Alice's internal FJ balance decreased by max gas cost (no refund).
      expect(internalBalanceAfter).toBe(internalBalanceBefore - maxGasCost);
    },
    TEST_TIMEOUT,
  );

  // --- mint double-spend ---

  it(
    'mint double-spend REVERT: second call with same leaf_index fails',
    async () => {
      const salt = Fr.random();

      // Bridge from L1.
      const { secret, claimAmount, leafIndex } = await bridgeForMint(
        aztecNode,
        fpc.address,
        alice,
        salt,
        async () => {
          await produceL2Block(wallet, token);
        },
        { loggerName: 'test:private-double-spend' },
      );

      // Claim FeeJuice on L2.
      const feeJuice = FeeJuiceContract.withWallet(wallet);
      await feeJuice.methods.claim(fpc.address, claimAmount, secret, leafIndex).send({ from: alice });

      // First mint succeeds.
      await fpc.methods.mint(claimAmount, salt, leafIndex).send({ from: alice });

      // Second mint with the same parameters must fail —
      // the FPC-scoped nullifier is already emitted.
      await expect(
        fpc.methods.mint(claimAmount, salt, leafIndex).send({
          from: alice,
        }),
      ).rejects.toThrow();
    },
    TEST_TIMEOUT,
  );

  // --- mint wrong claimer ---

  it(
    "mint wrong claimer REVERT: bob cannot claim alice's bridge deposit",
    async () => {
      const salt = Fr.random();

      // Alice bridges from L1 with her claimer-bound secret.
      const { secret, claimAmount, leafIndex } = await bridgeForMint(
        aztecNode,
        fpc.address,
        alice,
        salt,
        async () => {
          await produceL2Block(wallet, token);
        },
        { loggerName: 'test:private-wrong-claimer' },
      );

      // Claim FeeJuice on L2 (claim itself works — it credits FPC's public balance).
      const feeJuice = FeeJuiceContract.withWallet(wallet);
      await feeJuice.methods.claim(fpc.address, claimAmount, secret, leafIndex).send({ from: alice });

      // Bob tries to call mint with the same (salt, leafIndex) but as msg_sender=bob.
      // Bob's reconstructed FeeJuice nullifier (using bob's address) doesn't match the one
      // that FeeJuice.claim emitted (which used alice's address), so the existence check fails.
      await expect(
        fpc.methods.mint(claimAmount, salt, leafIndex).send({
          from: bob,
        }),
      ).rejects.toThrow();
    },
    TEST_TIMEOUT,
  );
});

// The suite above uses its own salt and no prover. This one proves with the current bb against the frozen
// contract at the address users fund: a client that stops serving its oracles, or can no longer prove it, fails here.
describe('canonical PrivateFPC, prover on', () => {
  it(
    'mint_and_pay_fee takes a new deposit, then pay_fee spends the balance that remains',
    async () => {
      const {
        aztecNode,
        wallet,
        deployer: alice,
      } = await createLocalNetworkContext({
        nodeUrl: LOCAL_AZTEC_NODE_URL,
        wallet: { dataDirectory: 'pxe-test-canonical', proverEnabled: true },
      });
      const fpc = await registerPrivateContract(wallet, Fr.fromString(canonical.salt), { assertCanonical: true });
      const token = await deploySponsoredApp(wallet);
      const mineBlock = () => produceL2Block(wallet, token);
      await fundL2AddressWithFeeJuiceFromL1(aztecNode, wallet, fpc.address, {
        claimTxSender: alice,
        produceL2Block: mineBlock,
        loggerName: 'test:canonical-fund',
      });

      /** Sends one sponsored call and returns alice's balance change and the fee ceiling it was charged. */
      const sponsor = async (paymentMethod: FPCFeePaymentMethod | PrivateMintAndPayFeePaymentMethod) => {
        const { result: before } = await fpc.methods.balance_of(alice).simulate({ from: alice });
        const call = token.methods.mint_privately(alice, alice, 1n);
        const gasSettings = await estimateGasSettings(call, { aztecNode, from: alice, paymentMethod });
        const { receipt } = await call.send({ from: alice, fee: { paymentMethod, gasSettings } });
        expect(receipt.hasExecutionSucceeded()).toBe(true);
        const { result: after } = await fpc.methods.balance_of(alice).simulate({ from: alice });
        return { change: after - before, maxGasCost: maxGasCostFor(gasSettings.maxFeesPerGas, gasSettings.gasLimits) };
      };

      const salt = Fr.random();
      const { secret, claimAmount, leafIndex } = await bridgeForMint(aztecNode, fpc.address, alice, salt, mineBlock, {
        loggerName: 'test:canonical-mint',
      });
      const minted = await sponsor(
        new PrivateMintAndPayFeePaymentMethod(fpc.address, claimAmount, secret, salt, leafIndex),
      );
      expect(minted.change).toBe(claimAmount - minted.maxGasCost);

      const spent = await sponsor(new FPCFeePaymentMethod(fpc.address));
      expect(spent.change).toBe(-spent.maxGasCost);
    },
    TEST_TIMEOUT,
  );
});
