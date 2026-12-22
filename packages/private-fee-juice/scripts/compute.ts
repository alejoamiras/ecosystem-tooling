import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import { getContractInstanceFromInstantiationParams } from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { PublicKeys } from '@aztec-labs/aztec.js/keys';

import { PrivateFPCContractArtifact } from '../src/artifacts/PrivateFPC.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const readJson = (path: string) => JSON.parse(readFileSync(join(__dirname, path), 'utf-8'));
const canonical = readJson('../canonical-deployment.json');
const sdkVersion = readJson('../package.json').peerDependencies['@aztec-labs/aztec.js'];

async function computePrivateAddress(salt: Fr): Promise<AztecAddress> {
  const instance = await getContractInstanceFromInstantiationParams(PrivateFPCContractArtifact, {
    constructorArgs: [],
    salt,
    publicKeys: PublicKeys.default(),
    deployer: AztecAddress.ZERO,
  });
  return instance.address;
}

async function main() {
  const saltEnv = process.env.PRIVATE_FPC_SALT;
  if (!saltEnv) {
    console.error('Error: PRIVATE_FPC_SALT is required. Set it in your .env file.');
    process.exit(1);
  }
  const salt = Fr.fromString(saltEnv);
  const address = await computePrivateAddress(salt);

  console.log(`
========================================
  PrivateFPC
========================================
  Address:            ${address.toString()}
  Salt:               ${salt.toString()}
  Compiled with Aztec: ${canonical.aztecVersion} (frozen build)
  Canonical address:  ${canonical.expectedAddress}

  No deployment needed — fully private, deterministic address.

  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
  !!              DANGER                !!
  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

  This address belongs to THESE compiled bytes and THIS salt.

  Another build of the contract, or another salt, has a COMPLETELY
  DIFFERENT address. If you bridge funds to the wrong address, they
  are PERMANENTLY LOST. There is no recovery mechanism.

  BEFORE sending any funds:
  - Compare the address above with the canonical one, unless you
    chose your own salt on purpose.
  - Check that the network runs an Aztec version this contract is
    tested with: ${[...new Set([canonical.aztecVersion, sdkVersion])].join(' or ')} (on local networks). Another one,
    a later minor included, may not accept it:
    curl -s -X POST <NODE_URL> -H 'Content-Type: application/json' \\
      -d '{"jsonrpc":"2.0","method":"node_getNodeInfo","id":1,"params":[]}' \\
      | jq .result.nodeVersion
  !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

  Next steps to start using the FPC:

  1. Register the contract in your app's PXE:
     const fpc = await registerPrivateContract(wallet, salt);

  2. Fund the FPC's public FeeJuice balance so it can
     pay sequencer fees. On L1, call:
     FeeJuicePortal.depositToAztecPublic(
       _to=<FPC address>, _amount, _secretHash
     )
     Then on L2: FeeJuice.claim(fpcAddress, amount, secret, leafIndex)

  3. Users bridge FJ and mint FJ for fee sponsorship.
     See the README or SDK docs for the full flow.
========================================
`);
}

main().catch((error) => {
  console.error('Failed:', error);
  process.exit(1);
});
