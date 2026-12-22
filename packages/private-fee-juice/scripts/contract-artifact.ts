/**
 * The published PrivateFPC is a frozen build: its bytes derive the address where every user shares one
 * anonymity set, and a later aztec-nr compiles the same source to another address.
 * canonical-deployment.json names that build; contract-artifacts/<aztecVersion>/ holds it.
 *
 *   stage    puts the frozen file into an empty target/ (no toolchain)
 *   rebuild  proves the file is what src/nr compiles to (needs the CONTRACT's Aztec toolchain)
 *   vks      proves the SDK's prover still derives its verification keys (needs config.aztecVersion)
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const record: { aztecVersion: string; artifactSha256: string } = readJson(join(pkgRoot, 'canonical-deployment.json'));
const FILE = 'private_contract-PrivateFPC.json';
const frozen = join(pkgRoot, 'contract-artifacts', record.aztecVersion, FILE);
const target = join(pkgRoot, 'target');

/** JSON paths where two artifacts differ. `file_map.*.path` is skipped: it holds the build machine's own paths. */
export function artifactDifferences(a: unknown, b: unknown, path = ''): string[] {
  if (a === b || /^file_map\.[^.]+\.path$/.test(path)) return [];
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) {
    return [path];
  }
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>];
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].flatMap((key) =>
    artifactDifferences(x[key], y[key], path ? `${path}.${key}` : key),
  );
}

function assertSame(candidate: string, what: string): void {
  const diff = artifactDifferences(readJson(frozen), readJson(candidate));
  if (diff.length > 0) throw new Error(`${what} differs from the frozen file at: ${diff.slice(0, 10).join(', ')}`);
}

function assertToolchain(expected: string): void {
  const actual = execFileSync('aztec', ['--version'], { encoding: 'utf8' }).trim();
  if (actual !== expected) throw new Error(`needs the Aztec ${expected} toolchain, but \`aztec\` on PATH is ${actual}`);
}

function stage(): void {
  const sha256 = createHash('sha256').update(readFileSync(frozen)).digest('hex');
  if (sha256 !== record.artifactSha256) {
    throw new Error(`the frozen file has sha256 ${sha256}, canonical-deployment.json says ${record.artifactSha256}`);
  }
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target);
  copyFileSync(frozen, join(target, FILE));
}

function rebuild(): void {
  assertToolchain(record.aztecVersion);
  // `aztec compile` skips when target/ is newer than the sources: a staged file would be compared with itself.
  rmSync(target, { recursive: true, force: true });
  try {
    execFileSync('aztec', ['compile'], { cwd: pkgRoot, stdio: 'inherit' });
    assertSame(join(target, FILE), 'the contract compiled from src/nr');
    stage();
  } catch (error) {
    rmSync(target, { recursive: true, force: true });
    throw error;
  }
}

function vks(): void {
  assertToolchain(readJson(join(pkgRoot, '../../package.json')).config.aztecVersion);
  const bb = join(dirname(execFileSync('sh', ['-c', 'command -v aztec'], { encoding: 'utf8' }).trim()), 'aztec-bb');
  const dir = mkdtempSync(join(tmpdir(), 'pfj-vks-'));
  try {
    const copy = join(dir, FILE);
    copyFileSync(frozen, copy);
    execFileSync(bb, ['aztec_process', '-i', copy, '-f'], { stdio: 'inherit' });
    assertSame(copy, 'the artifact reprocessed by the current prover');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const command = { stage, rebuild, vks }[process.argv[2] ?? ''];
  if (!command) {
    console.error('usage: contract-artifact.ts stage | rebuild | vks');
    process.exit(1);
  }
  try {
    command();
    console.log(`contract-artifact: ${process.argv[2]} OK (PrivateFPC, Aztec ${record.aztecVersion})`);
  } catch (error) {
    console.error(`contract-artifact: ${process.argv[2]} FAILED: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }
}
