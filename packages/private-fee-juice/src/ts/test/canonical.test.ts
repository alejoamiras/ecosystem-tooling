import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AztecAddress } from '@aztec-labs/aztec.js/addresses';
import {
  getContractClassFromArtifact,
  getContractInstanceFromInstantiationParams,
} from '@aztec-labs/aztec.js/contracts';
import { Fr } from '@aztec-labs/aztec.js/fields';
import { PublicKeys } from '@aztec-labs/aztec.js/keys';
import { describe, expect, it } from 'vitest';
import { PrivateFPCContractArtifact } from '../../artifacts/PrivateFPC.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const pkgRoot = join(__dirname, '../../..');
const canonical = JSON.parse(readFileSync(join(pkgRoot, 'canonical-deployment.json'), 'utf8'));

/**
 * canonical-deployment.json is the single source of truth for the published PrivateFPC
 * address (README embeds it; funds bridged to a stale address are unrecoverable). A hand
 * transcription can pass every other gate, so this asserts the committed address against
 * the same derivation `bun run compute` uses, from the actual compiled artifact.
 */
describe('canonical-deployment.json matches the staged artifact', () => {
  it('names the frozen build: file, compiler version, class and aztec-nr tags', async () => {
    const bytes = readFileSync(join(pkgRoot, 'target/private_contract-PrivateFPC.json'));
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(canonical.artifactSha256);
    expect(JSON.parse(bytes.toString()).aztec_version).toBe(canonical.aztecVersion);
    expect((await getContractClassFromArtifact(PrivateFPCContractArtifact)).id.toString()).toBe(canonical.classId);

    const tags = readdirSync(join(pkgRoot, 'src/nr'), { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('Nargo.toml'))
      .flatMap((file) => readFileSync(join(pkgRoot, 'src/nr', file), 'utf8').split('\n'))
      .filter((line) => line.includes('/aztec-nr"'))
      .map((line) => /\btag\s*=\s*"([^"]*)"/.exec(line)?.[1]);
    expect(new Set(tags)).toEqual(new Set([`v${canonical.aztecVersion}`]));
  });

  // Literals, so a record regenerated together with the file cannot agree with itself. Changing one is the
  // OWNER'S decision: a new address splits the anonymity set, and a new hash breaks consumers that pin it.
  it('is the address and file the owner froze', () => {
    expect(canonical.expectedAddress).toBe('0x0516ebb4f9c7988eb3cf6dd9459a47556f7a92db06b17cfa47ffb37fd35c6915');
    expect(canonical.artifactSha256).toBe('bc1e27b0cfb48c8c1483071453288a27e302283c5da5fa40869a179a41079bde');
  });

  it('expectedAddress derives from the artifact + canonical salt', async () => {
    const instance = await getContractInstanceFromInstantiationParams(PrivateFPCContractArtifact, {
      constructorArgs: [],
      salt: Fr.fromString(canonical.salt),
      publicKeys: PublicKeys.default(),
      deployer: AztecAddress.ZERO,
    });
    expect(instance.address.toString()).toBe(canonical.expectedAddress);
  });

  it('README "Current canonical" line embeds the canonical address exactly', () => {
    const readme = readFileSync(join(pkgRoot, 'README.md'), 'utf8');
    // Anchored to the display line, not readme-wide includes — the correct address
    // surviving in prose elsewhere must not mask a wrong displayed value.
    const line = readme.split('\n').find((l) => l.includes('Current canonical'));
    expect(line, 'README lost its "Current canonical" line').toBeDefined();
    expect(
      line?.includes(canonical.expectedAddress),
      `README "Current canonical" line drifted from canonical-deployment.json (${canonical.expectedAddress})`,
    ).toBe(true);
  });
});
