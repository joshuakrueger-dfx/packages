/**
 * THE HELD LEAF RULE (README of this package, section "Held leaf rule"):
 *
 *   The device prepares no claim that names a leaf it knows the wallet to hold: a leaf of a claim its signer
 *   answered before (unless it is that same claim again), or a leaf of a transfer its signer signed.
 *
 * `prepareClaim` hands the operators shares of "the key in the request minus the wallet's own key for the leaf id".
 * For a leaf the wallet holds, a forged claim would give that key away.
 *
 * The tests run the real `SparkDeviceSession` with its policy and rules; wallet-api and the SDK's signer are fakes.
 */
import { decideSignRequest, SPARK_MAX_HELD_LEAVES, SparkHeldLeafRule } from '../../index';
import type { SparkSignContext } from '../../index';
import { claimLeaf, claimRequest, katKeys, transferLeaf } from './fake-signers';
import {
  CLAIM,
  preparedSend,
  REFUSED,
  SEND_1,
  sendJob,
  startSession,
  TRANSFER,
  useFakeClock,
  SEND_2,
} from './session-harness';

useFakeClock();

const FORGED = '01a26576-a3f9-7f03-8dc2-a1264c16bbb1';
const NEXT = '01a26576-a3f9-7f03-8dc2-a1264c16bbb2';
/** A leaf of a claim whose key ciphertext the forger chose. */
const forgedLeaf = (id: string) => ({ ...claimLeaf(id), leafKeyCiphertext: [9, 9, 9] });

describe('held leaf rule: a leaf of a claim the device answered', () => {
  it('prepares no claim that names it for another transfer or with another key, and repeats the same claim', async () => {
    const harness = await startSession();
    const { signers } = harness;
    expect(await harness.claim(CLAIM, ['leaf-a', 'leaf-b'])).toBe('signed');

    // Another transfer names a leaf the wallet holds since that claim.
    expect(await harness.claim(CLAIM, ['leaf-a'], FORGED)).toBe(REFUSED);
    // Next to a leaf that is new, and in the job of a send.
    expect(await harness.claim(CLAIM, ['leaf-n', 'leaf-b'], FORGED)).toBe(REFUSED);
    // The same transfer, with a key ciphertext or a sender signature that is not the one of the claim.
    expect(await harness.claim(CLAIM, [], TRANSFER, { leaves: [forgedLeaf('leaf-a')] })).toBe(REFUSED);
    expect(
      await harness.claim(CLAIM, [], TRANSFER, { leaves: [{ ...claimLeaf('leaf-a'), senderSignature: [1, 2, 4] }] }),
    ).toBe(REFUSED);
    expect(signers.sparkSigner.prepareClaim).toHaveBeenCalledTimes(1);

    // The claim itself, byte for byte: the SDK repeats a claim that did not go through.
    expect(await harness.claim(CLAIM, ['leaf-a', 'leaf-b'])).toBe('signed');
    expect(await harness.claim(CLAIM, ['leaf-b'])).toBe('signed');
    // A refused claim taught nothing: its new leaf is free for the transfer that really brings it.
    expect(await harness.claim(CLAIM, ['leaf-n'], NEXT)).toBe('signed');
    expect(signers.sparkSigner.prepareClaim).toHaveBeenCalledTimes(4);
    await harness.session.disconnect();
  });

  it('learns no leaf from a claim its signer failed', async () => {
    const harness = await startSession();
    harness.signers.sparkSigner.prepareClaim.mockRejectedValueOnce(new Error('the signer failed'));
    expect(await harness.claim(CLAIM, ['leaf-a'])).toBe('refused: invalid-request');
    expect(await harness.claim(CLAIM, ['leaf-a'], NEXT)).toBe('signed');
    // Now it is held, with the claim the signer answered.
    expect(await harness.claim(CLAIM, ['leaf-a'])).toBe(REFUSED);
    await harness.session.disconnect();
  });

  it('keeps what it knows over a pause and a failed round, and starts with nothing at a new connect', async () => {
    const harness = await startSession();
    expect(await harness.claim(CLAIM, ['leaf-a'])).toBe('signed');
    await harness.failRound();
    expect(await harness.claim(CLAIM, ['leaf-a'], FORGED)).toBe(REFUSED);
    harness.env.show(false);
    await harness.idle();
    harness.env.show(true);
    expect(await harness.claim(CLAIM, ['leaf-a'], FORGED)).toBe(REFUSED);

    // The limit of the rule: it knows what its signer answered since `connect`, and nothing from before.
    await harness.reconnect(katKeys());
    expect(await harness.claim(CLAIM, ['leaf-a'], FORGED)).toBe('signed');
    await harness.session.disconnect();
  });
});

describe('held leaf rule: a leaf of a transfer the device signed', () => {
  it('prepares no claim for a leaf of the package of a send the user confirmed', async () => {
    const harness = await startSession();
    harness.api.sparkSignSend.mockReturnValue(new Promise(() => undefined));
    await harness.openSend(
      [preparedSend(SEND_1, [transferLeaf('leaf-p'), transferLeaf('node-q', 'key-q')])],
      () => true,
    );
    expect(harness.signers.sparkSigner.prepareTransfer).toHaveBeenCalledTimes(1);

    // Whether the transfer went through the device cannot know: the wallet may hold these leaves still.
    for (const job of [CLAIM, sendJob('s-1')]) {
      expect(await harness.claim(job, ['leaf-p'], FORGED)).toBe(REFUSED);
      // By the node id and by the id of the key the leaf is held under.
      expect(await harness.claim(job, ['node-q'], FORGED)).toBe(REFUSED);
      expect(await harness.claim(job, ['key-q'], FORGED)).toBe(REFUSED);
    }
    expect(harness.signers.sparkSigner.prepareClaim).not.toHaveBeenCalled();
    expect(await harness.claim(CLAIM, ['leaf-other'], FORGED)).toBe('signed');
    await harness.session.disconnect();
  });

  it('prepares no claim for a leaf of a leaf swap it signed, and learns none from a transfer it did not sign', async () => {
    const harness = await startSession();
    // Two sends the user confirmed: a leaf swap is signed inside one, once.
    harness.api.sparkSignSend.mockReturnValue(new Promise(() => undefined));
    await harness.openSend([preparedSend(SEND_1, [transferLeaf('leaf-p')])], () => true);
    await harness.openSend([preparedSend(SEND_2, [transferLeaf('leaf-q')])], () => true);
    harness.signers.sparkSigner.prepareTransfer.mockRejectedValueOnce(new Error('the signer failed'));
    expect(await harness.transfer(sendJob('s-1'), [transferLeaf('leaf-x')])).toBe('refused: invalid-request');
    const swapped = [transferLeaf('leaf-w'), transferLeaf('node-v', 'key-v')];
    expect(await harness.transfer(sendJob('s-2'), swapped)).toBe('signed');

    expect(await harness.claim(CLAIM, ['leaf-w'], FORGED)).toBe(REFUSED);
    expect(await harness.claim(CLAIM, ['node-v'], FORGED)).toBe(REFUSED);
    expect(await harness.claim(CLAIM, ['key-v'], FORGED)).toBe(REFUSED);
    expect(harness.signers.sparkSigner.prepareClaim).not.toHaveBeenCalled();
    expect(await harness.claim(CLAIM, ['leaf-x'], FORGED)).toBe('signed');
    await harness.session.disconnect();
  });
});

describe('held leaf rule: the policy on its own', () => {
  const context = (heldLeaves?: SparkSignContext['heldLeaves']): SparkSignContext => ({
    receives: new Map(),
    sends: new Set(['s-1']),
    confirmedSend: () => true,
    heldLeaves,
  });
  const decide = (request: unknown, heldLeaves?: SparkSignContext['heldLeaves'], job = CLAIM) =>
    decideSignRequest({ ...job, signer: 'spark', method: 'prepareClaim', args: [request] }, context(heldLeaves));

  it('refuses a claim the rule does not allow with the reason held-leaf, in the jobs claim and send', () => {
    const asked: unknown[] = [];
    const rule = {
      allows: (request: unknown) => {
        asked.push(request);
        return false;
      },
    };
    const request = claimRequest(TRANSFER);
    const refusal = { allow: false, code: 'policy', reason: 'held-leaf' };
    expect(decide(request, rule)).toEqual(refusal);
    expect(decide(request, rule, sendJob('s-1'))).toEqual(refusal);
    expect(asked).toEqual([request, request]);
    expect(decide(request, { allows: () => true })).toEqual({ allow: true });
    // Without the rule no claim is refused for its leaves.
    expect(decide(request)).toEqual({ allow: true });
  });

  it('names what is wrong with the request itself first, and does not ask the rule then', () => {
    const rule = { allows: jest.fn(() => false) };
    expect(decide({ ...claimRequest(TRANSFER), threshold: 1 }, rule)).toMatchObject({ reason: 'operator-threshold' });
    expect(decide({ ...claimRequest(TRANSFER), leaves: [] }, rule)).toMatchObject({ code: 'invalid-request' });
    expect(decide(claimRequest(TRANSFER), rule, { job: 'session', jobRef: null })).toMatchObject({
      reason: 'wrong-job',
    });
    expect(rule.allows).not.toHaveBeenCalled();
  });
});

describe('held leaf rule: SparkHeldLeafRule', () => {
  const claim = (transferId: string, ...leaves: unknown[]) => claimRequest(transferId, { leaves });

  it('knows a claimed leaf by its transfer, its key ciphertext and its sender signature', () => {
    const rule = new SparkHeldLeafRule();
    expect(rule.allows(claim(TRANSFER, claimLeaf('a')))).toBe(true);
    // Asking is not learning.
    expect(rule.size).toBe(0);
    rule.claimed(claim(TRANSFER, claimLeaf('a'), claimLeaf('b')));
    expect(rule.size).toBe(2);

    expect(rule.allows(claim(TRANSFER, claimLeaf('a')))).toBe(true);
    expect(rule.allows(claim(TRANSFER, claimLeaf('b'), claimLeaf('a')))).toBe(true);
    expect(rule.allows(claim(FORGED, claimLeaf('a')))).toBe(false);
    expect(rule.allows(claim(TRANSFER, forgedLeaf('a')))).toBe(false);
    expect(rule.allows(claim(TRANSFER, { ...claimLeaf('a'), senderSignature: [1, 2, 4] }))).toBe(false);
    expect(rule.allows(claim(TRANSFER, claimLeaf('c'), forgedLeaf('b')))).toBe(false);
    expect(rule.allows(claim(FORGED, claimLeaf('c')))).toBe(true);
    // The bytes count, not the form they arrive in.
    const typed = {
      nodeId: { id: 'a' },
      senderSignature: Uint8Array.from([1, 2, 3]),
      leafKeyCiphertext: Uint8Array.from([4, 5, 6]),
    };
    expect(rule.allows(claim(TRANSFER, typed))).toBe(true);
    expect(rule.allows(claim(TRANSFER, { ...typed, leafKeyCiphertext: Uint8Array.from([4, 5, 7]) }))).toBe(false);
  });

  it('refuses a claim that names one leaf twice in different ways, also a leaf it does not know', () => {
    const rule = new SparkHeldLeafRule();
    expect(rule.allows(claim(TRANSFER, claimLeaf('a'), claimLeaf('a')))).toBe(true);
    expect(rule.allows(claim(TRANSFER, claimLeaf('a'), forgedLeaf('a')))).toBe(false);
    expect(rule.allows(claim(TRANSFER, forgedLeaf('a'), claimLeaf('b'), claimLeaf('a')))).toBe(false);
  });

  it('knows the leaves of a signed transfer by node id and by the key they are held under, whatever claims them', () => {
    const rule = new SparkHeldLeafRule();
    rule.givenAway({ leaves: [transferLeaf('a'), transferLeaf('node', 'key'), { nodeId: { id: 'bare' } }] });
    expect(rule.size).toBe(4);
    for (const id of ['a', 'node', 'key', 'bare']) {
      expect(rule.allows(claim(TRANSFER, claimLeaf(id)))).toBe(false);
      expect(rule.allows(claim(TRANSFER, claimLeaf('x'), claimLeaf(id)))).toBe(false);
    }
    expect(rule.allows(claim(TRANSFER, claimLeaf('a-new')))).toBe(true);
    // A leaf that was claimed and then given away stays refused, also for the claim that brought it.
    rule.claimed(claim(TRANSFER, claimLeaf('c')));
    rule.givenAway({ leaves: [transferLeaf('c')] });
    expect(rule.allows(claim(TRANSFER, claimLeaf('c')))).toBe(false);
    // A leaf that was given away and comes back with a claim the signer answered is held with that claim.
    rule.claimed(claim(NEXT, claimLeaf('a')));
    expect(rule.allows(claim(NEXT, claimLeaf('a')))).toBe(true);
    expect(rule.allows(claim(TRANSFER, claimLeaf('a')))).toBe(false);
  });

  it('reads nothing from a request that is none', () => {
    const rule = new SparkHeldLeafRule();
    const malformed = [null, undefined, 'x', 7, [], {}, { leaves: null }, { leaves: 'ab' }, new Uint8Array([1])];
    for (const request of malformed) {
      expect(rule.allows(request)).toBe(true);
      rule.claimed(request);
      rule.givenAway(request);
    }
    const leaves = [null, 'a', {}, { nodeId: null }, { nodeId: {} }, { nodeId: { id: 7 } }, { nodeId: 'a' }];
    rule.claimed({ transferId: TRANSFER, leaves });
    rule.givenAway({ leaves });
    expect(rule.allows({ transferId: TRANSFER, leaves })).toBe(true);
    expect(rule.size).toBe(0);
  });

  it(`keeps at most ${SPARK_MAX_HELD_LEAVES} leaves and drops the one known longest`, () => {
    expect(SPARK_MAX_HELD_LEAVES).toBe(8192);
    const rule = new SparkHeldLeafRule();
    const ids = Array.from({ length: SPARK_MAX_HELD_LEAVES }, (_, index) => `leaf-${index}`);
    rule.claimed(claim(TRANSFER, ...ids.map(claimLeaf)));
    expect(rule.size).toBe(SPARK_MAX_HELD_LEAVES);
    expect(rule.allows(claim(FORGED, claimLeaf('leaf-0')))).toBe(false);
    // Known again: the first leaf is the newest now, so the second one goes when one more comes.
    rule.claimed(claim(TRANSFER, claimLeaf('leaf-0')));
    rule.givenAway({ leaves: [{ nodeId: { id: 'one-more' } }] });
    expect(rule.size).toBe(SPARK_MAX_HELD_LEAVES);
    expect(rule.allows(claim(FORGED, claimLeaf('leaf-0')))).toBe(false);
    expect(rule.allows(claim(FORGED, claimLeaf('leaf-1')))).toBe(true);
    expect(rule.allows(claim(FORGED, claimLeaf('leaf-2')))).toBe(false);
    expect(rule.allows(claim(FORGED, claimLeaf('one-more')))).toBe(false);
  });
});
