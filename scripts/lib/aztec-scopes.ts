/**
 * Where Aztec lives on npm and git, and the pure rules the bump/release tooling applies to it.
 *
 * Aztec 6 moved `@aztec/*` to `@aztec-labs/*` (+ `@aztec-foundation/*` for the foundation-built
 * packages) and aztec-nr to its own repo. Every consumer of these constants must treat the
 * legacy names as an error, never as a synonym: a stale `@aztec/*` pin resolves to an
 * old-world package and would otherwise publish silently.
 */

export const LABS_SCOPE = '@aztec-labs/';
export const FOUNDATION_SCOPE = '@aztec-foundation/';

/**
 * The two exact versions every Aztec-scoped pin follows: `@aztec-labs/*` → `aztecVersion`,
 * `@aztec-foundation/*` → `aztecFoundationVersion` (upstream versions the two scopes separately
 * since 6.0.0-rc.3, which depends on foundation 6.0.0-rc.6).
 */
export interface AztecVersions {
  aztecVersion: string;
  aztecFoundationVersion: string;
}
export const LEGACY_SCOPE = '@aztec/';
/** The only legacy name allowed: Aztec 5 through 6.0.0-rc.3 aliased viem to this fork. */
export const ALLOWED_LEGACY_ALIAS = { name: 'viem', target: '@aztec/viem' } as const;

export const AZTEC_NR_GIT = 'https://github.com/aztec-labs-eng/aztec-nr';
export const LEGACY_AZTEC_NR_GITS = [
  'https://github.com/AztecProtocol/aztec-packages',
  'https://github.com/AztecProtocol/aztec-nr',
] as const;

export const EXACT_SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.]+)?$/;
export const MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

/** The exact version `name` must be pinned to; undefined outside both Aztec scopes. */
export function pinnedVersion(name: string, v: AztecVersions): string | undefined {
  if (name.startsWith(LABS_SCOPE)) return v.aztecVersion;
  if (name.startsWith(FOUNDATION_SCOPE)) return v.aztecFoundationVersion;
  return undefined;
}

/** Both versions from the root `package.json` `config`; a missing or non-exact one is fatal. */
export function readAztecVersions(config: unknown): AztecVersions {
  const c = (config ?? {}) as Record<string, unknown>;
  for (const key of ['aztecVersion', 'aztecFoundationVersion'] as const) {
    const v = c[key];
    if (typeof v !== 'string' || !EXACT_SEMVER.test(v))
      throw new Error(`root config.${key} is not an exact version: ${v}`);
  }
  return { aztecVersion: c.aztecVersion as string, aztecFoundationVersion: c.aztecFoundationVersion as string };
}

/**
 * The single `@aztec-foundation/*` version a labs package depends on. None, several, or a
 * non-exact spec is an error: the foundation target must be read from upstream, never guessed.
 */
export function foundationVersionOf(parent: string, deps: Record<string, string>): string | { error: string } {
  const specs = new Set(
    Object.entries(deps)
      .filter(([name]) => name.startsWith(FOUNDATION_SCOPE))
      .map(([, spec]) => spec),
  );
  const [only] = specs;
  if (specs.size !== 1 || !only || !EXACT_SEMVER.test(only)) {
    return { error: `${parent}: expected one exact ${FOUNDATION_SCOPE}* version, found [${[...specs].join(', ')}]` };
  }
  return only;
}
export const isLegacyName = (name: string): boolean => name.startsWith(LEGACY_SCOPE);

/**
 * `npm:<target>[@<version>]` → its parts; undefined for a non-alias spec. An omitted or empty
 * version comes back as `''` rather than undefined: npm installs it as `*`, so callers must
 * see it and refuse it, not skip it.
 */
export function parseAlias(spec: string): { target: string; version: string } | undefined {
  const m = /^npm:((?:@[^/@]+\/)?[^@]+)(?:@(.*))?$/i.exec(spec);
  return m?.[1] ? { target: m[1], version: m[2] ?? '' } : undefined;
}

/** npm reads the alias protocol case-insensitively (`NPM:` works), so every check must too. */
export const isAliasSpec = (spec: string): boolean => /^npm:/i.test(spec);

const normalizeGit = (url: string): string => url.replace(/\/+$/, '');

/** The `git = "..."` URL on a Nargo.toml dependency line, trailing slashes stripped. */
export function nargoGitUrl(line: string): string | undefined {
  const m = /\bgit\s*=\s*"([^"]+)"/.exec(line);
  return m?.[1] ? normalizeGit(m[1]) : undefined;
}

/**
 * Rewrites the aztec-nr tag on one Nargo.toml line. Lines for other git deps (noir-lang crates)
 * pass through untouched; a line still pointing at a legacy aztec-nr home is an error because
 * upstream publishes no v6+ tags there — the sweep would produce an uncompilable manifest.
 */
export function sweepNargoLine(line: string, target: string): { line: string; error?: string } {
  const url = nargoGitUrl(line);
  if (!url) return { line };
  if ((LEGACY_AZTEC_NR_GITS as readonly string[]).includes(url)) {
    return { line, error: `legacy aztec-nr git URL ${url} — move the dependency to ${AZTEC_NR_GIT}` };
  }
  if (url !== AZTEC_NR_GIT) return { line };
  return { line: line.replace(/\btag\s*=\s*"v[0-9][^"]*"/, `tag = "v${target}"`) };
}

/**
 * The aztec-nr version a package's contract compiles with: the bump target, unless the package ships a frozen
 * contract, whose canonical-deployment.json then names it. A record without an exact version is an error: falling
 * back to the target would move the contract's address.
 */
export function contractVersionOf(record: unknown, target: string): string | { error: string } {
  if (record === undefined) return target;
  const version = (record as { aztecVersion?: unknown } | null)?.aztecVersion;
  if (typeof version === 'string' && EXACT_SEMVER.test(version)) return version;
  return { error: `canonical-deployment.json has no exact aztecVersion (found ${JSON.stringify(version)})` };
}

/**
 * One edge of the registry closure walk. An Aztec-scoped dependency pinned to anything other
 * than its scope's target means upstream split a scope across versions; that must stop the bump
 * rather than install two copies.
 */
export function closureEdge(
  parent: string,
  dep: string,
  spec: string,
  targets: AztecVersions,
): { name: string; version: string } | { error: string } | undefined {
  const diverged = (name: string, version: string, target: string) => ({
    error: `${parent} depends on ${name}@${version}, which this bump's ${target} does not satisfy — upstream versions diverged within a scope`,
  });
  if (isAliasSpec(spec)) {
    const alias = parseAlias(spec);
    if (!alias) return { error: `${parent}: unparseable alias ${dep}@${spec}` };
    const target = pinnedVersion(alias.target, targets);
    if (target !== undefined) {
      return alias.version === target
        ? { name: alias.target, version: target }
        : diverged(alias.target, alias.version, target);
    }
    if (alias.target === ALLOWED_LEGACY_ALIAS.target) {
      return EXACT_SEMVER.test(alias.version)
        ? { name: alias.target, version: alias.version }
        : { error: `${parent}: ${dep} aliases ${alias.target}@${alias.version || '*'}, not an exact version` };
    }
    return undefined;
  }
  const target = pinnedVersion(dep, targets);
  if (target === undefined) return undefined;
  // A range (`^5.0.1`, `*`) is only an edge to the target when bun would actually pick it.
  if (spec !== target && !(!EXACT_SEMVER.test(spec) && Bun.semver.satisfies(target, spec))) {
    return diverged(dep, spec, target);
  }
  return { name: dep, version: target };
}

export interface PublishRow {
  name: string;
  version: string;
  /** ISO publish time from the registry; undefined when the registry did not return one. */
  publishedAt: string | undefined;
}

/**
 * Names whose resolved version is still inside the min-age window. An unknown publish time is
 * an error: treating it as "old enough" would exempt nothing and let bun fail later, but treating
 * it as "young" would exempt a package nobody could date — neither is a decision to make silently.
 */
export function youngNames(rows: readonly PublishRow[], nowMs: number, minAgeMs = MIN_AGE_MS): string[] {
  const unknown = rows.filter((r) => !r.publishedAt || Number.isNaN(Date.parse(r.publishedAt)));
  if (unknown.length > 0) {
    throw new Error(`no publish time for: ${unknown.map((r) => `${r.name}@${r.version}`).join(', ')}`);
  }
  const young = rows.filter((r) => nowMs - Date.parse(r.publishedAt as string) < minAgeMs).map((r) => r.name);
  return [...new Set(young)].sort();
}

/**
 * Resolved `name -> versions` for every Aztec-scoped package in bun.lock. Legacy `@aztec/*`
 * entries are included on purpose: the viem alias resolves there, and any other legacy
 * package upstream still pulls belongs in the supply-chain report rather than out of it.
 */
export function lockfilePairs(lockText: string): Map<string, string[]> {
  const pairs = new Map<string, string[]>();
  const re = /"(@aztec(?:-labs|-foundation)?\/[a-z0-9._-]+)@([0-9][^"]*)"/gi;
  for (const m of lockText.matchAll(re)) {
    const [, name, version] = m;
    if (!name || !version) continue;
    const list = pairs.get(name) ?? [];
    if (!list.includes(version)) list.push(version);
    pairs.set(name, list);
  }
  return new Map([...pairs.entries()].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * bun.lock against both config versions: every Aztec-scoped package must RESOLVE at its scope's
 * target, every Aztec-scoped install slot must hold that same package (an `overrides` alias can
 * put a fork there), and every locked package's own Aztec-scoped dependency SPECS must ask for the
 * target too. The last check catches an override that forces a version the labs release never
 * declared, with config and pins hand-edited to match.
 */
export function lockfileScopeErrors(lockText: string, targets: AztecVersions): string[] {
  const lock = Bun.JSONC.parse(lockText) as { packages?: Record<string, unknown[]> };
  const errors: string[] = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    const ident = String(entry[0]);
    // A scoped name holds '@' only at index 0; git/tarball versions may contain more.
    const at = ident.indexOf('@', 1);
    const [name, version] = [ident.slice(0, at), ident.slice(at + 1)];
    // Keys are install paths (`parent/child`); the slot is the last package name in it.
    const slot = /((?:@[^/]+\/)?[^/]+)$/.exec(key)?.[1] ?? key;
    if (pinnedVersion(slot, targets) !== undefined && slot !== name) {
      errors.push(`bun.lock installs ${ident} in the ${slot} slot`);
    }
    const target = pinnedVersion(name, targets);
    if (target !== undefined && version !== target) {
      errors.push(`bun.lock resolves ${ident}, expected ${name}@${target}`);
    }
    // npm tuples are [ident, registry, meta, integrity]; folder/tarball/git ones carry meta at index 1.
    const meta = entry.slice(1).find((x): x is LockMeta => typeof x === 'object' && x !== null);
    for (const section of ['dependencies', 'optionalDependencies', 'peerDependencies'] as const) {
      for (const [dep, spec] of Object.entries(meta?.[section] ?? {})) {
        const edge = closureEdge(ident, dep, spec, targets);
        if (edge && 'error' in edge) errors.push(`bun.lock: ${edge.error}`);
      }
    }
  }
  return errors;
}

type LockMeta = Partial<Record<'dependencies' | 'optionalDependencies' | 'peerDependencies', Record<string, string>>>;
