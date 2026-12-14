import { bytesToHex } from '../../util/bytes';
import { sparkClaimSigningPayload } from './spark-claim-payload';

/**
 * The rule for `signMessage` (owner decision of 2026-12-14): **the device signs only the claim message it built
 * itself, and rejects everything else.** The rule and every test of it are described in one place each: the section
 * "Claim signature rule" of `packages/wallet/README.md` and `src/__tests__/spark/spark-claim-rule.test.ts`.
 *
 * How it holds:
 *
 * 1. The device never reads a message it is given. When it has answered a `prepareClaim`, it builds the signing
 *    payload of that claim package itself (`sparkClaimSigningPayload`: from the request it answered and its own
 *    answer) and keeps it here as an open claim, together with the job it was prepared in.
 * 2. A `signMessage` is signed only when its bytes are, byte for byte and in full length, such an open claim, and the
 *    request comes in the same job: `claim`, or the same `send` of this device.
 * 3. An open claim is used up before the signer is called, so it is signed at most once.
 */

/** The jobs in which a transfer to this wallet is claimed: `claim`, and a `send` (the end of its leaf swap). */
export const SPARK_CLAIM_JOBS: readonly string[] = ['claim', 'send'];

/** Open claims kept at a time; the oldest is dropped first, and a dropped claim is never signed. */
export const SPARK_MAX_OPEN_CLAIMS = 50;

/** One job of the sync service: its kind and, for a send, the id of the send. */
function jobKey(job: string, jobRef: string | null): string {
  return JSON.stringify([job, jobRef]);
}

export class SparkClaimRule {
  /** Open claims: the signing payload (lower-case hex) the device built, and the job it was prepared in. */
  private readonly open = new Map<string, string>();

  /**
   * The device answered a `prepareClaim` in `job`: `request` is the first argument of the call, `answer` what its
   * signer answered. Opens one claim: the payload built from the two. Nothing is opened in another job than a claim
   * job, or when request and answer are not a claim package the device can build the payload of.
   */
  prepared(job: string, jobRef: string | null, request: unknown, answer: unknown): void {
    if (!SPARK_CLAIM_JOBS.includes(job)) return;
    const payload = sparkClaimSigningPayload(request, answer);
    if (!payload) return;
    const key = bytesToHex(payload);
    this.open.delete(key);
    this.open.set(key, jobKey(job, jobRef));
    if (this.open.size > SPARK_MAX_OPEN_CLAIMS) this.open.delete(this.open.keys().next().value as string);
  }

  /**
   * Whether `message` may be signed in `job`: only when it is exactly an open claim (every byte, nothing more and
   * nothing less) and `job` is the job that claim was prepared in.
   */
  allows(job: string, jobRef: string | null, message: Uint8Array): boolean {
    return this.open.get(bytesToHex(message)) === jobKey(job, jobRef);
  }

  /**
   * Uses the open claim of `message` up. The session calls it before the signer signs, so a claim is signed at most
   * once, also when the signer fails or its answer is lost: a new signature needs a new `prepareClaim`.
   */
  use(message: Uint8Array): void {
    this.open.delete(bytesToHex(message));
  }

  /** Takes back the claim of a `prepareClaim` whose answer never reached wallet-api (it was too large). */
  withdraw(request: unknown, answer: unknown): void {
    const payload = sparkClaimSigningPayload(request, answer);
    if (payload) this.open.delete(bytesToHex(payload));
  }

  /** How many claims are open. */
  get size(): number {
    return this.open.size;
  }
}
