/**
 * The leaves a request names: a claim by the node id of each, a transfer by the id of the key each is held under.
 * These are the ids a FROST job names its leaf with; which hashes the device signs for them is the FROST rule
 * (`spark-sighash-rule.test.ts`).
 */
import { sparkClaimLeafIds, sparkTransferLeafIds } from '../../index';
import { claimLeaf, transferLeaf } from './fake-signers';

describe('the leaves a request names', () => {
  it('reads the leaves of a claim by node id and those of a transfer by the key they are held under', () => {
    expect(sparkClaimLeafIds({ leaves: [claimLeaf('a'), claimLeaf('b')] })).toEqual(['a', 'b']);
    expect(sparkTransferLeafIds({ leaves: [transferLeaf('a'), transferLeaf('b', 'k')] })).toEqual(['a', 'k']);
    expect(sparkClaimLeafIds({ leaves: [transferLeaf('a', 'k')] })).toEqual(['a']);
    // A claim names its leaves by node id only, whatever else a leaf of it carries.
    const dressed = { ...claimLeaf('c'), signingKey: { derivedFrom: { id: 'key-c' } } };
    expect(sparkClaimLeafIds({ leaves: [dressed] })).toEqual(['c']);
  });

  it('reads nothing from a request or a leaf that is none', () => {
    const malformed = [
      null,
      undefined,
      'x',
      7,
      {},
      { leaves: null },
      { leaves: 'ab' },
      { leaves: { 0: claimLeaf('a') } },
    ];
    for (const request of malformed) {
      expect(sparkClaimLeafIds(request)).toEqual([]);
      expect(sparkTransferLeafIds(request)).toEqual([]);
    }
    const leaves = [null, 'a', {}, { nodeId: null }, { nodeId: {} }, { nodeId: { id: 7 } }, { nodeId: 'a' }];
    expect(sparkClaimLeafIds({ leaves })).toEqual([]);
    const keys = [null, {}, { signingKey: null }, { signingKey: {} }, { signingKey: { derivedFrom: { id: 7 } } }];
    expect(sparkTransferLeafIds({ leaves: keys })).toEqual([]);
    expect(sparkTransferLeafIds({ leaves: [claimLeaf('a')] })).toEqual([]);
  });
});
