import { describe, expect, it } from 'vitest';
import { artifactDifferences } from '../../../scripts/contract-artifact.js';

const artifact = () => ({
  aztec_version: '6.0.0',
  functions: [{ name: 'mint', bytecode: 'H4sIAAAA', abi: { return_type: null }, is_unconstrained: false }],
  file_map: { '50': { path: '/home/a/src/main.nr', source: 'fn mint() {}' } },
});

describe('artifactDifferences', () => {
  it('ignores the build machine paths, and nothing else', () => {
    const other = artifact();
    other.file_map['50'].path = '/home/b/src/main.nr';
    expect(artifactDifferences(artifact(), other)).toEqual([]);

    other.functions[0]!.bytecode = 'H4sIAAAB';
    other.functions[0]!.is_unconstrained = true;
    other.file_map['50'].source = 'fn mint() { }';
    expect(artifactDifferences(artifact(), other)).toEqual([
      'functions.0.bytecode',
      'functions.0.is_unconstrained',
      'file_map.50.source',
    ]);
  });

  it('reports a field or a function that only one side has', () => {
    const other = artifact();
    other.functions.push({ ...other.functions[0]!, name: 'extra' });
    expect(artifactDifferences(artifact(), other)).toEqual(['functions.1']);
    expect(artifactDifferences({ ...artifact(), transpiled: true }, artifact())).toEqual(['transpiled']);
  });
});
