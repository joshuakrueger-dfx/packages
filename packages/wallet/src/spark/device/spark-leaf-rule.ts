/**
 * The rule for `signFrost` and `signLeafRefundSpend` (deny by default): **the device gives a FROST share or a refund
 * signature only for a leaf it has seen in a request it accepted in the same job.** The rule is described in the
 * section "FROST rule" of `packages/wallet/README.md`; its tests are `src/__tests__/spark/spark-leaf-rule.test.ts`.
 *
 * Both calls sign a hash the device cannot read (the sighash of a transaction it does not see) with the signing key
 * of the leaf the call names. Without a rule the device would sign any hash for any leaf whenever a job runs. What it
 * can know is which leaves a job is about: a job moves leaves only through a request that names them, and the device
 * accepts such a request only under its own rules.
 *
 * - `prepareClaim` (jobs `claim` and `send`): the leaves the claim brings to this wallet. The SDK signs their refunds
 *   (and renews their timelocks) with the key derived from the node id of each (`sign_claim_refunds`,
 *   `crates/spark/src/services/transfer.rs` of SDK 0.28.3).
 * - `prepareTransfer` as a sign request (the leaf swap with the pinned SSP): the leaves it gives away. The SDK signs
 *   their refunds with the key each leaf is held under, `signingKey.derivedFrom` of the leaf, and for a swap with an
 *   adaptor (`submit_swap`, `services/swap.rs`).
 * - The package of a send the user confirmed, which the device signs itself: kept by the session with the send, not
 *   here ({@link sparkTransferLeafIds}).
 *
 * The leaves of sign requests live as long as the open claims: the session starts with a new, empty rule whenever it
 * closes its signer or announces a session again.
 */

/** Jobs whose leaves are kept at a time; the one that saw a leaf longest ago is dropped first. */
export const SPARK_MAX_LEAF_JOBS = 64;

/**
 * Leaves kept per job; the one seen longest ago is dropped first. wallet-api asks a device to sign for at most 48
 * leaves at once, and the FROST jobs of a request follow it directly.
 */
export const SPARK_MAX_JOB_LEAVES = 1024;

/** One job of the sync service: its kind and, for a send or receive, the id of the request. */
function jobKey(job: string, jobRef: string | null): string {
  return JSON.stringify([job, jobRef]);
}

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

export class SparkLeafRule {
  /** Per job, the leaves seen in it and whether each was seen in a leaf swap (which alone signs with an adaptor). */
  private readonly jobs = new Map<string, Map<string, boolean>>();

  /**
   * The device answered `method` in `job`: `request` is the first argument of the call. Remembers the leaves it
   * names for that job. Only `prepareClaim` and `prepareTransfer` name leaves; other methods add nothing.
   */
  answered(job: string, jobRef: string | null, method: string, request: unknown): void {
    const swap = method === 'prepareTransfer';
    if (!swap && method !== 'prepareClaim') return;
    const ids = swap ? sparkTransferLeafIds(request) : sparkClaimLeafIds(request);
    if (ids.length === 0) return;
    const key = jobKey(job, jobRef);
    const leaves = this.jobs.get(key) ?? new Map<string, boolean>();
    // The job that saw a leaf last is the newest.
    this.jobs.delete(key);
    this.jobs.set(key, leaves);
    for (const id of ids) {
      // The request that named a leaf last decides what it is: a leaf swapped away, or a leaf claimed.
      leaves.delete(id);
      leaves.set(id, swap);
      if (leaves.size > SPARK_MAX_JOB_LEAVES) leaves.delete(leaves.keys().next().value as string);
    }
    if (this.jobs.size > SPARK_MAX_LEAF_JOBS) this.jobs.delete(this.jobs.keys().next().value as string);
  }

  /**
   * Takes back what {@link answered} remembered for a request whose answer never reached wallet-api (it was too
   * large): the sync service got no answer, so no job of it goes on to sign for these leaves.
   */
  withdraw(job: string, jobRef: string | null, method: string, request: unknown): void {
    const leaves = this.jobs.get(jobKey(job, jobRef));
    if (!leaves) return;
    const ids = method === 'prepareTransfer' ? sparkTransferLeafIds(request) : sparkClaimLeafIds(request);
    for (const id of ids) leaves.delete(id);
  }

  /**
   * Whether the device signs for `leafId` in `job`: only when a request it answered in exactly this job named the
   * leaf, and with an adaptor only when that request was a leaf swap.
   */
  allows(job: string, jobRef: string | null, leafId: string, adaptor: boolean): boolean {
    const swapped = this.jobs.get(jobKey(job, jobRef))?.get(leafId);
    return adaptor ? swapped === true : swapped !== undefined;
  }

  /** How many jobs have leaves. */
  get size(): number {
    return this.jobs.size;
  }
}
