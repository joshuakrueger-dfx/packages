import { sha256 } from '@noble/hashes/sha2';
import { bytesToHex, isBytes, utf8ToBytes } from '../../util/bytes';
import { sparkTransferLeafIds } from './spark-leaf-rule';

/**
 * The rule for `prepareClaim` and the leaves of the wallet (deny by default): **the device prepares no claim that
 * names a leaf it knows the wallet to hold.** The rule is described in the section "Held leaf rule" of
 * `packages/wallet/README.md`; its tests are `src/__tests__/spark/spark-held-leaf-rule.test.ts`.
 *
 * `prepareClaim` takes a leaf id and a key ciphertext from the request, opens the ciphertext, and hands the pinned
 * operators the shares of "that key minus the wallet's own key for the leaf id". For a leaf that comes in, the own
 * key is new and unused. For a leaf the wallet holds already, it is the key the leaf is held under: a forged claim
 * that names such a leaf, with a key the forger chose, makes the device send out shares that give that key away to
 * whoever collects a threshold of them.
 *
 * What the device knows about its leaves by itself, without asking anyone: nothing but what passed through its own
 * signer since `connect`. It stores no wallet data and talks to no operator; the list of leaves wallet-api could
 * give is the word of the party the rule is meant to bind. So the rule keeps, in memory and for one `connect`:
 *
 * - every leaf of a `prepareClaim` the signer answered, with the transfer it came with and a digest of its key
 *   ciphertext and sender signature. The wallet holds that leaf from then on. The same claim may be prepared again
 *   (the SDK repeats a claim that did not go through, with the same bytes); a claim that names the leaf for another
 *   transfer, or with another ciphertext or signature, is refused;
 * - every leaf of a transfer the signer signed (the package of a confirmed send, or a leaf swap). The device cannot
 *   know whether that transfer went through, so the wallet may still hold the leaf: a claim that names it is refused.
 *
 * A leaf the wallet held before this `connect` is not known here, and nothing on the device can tell such a leaf
 * from one that comes in: for those the rule does not bind.
 */

/** Leaves kept at a time; the one known longest is dropped first. */
export const SPARK_MAX_HELD_LEAVES = 8192;

/** How a leaf is known: the claim it came with, or given away in a transfer this device signed. */
type Held = { claim: string } | 'given';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && !isBytes(value);
}

/** A byte field of the SDK as a list of numbers, whichever form it arrived in. */
function bytesOf(value: unknown): unknown {
  return isBytes(value) ? Array.from(value) : value;
}

/** The leaves of a `prepareClaim` request: the id of each and the fingerprint of the claim it is part of. */
function claimLeaves(request: unknown): { id: string; claim: string }[] {
  if (!isRecord(request) || !Array.isArray(request.leaves)) return [];
  const leaves: { id: string; claim: string }[] = [];
  for (const leaf of request.leaves as unknown[]) {
    if (!isRecord(leaf) || !isRecord(leaf.nodeId) || typeof leaf.nodeId.id !== 'string') continue;
    const text = JSON.stringify([request.transferId, bytesOf(leaf.leafKeyCiphertext), bytesOf(leaf.senderSignature)]);
    leaves.push({ id: leaf.nodeId.id, claim: bytesToHex(sha256(utf8ToBytes(text))) });
  }
  return leaves;
}

/** The node ids of the leaves a `prepareTransfer` request gives away. */
function transferNodeIds(request: unknown): string[] {
  if (!isRecord(request) || !Array.isArray(request.leaves)) return [];
  return (request.leaves as unknown[])
    .map((leaf) => (isRecord(leaf) && isRecord(leaf.nodeId) ? leaf.nodeId.id : undefined))
    .filter((id): id is string => typeof id === 'string');
}

export class SparkHeldLeafRule {
  private readonly leaves = new Map<string, Held>();

  private keep(id: string, held: Held): void {
    this.leaves.delete(id);
    this.leaves.set(id, held);
    if (this.leaves.size > SPARK_MAX_HELD_LEAVES) this.leaves.delete(this.leaves.keys().next().value as string);
  }

  /**
   * Whether the device prepares the claim `request` (the first argument of `prepareClaim`): not when one of its
   * leaves is a leaf the device gave away in a transfer it signed, a leaf it claimed with another transfer,
   * ciphertext or signature, or a leaf the request itself names twice in different ways.
   */
  allows(request: unknown): boolean {
    const seen = new Map<string, string>();
    for (const { id, claim } of claimLeaves(request)) {
      const held = this.leaves.get(id);
      if (held === 'given') return false;
      if ((held?.claim ?? claim) !== claim) return false;
      if ((seen.get(id) ?? claim) !== claim) return false;
      seen.set(id, claim);
    }
    return true;
  }

  /** The signer answered the `prepareClaim` request `request`: the wallet holds its leaves from now on. */
  claimed(request: unknown): void {
    for (const { id, claim } of claimLeaves(request)) this.keep(id, { claim });
  }

  /**
   * The signer signed the transfer `request` (the first argument of `prepareTransfer`): its leaves are named by the
   * node id and by the id of the key each is held under. Whether the transfer went through the device cannot know.
   */
  givenAway(request: unknown): void {
    for (const id of [...transferNodeIds(request), ...sparkTransferLeafIds(request)]) this.keep(id, 'given');
  }

  /** How many leaves are known. */
  get size(): number {
    return this.leaves.size;
  }
}
