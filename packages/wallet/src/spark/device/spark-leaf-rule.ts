/**
 * The leaves a request names, by the id the signing key of each is derived from: the id a FROST job names its leaf
 * with (`derivation.leafId.id`) and the `leafId` of the sign context of the request. Which hashes the device signs
 * for these leaves is the FROST rule (`spark-sighash-rule.ts`).
 */

function idOf(value: unknown): string | undefined {
  const id = (value as { id?: unknown } | null | undefined)?.id;
  return typeof id === 'string' ? id : undefined;
}

function leavesOf(request: unknown): unknown[] {
  const leaves = (request as { leaves?: unknown } | null | undefined)?.leaves;
  return Array.isArray(leaves) ? leaves : [];
}

/**
 * The leaves a `prepareClaim` request brings to this wallet, by the node id of each (`ExternalClaimLeafInput` of SDK
 * 0.28.3): the id the SDK derives the new signing key of the leaf from.
 */
export function sparkClaimLeafIds(request: unknown): string[] {
  return leavesOf(request)
    .map((leaf) => idOf((leaf as { nodeId?: unknown } | null)?.nodeId))
    .filter((id): id is string => id !== undefined);
}

/**
 * The leaves a `prepareTransfer` request gives away, by the id of the key each is held under
 * (`signingKey.derivedFrom` of `ExternalTransferLeafInput`, SDK 0.28.3): the key the SDK signs the refunds of the
 * transfer with. A leaf without it names no key and counts for nothing.
 */
export function sparkTransferLeafIds(request: unknown): string[] {
  return leavesOf(request)
    .map((leaf) => idOf((leaf as { signingKey?: { derivedFrom?: unknown } | null } | null)?.signingKey?.derivedFrom))
    .filter((id): id is string => id !== undefined);
}
